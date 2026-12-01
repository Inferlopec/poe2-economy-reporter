import { setTimeout as sleep } from "node:timers/promises";
import { object, snowflake } from "./config.js";
import { FluxerError, fluxerFailure } from "./rest.js";
import type { FluxerRest } from "./rest.js";

type Socket = Pick<WebSocket, "addEventListener" | "removeEventListener" | "close" | "send">;
export type FluxerLog = (entry: Record<string, unknown>) => void;

interface Session {
  id: string;
  bot: string;
  seq: number;
}

interface Dispatch {
  name: string;
  data: Record<string, unknown>;
  seq: number;
}

interface GatewayOptions {
  token: string;
  guild: string;
  ready: (bot: string, version: string | null) => void;
  message: (data: Record<string, unknown>, bot: string) => Promise<void> | undefined;
  log: FluxerLog;
  open?: (url: URL) => Socket;
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

const fatalCodes = new Set([4004, 4010, 4011, 4012]);

export class FluxerGateway {
  private session: Session | null = null;

  constructor(private readonly rest: Pick<FluxerRest, "gateway">, private readonly options: GatewayOptions) {}

  async run(signal: AbortSignal): Promise<void> {
    let failures = 0;
    let disconnectedAt: number | null = null;
    const wait = this.options.wait ?? ((ms, signal) => sleep(ms, undefined, {signal}));
    while (!signal.aborted) {
      let reason = "disconnected";
      let minimumDelay = 0;
      const started = Date.now();
      try {
        const {url, version} = await this.rest.gateway(signal);
        if (disconnectedAt !== null && Date.now() - disconnectedAt >= 60_000) this.session = null;
        const result = await this.connect(url, version, signal);
        reason = result.reason;
        if (result.ready) disconnectedAt = Date.now();
        if ([1000, 1001, 4007].includes(result.code)) this.session = null;
        if (fatalCodes.has(result.code)) return this.options.log({component: "fluxer_gateway",
          status: "degraded", reason, recovery: "check configuration and restart"});
        if (result.code === 4008) minimumDelay = 60_000;
      } catch (error) {
        reason = fluxerFailure(error);
        if (error instanceof FluxerError && (error.status === 401 || error.status === 403)) {
          this.options.log({component: "fluxer_gateway", status: "degraded", reason,
            recovery: "check configuration and restart"});
          return;
        }
        if (error instanceof FluxerError && error.retryAt)
          minimumDelay = Math.max(0, error.retryAt - Date.now());
      }
      if (signal.aborted) return;
      if (Date.now() - started >= 60_000) failures = 0;
      disconnectedAt ??= Date.now();
      const delay = Math.max(minimumDelay, Math.min(60_000, 1000 * 2 ** Math.min(failures++, 6)));
      this.options.log({component: "fluxer_gateway", status: "degraded", reason, retryInMs: delay});
      // Keep long server-requested cooldowns cancellable without exceeding the timer's integer range.
      const retryAt = Date.now() + delay;
      let remaining = delay;
      while (remaining > 0 && !signal.aborted) {
        try { await wait(Math.min(remaining, 60_000), signal); }
        catch (error) { if (!signal.aborted) throw error; }
        if (remaining <= 60_000) break;
        remaining = retryAt - Date.now();
      }
    }
  }

  private async connect(url: URL, version: string | null, signal: AbortSignal) {
    signal.throwIfAborted();
    const socket = (this.options.open ?? (address => new WebSocket(address)))(url);
    type Disconnect = {reason: string; code: number; ready: boolean};
    let resolve!: (result: Disconnect) => void;
    const completion = new Promise<Disconnect>(done => { resolve = done; });
    const queue: Dispatch[] = [];
    let draining: Promise<void> | null = null;
    let finished = false;
    let hello = false;
    let ready = false;
    let heartbeatTimer: NodeJS.Timeout | undefined;
    let ackTimer: NodeJS.Timeout | undefined;
    let heartbeatInterval = 0;
    const helloTimer = setTimeout(() => finish("hello_timeout"), 10_000);
    const readyTimer = setTimeout(() => finish("authentication_timeout"), 60_000);

    const finish = (reason: string, code = 4000, closeSocket = true) => {
      if (finished) return;
      finished = true;
      clearTimeout(helloTimer);
      clearTimeout(readyTimer);
      clearTimeout(heartbeatTimer);
      clearTimeout(ackTimer);
      queue.length = 0;
      signal.removeEventListener("abort", abort);
      socket.removeEventListener("message", receive);
      socket.removeEventListener("close", close);
      socket.removeEventListener("error", error);
      if (closeSocket) {
        try { socket.close(code); }
        catch { /* A failed handshake may already have closed the socket. */ }
      }
      resolve({reason, code, ready});
    };

    const send = (op: number, d: unknown) => {
      try { socket.send(JSON.stringify({op, d})); }
      catch { finish("socket_send_failed"); }
    };
    const scheduleHeartbeat = () => {
      if (finished) return;
      clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(() => {
        if (finished) return;
        if (ackTimer === undefined) heartbeat();
        else scheduleHeartbeat();
      }, heartbeatInterval);
    };
    const heartbeat = () => {
      if (ackTimer === undefined) {
        ackTimer = setTimeout(() => finish("heartbeat_ack_timeout"), 15_000);
      }
      send(1, this.session?.seq ?? null);
      // A server-requested heartbeat is sent immediately and starts a fresh cadence,
      // but never extends the deadline for the first unacknowledged heartbeat.
      scheduleHeartbeat();
    };
    const onReady = (bot: string, resumed: boolean) => {
      ready = true;
      clearTimeout(readyTimer);
      this.options.ready(bot, version);
      this.options.log({component: "fluxer_gateway", status: resumed ? "resumed" : "ready", bot, version});
    };

    const drain = async () => {
      let event: Dispatch | undefined;
      while ((event = queue.shift()) && !finished) {
        if (event.name === "READY" && !ready && !this.session) {
          const {session_id, user, version} = event.data;
          const bot = object(user);
          if (version !== 1 || typeof session_id !== "string" || !session_id || session_id.length > 256 ||
              !snowflake(bot.id) || bot.bot !== true) return finish("invalid_ready");
          this.session = {id: session_id, bot: bot.id, seq: event.seq};
          onReady(bot.id, false);
          continue;
        }
        const session = this.session;
        if (!session || event.seq < session.seq) continue;
        if (event.name === "RESUMED" && !ready) {
          onReady(session.bot, true);
        } else if (event.name === "MESSAGE_CREATE" && event.seq > session.seq) {
          const handled = this.options.message(event.data, session.bot);
          if (handled) await handled;
        }
        session.seq = event.seq;
      }
    };
    const scheduleDrain = () => {
      if (draining || finished || queue.length === 0) return;
      draining = Promise.resolve().then(drain).catch(() => finish("dispatch_failed")).finally(() => {
        draining = null;
        scheduleDrain();
      });
    };
    const receive = (event: MessageEvent) => {
      if (typeof event.data !== "string" || event.data.length > 8 * 1024 * 1024)
        return finish("invalid_gateway_frame");
      let payload: Record<string, unknown>;
      try { payload = object(JSON.parse(event.data)); }
      catch { return finish("invalid_gateway_json"); }
      if (payload.op === 10 && !hello) {
        const interval = object(payload.d).heartbeat_interval;
        if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 100 || interval > 120_000)
          return finish("invalid_hello");
        hello = true;
        clearTimeout(helloTimer);
        heartbeatInterval = interval;
        const {token, guild} = this.options;
        if (this.session) send(6, {token, session_id: this.session.id, seq: this.session.seq});
        else send(2, {token, properties: {os: process.platform, browser: "poe2-economy-reporter",
          device: "poe2-economy-reporter"}, initial_guild_id: guild});
        scheduleHeartbeat();
      } else if (payload.op === 11) {
        clearTimeout(ackTimer);
        ackTimer = undefined;
      } else if (payload.op === 1 && hello) {
        heartbeat();
      } else if (payload.op === 7) {
        finish("reconnect_requested");
      } else if (payload.op === 9) {
        this.session = null;
        finish("invalid_session");
      } else if (payload.op === 0 && hello) {
        if (typeof payload.t !== "string" || typeof payload.s !== "number" ||
            !Number.isSafeInteger(payload.s) || payload.s < 0) return finish("invalid_dispatch");
        if (queue.length >= 128) return finish("dispatch_queue_full");
        queue.push({name: payload.t, seq: payload.s, data: object(payload.d)});
        scheduleDrain();
      } else if (!Number.isInteger(payload.op)) {
        finish("invalid_gateway_opcode");
      }
    };
    const abort = () => finish("shutdown", 1000);
    const close = (event: CloseEvent) => finish(`close_${event.code}`, event.code, false);
    const error = () => finish("socket_error");
    socket.addEventListener("message", receive);
    socket.addEventListener("close", close);
    socket.addEventListener("error", error);
    signal.addEventListener("abort", abort, {once: true});
    const result = await completion;
    await draining;
    return result;
  }
}

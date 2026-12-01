import { setTimeout as sleep } from "node:timers/promises";
import { endpoint, object, snowflake } from "./config.js";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export class FluxerError extends Error {
  constructor(readonly status: number | null, readonly code: string, readonly retryAt?: number) {
    super(status === null ? `Fluxer ${code}` : `Fluxer HTTP ${status} ${code}`);
  }
}

export function fluxerFailure(error: unknown): string {
  return error instanceof FluxerError ? error.message : "internal_error";
}

interface RestOptions {
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  timeoutMs?: number;
}

interface Request {
  channel?: string;
  body?: string | FormData;
  deadline?: number;
  onAttempt?: () => void;
  onRejectedAttempt?: () => void;
}

const maxAttempts = 3;
const maxWaitMs = 15_000;
const defaultTimeoutMs = 8_000;

// Fluxer groups actual limits by bucket ID and major resource, independent of message ID.
export class FluxerRest {
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly wait: NonNullable<RestOptions["wait"]>;
  private readonly timeoutMs: number;
  private readonly buckets = new Map<string, string>();
  private readonly blocked = new Map<string, number>();
  private globalUntil = 0;

  constructor(readonly apiURL: string, private readonly token: string, options: RestOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? ((ms, signal) => sleep(ms, undefined, {signal}));
    this.timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  }

  async request(method: Method, path: string, signal: AbortSignal, options: Request = {}) {
    const started = this.now();
    const finishWaiting = Math.min(started + maxWaitMs, options.deadline ?? Infinity);
    const route = `${method} ${path.split("?")[0]!.replace(/\/\d+(?=\/|$)/g, "/:id")}`;
    const major = options.channel ?? "";
    const local = `${route} ${major}`;
    let nextAttempt = 0;
    let lastError: FluxerError | undefined;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Recheck after each wait because another request can extend a shared bucket's cooldown.
      while (true) {
        signal.throwIfAborted();
        if (options.deadline !== undefined && this.now() >= options.deadline)
          throw lastError ?? new FluxerError(null, "delivery_deadline_exceeded");
        const bucket = this.buckets.get(route);
        const until = Math.max(nextAttempt, this.globalUntil, this.blocked.get(local) ?? 0,
          bucket ? this.blocked.get(`${bucket} ${major}`) ?? 0 : 0);
        if (until <= this.now()) break;
        if (until >= finishWaiting) throw new FluxerError(lastError?.status ?? 429, lastError?.code ?? "RATE_LIMITED", until);
        await this.wait(until - this.now(), signal);
      }

      const timeout = AbortSignal.timeout(this.timeoutMs);
      const attemptSignal = AbortSignal.any([signal, timeout]);
      let response: Response;
      let data: unknown;
      try {
        options.onAttempt?.();
        response = await this.fetch(`${this.apiURL}/v1${path}`, {
          method, signal: attemptSignal, redirect: "error",
          headers: {authorization: `Bot ${this.token}`,
            ...(typeof options.body === "string" ? {"content-type": "application/json"} : {})},
          ...(options.body === undefined ? {} : {body: options.body}),
        });
        if (response.status !== 204) {
          try { data = await response.json(); }
          catch {
            if (response.ok) throw new FluxerError(null, timeout.aborted ? "timeout" : "invalid_response");
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        lastError = error instanceof FluxerError ? error
          : new FluxerError(null, timeout.aborted ? "timeout" : "network_error");
        if (method !== "GET" || attempt + 1 === maxAttempts) throw lastError;
        nextAttempt = this.now() + 250 * 2 ** attempt;
        continue;
      }

      const body = object(data);
      const code = typeof body.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(body.code)
        ? body.code : "HTTP_ERROR";
      const headers = response.headers;
      const bucket = headers.get("x-ratelimit-bucket");
      if (bucket && /^[\da-f]{16}$/i.test(bucket)) this.buckets.set(route, bucket);
      const bucketKey = this.buckets.get(route);
      const routeKey = bucketKey ? `${bucketKey} ${major}` : local;
      const seconds = (value: unknown) => {
        if (typeof value !== "string" && typeof value !== "number") return null;
        if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value)) return null;
        const number = Number(value);
        return Number.isFinite(number) && number >= 0 ? number : null;
      };
      const resetAfter = seconds(headers.get("x-ratelimit-reset-after"));
      const reset = seconds(headers.get("x-ratelimit-reset"));
      if (headers.get("x-ratelimit-remaining") === "0") {
        const at = resetAfter !== null ? this.now() + resetAfter * 1000 : (reset ?? 0) * 1000;
        if (at > this.now()) this.blocked.set(routeKey, Math.max(at, this.blocked.get(routeKey) ?? 0));
      }
      if (response.ok) {
        const version = headers.get("x-fluxer-version");
        return {data, version: version && /^\d+(?:\.\d+)+$/.test(version) ? version : null,
          status: response.status};
      }

      const retryAfter = seconds(body.retry_after) ?? seconds(headers.get("retry-after"));
      const retryAt = this.now() + Math.ceil((retryAfter ?? Math.max(0.25 * 2 ** attempt,
        response.status === 429 ? 1 : 0)) * 1000);
      lastError = new FluxerError(response.status, code, retryAt);
      if (response.status >= 400 && response.status < 500 && response.status !== 408)
        options.onRejectedAttempt?.();
      if (response.status === 429 || (response.status === 400 && code === "SLOWMODE_RATE_LIMITED")) {
        if (body.global === true || headers.get("x-ratelimit-global") === "true" ||
            headers.get("x-ratelimit-scope") === "global")
          this.globalUntil = Math.max(this.globalUntil, retryAt);
        else this.blocked.set(routeKey, Math.max(retryAt, this.blocked.get(routeKey) ?? 0));
      } else {
        if (response.status === 503 && retryAfter !== null)
          this.globalUntil = Math.max(retryAt, this.globalUntil);
        if (method !== "GET" || response.status < 500) throw lastError;
      }
      if (attempt + 1 === maxAttempts || (options.deadline !== undefined &&
          retryAt + this.timeoutMs >= options.deadline)) throw lastError;
      nextAttempt = retryAt;
    }
    throw lastError ?? new FluxerError(null, "attempts_exhausted");
  }

  async gateway(signal: AbortSignal) {
    const { data, version } = await this.request("GET", "/gateway/bot", signal);
    const url = endpoint(object(data).url, this.apiURL.startsWith("https:") ? ["wss:"] : ["wss:", "ws:"]);
    if (!url) throw new FluxerError(null, "invalid_gateway_url");
    url.searchParams.set("v", "1");
    url.searchParams.set("encoding", "json");
    return {url, version};
  }

  async botId(signal: AbortSignal): Promise<string> {
    const user = object((await this.request("GET", "/users/@me", signal)).data);
    if (!snowflake(user.id) || user.bot !== true) throw new FluxerError(null, "invalid_bot_identity");
    return user.id;
  }
}

export interface RemoteMessage {
  id: string;
  author: string;
  channel: string;
  createdAt: number;
  content: string;
  embeds: unknown[];
  attachments: {id: string; filename: string; contentType: string | null}[];
  pinned: boolean;
  mentions: unknown[];
  mentionRoles: unknown[];
  mentionEveryone: boolean;
}

export function readMessage(raw: unknown, channel: string): RemoteMessage {
  const value = object(raw);
  const author = object(value.author).id;
  const createdAt = typeof value.timestamp === "string" ? Date.parse(value.timestamp) : NaN;
  const embeds = value.embeds ?? [];
  const attachments = value.attachments ?? [];
  if (!snowflake(value.id) || value.channel_id !== channel || !snowflake(author) ||
      !Number.isFinite(createdAt) || typeof value.content !== "string" || typeof value.pinned !== "boolean" ||
      !Array.isArray(embeds) || !Array.isArray(attachments) || !Array.isArray(value.mentions) ||
      !Array.isArray(value.mention_roles) || typeof value.mention_everyone !== "boolean")
    throw new FluxerError(null, "invalid_message_response");
  return {id: value.id, channel, author, createdAt, content: value.content, embeds,
    pinned: value.pinned, mentions: value.mentions, mentionRoles: value.mention_roles,
    mentionEveryone: value.mention_everyone, attachments: attachments.map((raw) => {
      const file = object(raw);
      if (!snowflake(file.id) || typeof file.filename !== "string")
        throw new FluxerError(null, "invalid_attachment_response");
      return {id: file.id, filename: file.filename,
        contentType: typeof file.content_type === "string" ? file.content_type : null};
    })};
}

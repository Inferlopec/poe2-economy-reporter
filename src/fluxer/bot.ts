import { createHash } from "node:crypto";
import { object, snowflake } from "./config.js";
import type { FluxerConfig } from "./config.js";
import type { DeliveryJournal } from "./journal.js";
import { OwnedMessages } from "./delivery.js";
import { FluxerGateway } from "./gateway.js";
import type { FluxerLog } from "./gateway.js";
import { messageLink } from "./message.js";
import { marketHelp, parseMarketCommand } from "../market-commands/commands.js";
import type { MarketCommands } from "../market-commands/commands.js";
import { FluxerError, FluxerRest, fluxerFailure } from "./rest.js";
import { canManageMessages, canReadHistory } from "./permissions.js";
import { CommandCleanupStore } from "./command-cleanup.js";
import type { CommandCleanupRow } from "./command-cleanup.js";
import { MarketWelcome } from "./market-welcome.js";

const responseLifetime = 5 * 60_000;

function commandRequest(
  message: Record<string, unknown>, config: Pick<FluxerConfig, "guild" | "channel">, bot: string,
) {
  const author = object(message.author);
  if (message.guild_id !== config.guild || message.channel_id !== config.channel ||
      (message.type !== 0 && message.type !== 19) || message.webhook_id != null ||
      !snowflake(author.id) || author.id === bot || author.bot === true || author.system === true ||
      !snowflake(message.id) || typeof message.content !== "string" || message.content.length > 4000)
    return null;
  const parsed = parseMarketCommand(message.content);
  return parsed ? { ...parsed, id: message.id, user: author.id } : null;
}

function commandDigest(command: string, args: string): string {
  return createHash("sha256").update(JSON.stringify([command, args])).digest("hex");
}

function commandReceipts(owned: OwnedMessages, plan: CommandCleanupRow): "complete" | "uncertain" | "incomplete" {
  let unknown = false;
  for (let part = 0; part < plan.intendedParts; part++) {
    const row = owned.get(part === 0 ? plan.baseKey : `${plan.baseKey}/${part + 1}`);
    if (!row || row.state === "pending") return "incomplete";
    if (row.state === "unknown") unknown = true;
  }
  return unknown ? "uncertain" : "complete";
}

async function deleteCommand(
  rest: FluxerRest, cleanup: CommandCleanupStore, plan: CommandCleanupRow, signal: AbortSignal,
) {
  if (plan.state !== "complete") return false;
  if (!(await canManageMessages(rest, plan.guild, plan.channel, plan.bot, signal))) {
    cleanup.checked(plan, Date.now());
    return false;
  }
  const path = `/channels/${plan.channel}/messages/${plan.requestId}`;
  const getTarget = async (): Promise<Record<string, unknown> | null> => {
    try { return object((await rest.request("GET", path, signal, {channel: plan.channel})).data); }
    catch (error) {
      if (error instanceof FluxerError && error.status === 404 && error.code === "UNKNOWN_MESSAGE") return null;
      throw error;
    }
  };
  const confirmAbsent = async () => {
    if (!(await canReadHistory(rest, plan.guild, plan.channel, plan.bot, signal))) {
      cleanup.checked(plan, Date.now());
      return false;
    }
    for (let check = 0; check < 2; check++) if (await getTarget()) {
      cleanup.checked(plan, Date.now());
      return false;
    }
    cleanup.markDeleted(plan);
    return true;
  };
  try {
    const target = await getTarget();
    if (!target) return await confirmAbsent();
    if (target.id !== plan.requestId || target.channel_id !== plan.channel ||
        object(target.author).id !== plan.authorId ||
        (target.guild_id != null && target.guild_id !== plan.guild) ||
        (target.type !== 0 && target.type !== 19) || target.webhook_id != null) {
      cleanup.markSkipped(plan);
      return false;
    }
    const parsed = typeof target.content === "string" ? parseMarketCommand(target.content) : null;
    if (!parsed || commandDigest(parsed.command, parsed.args) !== plan.commandDigest) {
      cleanup.markSkipped(plan);
      return false;
    }
    await rest.request("DELETE", path, signal, {channel: plan.channel});
    cleanup.markDeleted(plan);
    return true;
  } catch (error) {
    if (!(error instanceof FluxerError && error.status === 404 && error.code === "UNKNOWN_MESSAGE")) {
      cleanup.checked(plan, Date.now());
      throw error;
    }
  }
  // A user message is outside the bot ownership journal. Confirm effective history and
  // repeat the exact lookup before treating Fluxer's ambiguous 404 as already gone.
  return await confirmAbsent();
}

export function helpCommand(
  message: Record<string, unknown>, config: Pick<FluxerConfig, "guild" | "channel">, bot: string,
): string | null {
  const request = commandRequest(message, config, bot);
  return request?.command === "help" && !request.args ? request.id : null;
}

export async function runFluxer(
  config: FluxerConfig, journal: DeliveryJournal, log: FluxerLog, signal: AbortSignal,
  rest = new FluxerRest(config.apiURL, config.token),
  options: {market?: MarketCommands; onHelp?: (id: string, response: string) => void;
    commandCleanup?: CommandCleanupStore; leagueGeneration?: () => number | null;
    welcome?: {chaseAvailable: boolean}} = {},
) {
  let messages: OwnedMessages | undefined;
  let welcome: MarketWelcome | undefined;
  let nonceVersion: string | null = null;
  let lastReconcile: Promise<void> | undefined;
  const cleanupBusy = new Set<string>();
  const checkCommandCleanup = async (owned: OwnedMessages, currentKey?: string) => {
    const cleanup = options.commandCleanup;
    if (!cleanup || signal.aborted) return;
    const active = currentKey ? [cleanup.get(rest.apiURL, owned.bot, config.channel, currentKey)]
      : cleanup.inFlight(rest.apiURL, owned.bot, config.guild, config.channel);
    const now = Date.now();
    for (const plan of active) {
      if (!plan || plan.state !== "in_flight") continue;
      const state = commandReceipts(owned, plan);
      if (state === "complete") cleanup.markComplete(plan);
      else if (state === "incomplete" && now >= plan.expiresAt) cleanup.discard(plan);
      else cleanup.checked(plan, now);
    }
    const completed = currentKey ? [cleanup.get(rest.apiURL, owned.bot, config.channel, currentKey)]
      .filter((plan): plan is CommandCleanupRow => plan?.state === "complete")
      : cleanup.completed(rest.apiURL, owned.bot, config.guild, config.channel, 10);
    for (const plan of completed) {
      if (signal.aborted) break;
      const key = plan.baseKey;
      if (cleanupBusy.has(key)) continue;
      cleanupBusy.add(key);
      try { await deleteCommand(rest, cleanup, plan, signal); }
      catch (error) {
        if (!signal.aborted) log({component: "fluxer_command_cleanup", status: "degraded",
          channel: config.channel, request: plan.requestId, reason: fluxerFailure(error)});
      } finally { cleanupBusy.delete(key); }
    }
    cleanup.pruneDeleted(Date.now() - 24 * 60 * 60_000, 100);
  };
  const reconcile = () => {
    if (!messages || lastReconcile || signal.aborted) return;
    const owned = messages;
    lastReconcile = (async () => {
      try {
        const recovered = await owned.reconcile(signal);
        if (recovered) log({component: "fluxer_delivery", status: "reconciled", channel: config.channel, recovered});
      } catch (error) {
        if (!signal.aborted) log({component: "fluxer_delivery", status: "degraded", reason: fluxerFailure(error),
          channel: config.channel});
      }
      await checkCommandCleanup(owned);
      await welcome?.reconcile(signal);
    })().catch(error => {
      if (!signal.aborted) log({component: "fluxer_command_cleanup", status: "degraded",
        channel: config.channel, reason: fluxerFailure(error)});
    }).finally(() => { lastReconcile = undefined; });
  };
  const gateway = new FluxerGateway(rest, {
    token: config.token,
    guild: config.guild,
    log,
    ready(bot, version) {
      const verifiedVersion = config.nonceVersion === version ? version : null;
      if (messages?.bot !== bot || nonceVersion !== verifiedVersion) {
        nonceVersion = verifiedVersion;
        messages = new OwnedMessages(journal, rest, bot, config.guild, config.channel, nonceVersion);
        welcome = options.welcome ? new MarketWelcome(messages, rest, options.welcome.chaseAvailable, log) : undefined;
      }
      reconcile();
    },
    async message(data, bot) {
      const request = commandRequest(data, config, bot);
      const owned = messages;
      if (!request || !owned || signal.aborted) return;
      const { id, user, command, args } = request;
      const help = command === "help" && !args;
      if (!options.market && !help) return;
      const timestamp = typeof data.timestamp === "string" ? Date.parse(data.timestamp) : NaN;
      const now = Date.now();
      if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || timestamp + responseLifetime <= now) return;
      const key = `${help ? "help" : "market"}/${config.channel}/${id}`;
      const cleanupStore = options.commandCleanup;
      // commandRequest has already admitted this exact, scoped !poe message. Cleanup
      // follows any generated response, including unknown-command and invalid-action help.
      const previousPlan = cleanupStore?.get(rest.apiURL, bot, config.channel, key) ?? null;
      if (previousPlan) {
        const firstReceipt = owned.get(key);
        if (help && firstReceipt?.state === "sent" && firstReceipt.message) options.onHelp?.(id, firstReceipt.message);
        try { await checkCommandCleanup(owned, key); }
        catch (error) { if (!signal.aborted) log({component: "fluxer_command_cleanup", status: "degraded",
          channel: config.channel, request: id, reason: fluxerFailure(error)}); }
        return;
      }
      const loggedCommand = ["help", "rates", "price", "history", "top", "movers", "chase", "select"].includes(command)
        ? command : "unknown";
      try {
        const existing = owned.get(key);
        if (existing) {
          if (help && existing.state === "sent" && existing.message) options.onHelp?.(id, existing.message);
          return;
        }
        const responses = options.market?.run(command, args, { user, channel: config.channel, now }) ?? [marketHelp];
        const generation = options.leagueGeneration?.() ?? null;
        if (cleanupStore && responses.length <= 20) cleanupStore.reserve({instance: rest.apiURL, bot,
          guild: config.guild, channel: config.channel, baseKey: key, requestId: id, authorId: user,
          commandDigest: commandDigest(command, args),
          intendedParts: responses.length, createdAt: now, expiresAt: timestamp + responseLifetime});
        for (const [part, response] of responses.entries()) {
          if (signal.aborted || (options.leagueGeneration && options.leagueGeneration() !== generation)) break;
          const row = await owned.send(part === 0 ? key : `${key}/${part + 1}`, response,
            timestamp + responseLifetime, signal,
            options.leagueGeneration ? () => !signal.aborted && options.leagueGeneration!() === generation : undefined);
          if (row.state !== "sent" || !row.message) break;
          log({component: "fluxer_command", status: "sent", command: loggedCommand, channel: config.channel, request: id,
            message: row.message, link: messageLink(config.webURL, config.guild, config.channel, row.message)});
          if (help) options.onHelp?.(id, row.message);
        }
        await checkCommandCleanup(owned, key);
      } catch (error) {
        if (!signal.aborted) log({component: "fluxer_command", status: "degraded", command: loggedCommand,
          channel: config.channel, request: id, reason: fluxerFailure(error)});
      }
    },
  });
  // Scope the reconciliation loop to this Gateway worker, including a fatal authentication rejection.
  const timer = setInterval(reconcile, 60_000);
  try { await gateway.run(signal); }
  finally {
    clearInterval(timer);
    await lastReconcile;
  }
}

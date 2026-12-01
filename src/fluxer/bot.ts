import { object, snowflake } from "./config.js";
import type { FluxerConfig } from "./config.js";
import type { DeliveryJournal } from "./journal.js";
import { OwnedMessages } from "./delivery.js";
import { FluxerGateway } from "./gateway.js";
import type { FluxerLog } from "./gateway.js";
import { messageLink } from "./message.js";
import { marketHelp, parseMarketCommand } from "../market-commands/commands.js";
import type { MarketCommands } from "../market-commands/commands.js";
import { FluxerRest, fluxerFailure } from "./rest.js";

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

export function helpCommand(
  message: Record<string, unknown>, config: Pick<FluxerConfig, "guild" | "channel">, bot: string,
): string | null {
  const request = commandRequest(message, config, bot);
  return request?.command === "help" && !request.args ? request.id : null;
}

export async function runFluxer(
  config: FluxerConfig, journal: DeliveryJournal, log: FluxerLog, signal: AbortSignal,
  rest = new FluxerRest(config.apiURL, config.token),
  options: {market?: MarketCommands; onHelp?: (id: string, response: string) => void} = {},
) {
  let messages: OwnedMessages | undefined;
  let nonceVersion: string | null = null;
  let lastReconcile: Promise<void> | undefined;
  const reconcile = () => {
    if (!messages || lastReconcile || signal.aborted) return;
    lastReconcile = messages.reconcile(signal).then(recovered => {
      if (recovered) log({component: "fluxer_delivery", status: "reconciled", channel: config.channel, recovered});
    }).catch(error => {
      if (!signal.aborted) log({component: "fluxer_delivery", status: "degraded", reason: fluxerFailure(error),
        channel: config.channel});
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
      const loggedCommand = ["help", "rates", "price", "history", "top", "movers", "chase", "select"].includes(command)
        ? command : "unknown";
      try {
        const existing = owned.get(key);
        if (existing) {
          if (help && existing.state === "sent" && existing.message) options.onHelp?.(id, existing.message);
          return;
        }
        const responses = options.market?.run(command, args, { user, channel: config.channel, now }) ?? [marketHelp];
        for (const [part, response] of responses.entries()) {
          if (signal.aborted) break;
          const row = await owned.send(part === 0 ? key : `${key}/${part + 1}`, response,
            timestamp + responseLifetime, signal);
          if (row.state !== "sent" || !row.message) break;
          log({component: "fluxer_command", status: "sent", command: loggedCommand, channel: config.channel, request: id,
            message: row.message, link: messageLink(config.webURL, config.guild, config.channel, row.message)});
          if (help) options.onHelp?.(id, row.message);
        }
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

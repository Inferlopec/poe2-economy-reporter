import { object, snowflake } from "./config.js";
import type { FluxerConfig } from "./config.js";
import type { DeliveryJournal } from "./journal.js";
import { OwnedMessages } from "./delivery.js";
import { FluxerGateway } from "./gateway.js";
import type { FluxerLog } from "./gateway.js";
import { categoryColors, messageLink } from "./message.js";
import type { Message } from "./message.js";
import { FluxerRest, fluxerFailure } from "./rest.js";

const help: Message = {embeds: [{
  title: "PoE2 Economy Reporter",
  description: "`!poe help` — Show available commands.",
  color: categoryColors.core_currency,
}]};
const responseLifetime = 5 * 60_000;

export function helpCommand(
  message: Record<string, unknown>, config: Pick<FluxerConfig, "guild" | "channel">, bot: string,
): string | null {
  const author = object(message.author);
  if (message.guild_id !== config.guild || message.channel_id !== config.channel ||
      (message.type !== 0 && message.type !== 19) || message.webhook_id != null ||
      !snowflake(author.id) || author.id === bot || author.bot === true || author.system === true ||
      !snowflake(message.id) || typeof message.content !== "string" || message.content.length > 4000)
    return null;
  return /^!poe[ \t]+help$/i.test(message.content.trim()) ? message.id : null;
}

export async function runFluxer(
  config: FluxerConfig, journal: DeliveryJournal, log: FluxerLog, signal: AbortSignal,
  rest = new FluxerRest(config.apiURL, config.token),
  options: {onHelp?: (id: string, response: string) => void} = {},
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
    message(data, bot) {
      const id = helpCommand(data, config, bot);
      const owned = messages;
      if (!id || !owned || signal.aborted) return;
      const timestamp = typeof data.timestamp === "string" ? Date.parse(data.timestamp) : NaN;
      const now = Date.now();
      if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || timestamp + responseLifetime <= now) return;
      return owned.send(`help/${config.channel}/${id}`, help, timestamp + responseLifetime, signal)
        .then(row => {
          if (row.state === "sent" && row.message) {
            log({component: "fluxer_command", status: "sent", command: "help", channel: config.channel, request: id,
              message: row.message, link: messageLink(config.webURL, config.guild, config.channel, row.message)});
            options.onHelp?.(id, row.message);
          }
        }).catch(error => {
          if (!signal.aborted) log({component: "fluxer_command", status: "degraded", command: "help",
            channel: config.channel, request: id, reason: fluxerFailure(error)});
        });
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

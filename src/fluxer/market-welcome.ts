import { FluxerError } from "./rest.js";
import type { RemoteMessage } from "./rest.js";
import { deliveryDigest, type OwnedMessages } from "./delivery.js";
import type { FluxerLog } from "./gateway.js";
import type { FluxerRest } from "./rest.js";
import { fluxerFailure } from "./rest.js";
import { object } from "./config.js";
import { marketCommandUsage } from "../market-commands/commands.js";
import type { Message } from "./message.js";

const lifetime = Number.MAX_SAFE_INTEGER;

export function marketWelcomeMessage(chaseAvailable: boolean): Message {
  const u = marketCommandUsage;
  const chase = `\`${u["chase add"]}\` (example: \`!poe chase add headhunter\`) — Add a variant.\n` +
    `\`${u["chase remove"]}\` (example: \`!poe chase remove headhunter\`) — Remove a variant.\n` +
    `\`${u["chase list"]}\` — Show tracked variants and cards.\n` +
    (chaseAvailable ? "Chase watchlists are available." : "Chase watchlists are currently unavailable.");
  return {embeds: [{title: "PoE2 Economy Reporter · Market",
    description: [
      `\`${u.help}\` (or \`!poe\`) — Show command help.`,
      `\`${u.rates}\` — Show core exchange rates.`,
      `\`${u.price}\` (example: \`!poe price divine orb\`) — Show an item price and chart.`,
      `\`${u.history}\` (example: \`!poe history div 24h\`) — Show price history; periods are 24h, 7d, 30d, or league.`,
      `\`${u.top}\` (example: \`!poe top currency\`) — Rank items in a category by price.`,
      `\`${u.movers}\` (example: \`!poe movers currency\`) — Show eligible 24h gainers and losers by category.`,
      `\`${u.select}\` (example: \`!poe select 1\`) — Choose a pending item match by its displayed number.`,
      chase,
      "Scheduled Daily summaries and price Alerts are posted when configured.",
    ].join("\n"),
    footer: {text: "Use the examples above in this channel. Data comes from collected market snapshots."}}]};
}

export class MarketWelcome {
  private busy = false;
  private lastFailureAt = 0;
  private lastFailure = "";

  private destinationValidated = false;

  constructor(private readonly owned: OwnedMessages, private readonly rest: FluxerRest,
    private readonly chaseAvailable: boolean, private readonly log: FluxerLog) {}

  async reconcile(signal: AbortSignal): Promise<void> {
    if (this.busy || signal.aborted) return;
    this.busy = true;
    const key = `market-welcome/${this.owned.guild}/${this.owned.channel}`;
    const message = marketWelcomeMessage(this.chaseAvailable);
    try {
      if (!this.destinationValidated) {
        const {data} = await this.rest.request("GET", `/channels/${this.owned.channel}`, signal,
          {channel: this.owned.channel});
        const channel = object(data);
        if (channel.id !== this.owned.channel || channel.guild_id !== this.owned.guild || channel.type !== 0)
          throw new FluxerError(null, "invalid_market_welcome_destination");
        this.destinationValidated = true;
      }
      let row = this.owned.get(key);
      if (!row) row = await this.owned.send(key, message, lifetime, signal);
      else if (row.state === "unknown" || row.state === "pending") {
        if (row.state === "pending" && row.attemptedAt === null) {
          if (row.digest !== deliveryDigest(message)) this.owned.revisePending(key, message);
          row = await this.owned.send(key, message, lifetime, signal);
        } else {
          await this.owned.reconcile(signal);
          row = this.owned.get(key);
          if (row?.state === "unknown" || row?.state === "pending") return;
        }
      }
      if (!row || row.state === "unknown" || row.state === "pending") return;
      if (row.state === "deleted") row = await this.owned.restore(key, message, signal);
      if (row.state !== "sent") return;
      const current = await this.owned.presence(key, signal);
      if (current.state !== "present" && current.state !== "absent") return;
      let pinnedRemote: RemoteMessage | undefined;
      if (current.state === "absent") {
        this.owned.markAbsent(key);
        row = await this.owned.restore(key, message, signal);
        if (row.state !== "sent") return;
      } else {
        pinnedRemote = await this.owned.editProjection(key, message, current.message, signal);
      }
      await this.owned.pin(key, true, signal, undefined, pinnedRemote);
      this.lastFailure = "";
    } catch (error) {
      if (signal.aborted) return;
      const reason = fluxerFailure(error);
      const now = Date.now();
      if (reason !== this.lastFailure || now - this.lastFailureAt >= 5 * 60_000) {
        this.log({component: "fluxer_market_welcome", status: "degraded", channel: this.owned.channel, reason});
        this.lastFailure = reason;
        this.lastFailureAt = now;
      }
    } finally { this.busy = false; }
  }
}

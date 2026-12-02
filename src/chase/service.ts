import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { object } from "../fluxer/config.js";
import type { OwnedMessages } from "../fluxer/delivery.js";
import type { FluxerLog } from "../fluxer/gateway.js";
import { messageLimits, messageLink } from "../fluxer/message.js";
import type { Message, PngAttachment } from "../fluxer/message.js";
import { FluxerError, fluxerFailure } from "../fluxer/rest.js";
import type { RemoteMessage } from "../fluxer/rest.js";
import type { ItemAnalysis, MarketAnalytics } from "../market-analytics/service.js";
import { marketHour } from "../market-data/model.js";
import type { MarketStore } from "../market-data/store.js";
import { label } from "../market-commands/item-card.js";
import type { CardOptions } from "../market-commands/item-card.js";
import { itemLabel } from "../market-commands/search.js";
import { HOUR } from "../shared.js";
import type { ChaseConfig } from "./config.js";
import { buildChaseCard, buildChaseIndex } from "./presentation.js";
import type { ChaseIndexItem } from "./presentation.js";
import { chaseIndexSlot } from "./store.js";
import type { ChaseDestination, ChaseProjection } from "./store.js";

type Target = Omit<ChaseDestination, "bot"> & { webURL: string };
type Options = CardOptions & ChaseConfig;
type FrozenMessage = Omit<Message, "files"> & {
  files?: readonly (Omit<PngAttachment, "bytes"> & { bytes: string })[];
};

interface ProjectionContent {
  slot: string;
  generation: number | null;
  signature: string;
  render: (remote?: RemoteMessage) => Message;
}

const retryIntervalMs = 60_000;
const passTimeoutMs = 60_000;
const cleanupLimit = 12;

type ChartEdit = { previous: string | null; phase: "patch" | "delete" };

function freeze(signature: string, message: Message, chartEdit?: ChartEdit): string {
  const { files, ...text } = message;
  return JSON.stringify({ signature, chartEdit, message: { ...text, ...(files ? {
    files: files.map(file => ({ ...file, bytes: Buffer.from(file.bytes).toString("base64") })),
  } : {}) } });
}

function thaw(payload: string): { signature: string; message: Message; chartEdit?: ChartEdit | undefined } {
  const saved = JSON.parse(payload) as { signature: string; message: FrozenMessage; chartEdit?: ChartEdit };
  const { files, ...text } = saved.message;
  return { signature: saved.signature, chartEdit: saved.chartEdit, message: { ...text, ...(files ? {
    files: files.map(file => ({ ...file, bytes: Buffer.from(file.bytes, "base64") })),
  } : {}) } };
}

function historyCoverage(remote: RemoteMessage): string | undefined {
  const embed = object(remote.embeds[0]);
  const fields: unknown[] = Array.isArray(embed.fields) ? embed.fields : [];
  const history = fields.map(object).find(field => field.name === "History (7d)")?.value;
  return typeof history === "string" && history.trim() && history.length <= messageLimits.fieldValue ? history
    : remote.attachments.length || typeof object(embed.image).url === "string" ? "Previous chart · observation coverage unavailable" : undefined;
}

function analysisSignature(item: ItemAnalysis) {
  return [item.status, item.current?.observation.sampleId, item.lastKnown?.observation.sampleId,
    itemLabel(item.item), item.change24h?.percent, (item.current ?? item.lastKnown)?.validatedAt];
}

export class ChaseService {
  private messages: OwnedMessages | undefined;
  private pass: Promise<boolean> | undefined;
  private wakeSignal: AbortController | undefined;
  private revision = 0;
  private completedHour: number | undefined;

  constructor(
    private readonly store: MarketStore,
    private readonly analytics: MarketAnalytics,
    private readonly options: Options,
    private readonly target: Target,
    private readonly connect: (signal: AbortSignal) => Promise<OwnedMessages>,
    private readonly log: FluxerLog,
    private readonly clock = Date.now,
  ) {}

  trackedKeys(generation: number): ReadonlySet<string> {
    return new Set(this.store.chase.list().filter(entry => entry.generation === generation).map(entry => entry.itemKey));
  }

  async verifiedCardLink(key: string, generation: number, bot: string, signal: AbortSignal): Promise<string | null> {
    const entry = this.store.chase.list().find(row => row.generation === generation && row.itemKey === key);
    const owned = this.messages;
    if (!entry || !owned || owned.bot !== bot) return null;
    const projection = this.store.chase.projection(entry.id);
    if (!projection || !this.matchesTarget(projection, bot) || owned.get(projection.key)?.state !== "sent")
      return null;
    const presence = await owned.presence(projection.key, signal);
    if (presence.state !== "present" || this.store.chase.projection(entry.id)?.key !== projection.key)
      return null;
    return messageLink(this.target.webURL, projection.guild, projection.channel, presence.message.id);
  }

  add(key: string, generation: number, now: number): Message {
    const analysis = this.analytics.item(key, now);
    if (!analysis || analysis.league.generation !== generation) return this.changedLeague();
    const { quote } = analysis;
    const result = this.store.chase.add({
      generation, itemKey: key, addedAt: now, quote,
      baseline: analysis.status === "fresh" ? analysis.current?.[quote] ?? null : null,
    }, this.options.maxItems);
    if (result.state === "changed") return this.changedLeague();
    if (result.state === "full")
      return { content: `Chase is full (${this.options.maxItems} items). Use \`!poe chase remove <name>\` to make room.` };
    const name = label(itemLabel(analysis.item), 115);
    const link = this.link(result.entry.id);
    if (result.state === "added" || !link) this.wake();
    return { content: result.state === "existing"
      ? link ? `Already tracking [${name}](${link}).` : `Already tracking **${name}**. Its card is pending.`
      : `Now tracking **${name}**. Its card will appear in the pinned Chase index.` };
  }

  remove(key: string, generation: number, now: number): Message {
    const analysis = this.analytics.item(key, now);
    if (!analysis || analysis.league.generation !== generation) return this.changedLeague();
    if (!this.store.chase.remove(generation, key)) return { content: "That item variant is no longer tracked." };
    this.wake();
    return { content: `Stopped tracking **${label(itemLabel(analysis.item), 115)}**.` };
  }

  list(now: number): Message {
    const league = this.analytics.league(now);
    return buildChaseIndex(this.indexItems(now), this.options.maxItems, league, now, this.options.timezone,
      this.link(chaseIndexSlot));
  }

  collected(hour: number): void {
    this.completedHour = hour;
    this.wake();
  }

  leagueChanged(): void {
    this.completedHour = undefined;
    this.wake();
  }

  private changedLeague(): Message {
    return { content: "That item variant is no longer in the current league. Repeat your Chase command." };
  }

  private wake(): void {
    this.revision++;
    this.wakeSignal?.abort();
  }

  private link(slot: string): string | null {
    const projection = this.store.chase.projection(slot);
    if (!projection || !this.matchesTarget(projection, this.messages?.bot)) return null;
    const row = this.store.delivery.get(projection.instance, projection.bot, projection.key);
    return row?.state === "sent" && row.message
      ? messageLink(this.target.webURL, projection.guild, projection.channel, row.message) : null;
  }

  private matchesTarget(projection: ChaseProjection, bot?: string): boolean {
    return projection.instance === this.target.instance && projection.guild === this.target.guild &&
      projection.channel === this.target.channel && (bot === undefined || bot === projection.bot);
  }

  private indexItems(now: number): ChaseIndexItem[] {
    return this.store.chase.list().flatMap(entry => {
      const analysis = this.analytics.item(entry.itemKey, now);
      return analysis?.league.generation === entry.generation ? [{ analysis, link: this.link(entry.id) }] : [];
    });
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const revision = this.revision;
      const retry = await this.refresh(signal);
      if (signal.aborted || revision !== this.revision) continue;
      const wake = new AbortController();
      this.wakeSignal = wake;
      try {
        await sleep(retry ? retryIntervalMs : HOUR, undefined, { signal: AbortSignal.any([signal, wake.signal]) });
      } catch (error) {
        if (!signal.aborted && !wake.signal.aborted) throw error;
      } finally {
        this.wakeSignal = undefined;
      }
    }
  }

  /** One reconciler handles the channel, including overlapping startup, hourly, and command refresh requests. */
  refresh(signal: AbortSignal): Promise<boolean> {
    this.pass ??= this.refreshOnce(signal).finally(() => { this.pass = undefined; });
    return this.pass;
  }

  private async refreshOnce(shutdown: AbortSignal): Promise<boolean> {
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(passTimeoutMs)]);
    let retry = false;
    const attempt = async (operation: string, action: () => Promise<boolean>) => {
      if (signal.aborted) { retry = true; return; }
      try { if (!await action()) retry = true; }
      catch (error) {
        retry = true;
        if (!shutdown.aborted) this.log({ component: "chase", operation, status: "degraded", reason: fluxerFailure(error) });
      }
    };

    await attempt("identity", async () => {
      this.messages ??= await this.connect(signal);
      return true;
    });
    const owned = this.messages;
    if (!owned || signal.aborted) return true;
    const destination = { instance: this.target.instance, bot: owned.bot, guild: owned.guild, channel: owned.channel };
    if (destination.guild !== this.target.guild || destination.channel !== this.target.channel)
      throw Error("Invalid Chase delivery scope");

    await attempt("reconcile", async () => { await owned.reconcile(signal); return true; });
    const now = this.clock();
    for (const entry of this.store.chase.list()) {
      const item = this.analytics.item(entry.itemKey, now);
      if (!item || item.league.generation !== entry.generation) continue;
      const content = {
        slot: entry.id,
        generation: entry.generation,
        signature: JSON.stringify(analysisSignature(item)),
        render: (remote?: RemoteMessage) => {
          // A deleted stale card can rebuild coverage through its last usable evidence.
          const historyAt = item.lastKnown?.validatedAt ?? item.lastKnown?.observation.fetchedAt;
          const history = item.status !== "fresh" && historyAt !== undefined && !remote
            ? this.analytics.history(entry.itemKey, "7d", historyAt) : item.range7d;
          const coverage = remote && item.status !== "fresh" ? historyCoverage(remote) ?? "N/A" : undefined;
          const message = buildChaseCard(entry, item, history, now, this.options, coverage);
          delete message.embeds?.[0]?.image;
          return message;
        },
      };
      await attempt("card", () => this.project(content, owned, destination, signal));
    }
    const indexTime = this.clock();
    const league = this.analytics.league(indexTime);
    const items = this.indexItems(indexTime);
    const indexContent = {
      slot: chaseIndexSlot,
      generation: league?.generation ?? null,
      signature: JSON.stringify([league?.generation, this.completedHour ?? marketHour(indexTime),
        this.options.maxItems, this.options.timezone,
        items.map(({ analysis, link }) => [analysis.item.key, link, analysisSignature(analysis)])]),
      render: () => buildChaseIndex(items, this.options.maxItems, league, indexTime, this.options.timezone),
    };
    await attempt("index", () => this.project(indexContent, owned, destination, signal));
    const retired = this.store.chase.retired(destination, cleanupLimit);
    for (const { key } of retired) {
      await attempt("cleanup", async () => {
        const row = owned.get(key);
        if (row?.state === "sent" && await owned.delete(key, signal) !== "deleted") return false;
        if (row && !owned.discard(key)) return false;
        this.store.chase.forget(key);
        return true;
      });
    }
    return retry || retired.length === cleanupLimit;
  }

  private async project(
    content: ProjectionContent, owned: OwnedMessages, destination: ChaseDestination, signal: AbortSignal,
  ): Promise<boolean> {
    const { slot, generation, signature, render } = content;
    const sameLeague = () => (this.store.currentLeague()?.generation ?? null) === generation;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!sameLeague()) return false;
      const projection = this.store.chase.ensure(slot, destination);
      if (!projection) return true;
      if (!this.matchesTarget(projection, owned.bot)) throw new FluxerError(null, "chase_destination_changed");
      const { key } = projection;
      const eligible = () => sameLeague() && this.store.chase.active(key);
      let row = owned.get(key);
      let remote: RemoteMessage | undefined;
      let applied = projection.applied;

      if (row?.state === "sent") {
        const presence = await owned.presence(key, signal);
        if (!eligible()) return sameLeague();
        if (presence.state === "unknown") return false;
        if (presence.state === "absent") {
          this.store.delivery.deleted(destination.instance, destination.bot, key);
          this.store.chase.retire(key);
          continue;
        }
        if (presence.state === "present") remote = presence.message;
        const payload = this.store.chase.projection(slot)?.payload;
        if (payload) {
          const frozen = thaw(payload);
          if (frozen.chartEdit) {
            if (!remote) return false;
            remote = await this.applyChartEdit(owned, key, remote, frozen, frozen.chartEdit, signal, eligible);
            if (!eligible()) return sameLeague();
          }
          applied = frozen.signature;
          this.store.chase.setApplied(key, applied);
        }
      } else if (row?.state === "deleted") {
        this.store.chase.retire(key);
        continue;
      } else {
        let payload = projection.payload;
        if (!payload) {
          if (row?.state === "unknown") return false;
          // Rollover discards old index content. A definitively unsent reservation can be rebuilt.
          if (row && !owned.discard(key)) return false;
          payload = freeze(signature, render());
          this.store.chase.setPayload(key, payload);
        }
        const frozen = thaw(payload);
        const stillCurrent = () => eligible() && this.store.chase.projection(slot)?.payload === payload;
        row = await owned.send(key, frozen.message, Number.MAX_SAFE_INTEGER, signal, stillCurrent);
        if (!eligible()) return sameLeague();
        if (row.state !== "sent") return false;
        if (!stillCurrent()) return false;
        applied = frozen.signature;
        this.store.chase.setApplied(key, applied);
        // A restart may finish an older POST. Its current projection is applied on the next pass.
      }

      if (applied !== signature && remote) {
        const inlineChart = slot !== chaseIndexSlot && typeof object(object(remote.embeds[0]).image).url === "string";
        const message = render(remote);
        const file = message.files?.[0];
        if (slot !== chaseIndexSlot && file) {
          if (inlineChart)
            throw new FluxerError(null, "chase_inline_chart_migration_required");
          if (remote.attachments.length > 1)
            throw new FluxerError(null, "unexpected_chase_attachments");
          const chartEdit: ChartEdit = { previous: remote.attachments[0]?.id ?? null, phase: "patch" };
          const update = { ...message, files: [{ ...file, filename: `chase-${randomUUID()}.png` }] };
          this.store.chase.setPayload(key, freeze(signature, update, chartEdit));
          remote = await this.applyChartEdit(owned, key, remote, {signature, message: update}, chartEdit, signal, eligible);
        } else {
          remote = await owned.edit(key, message, signal, inlineChart ? remote : undefined, eligible,
            slot === chaseIndexSlot ? undefined : remote.attachments[0]?.id);
        }
        if (!eligible()) return sameLeague();
        this.store.chase.setApplied(key, signature);
        applied = signature;
      }
      if (slot === chaseIndexSlot && !remote?.pinned && eligible()) await owned.pin(key, true, signal, eligible);
      return applied === signature;
    }
    return false;
  }

  private async applyChartEdit(owned: OwnedMessages, key: string, remote: RemoteMessage,
    frozen: {signature: string; message: Message}, intent: ChartEdit,
    signal: AbortSignal, eligible: () => boolean): Promise<RemoteMessage> {
    const filename = frozen.message.files?.[0]?.filename;
    const findNew = (message: RemoteMessage) => {
      const current = message.attachments.find(file => file.filename === filename && file.contentType === "image/png" && file.id !== intent.previous);
      if (message.attachments.some(file => file.id !== current?.id && file.id !== intent.previous))
        throw new FluxerError(null, "unexpected_chase_attachments");
      return current;
    };
    const read = async () => {
      const presence = await owned.presence(key, signal);
      if (presence.state !== "present") throw new FluxerError(null, "chase_chart_unavailable");
      return presence.message;
    };
    let current = findNew(remote);
    if (intent.phase === "patch") {
      if (intent.previous && !remote.attachments.some(file => file.id === intent.previous))
        throw new FluxerError(null, "chase_previous_attachment_missing");
      if (!current) {
        await owned.edit(key, frozen.message, signal, undefined, eligible, intent.previous ?? undefined);
        remote = await read();
        current = findNew(remote);
      }
      if (!current || (intent.previous && !remote.attachments.some(file => file.id === intent.previous)))
        throw new FluxerError(null, "chase_chart_replacement_unconfirmed");
      if (intent.previous) {
        this.store.chase.setPayload(key, freeze(frozen.signature, frozen.message, {...intent, phase: "delete"}));
      }
    }
    if (!current) throw new FluxerError(null, "chase_chart_replacement_unconfirmed");
    if (intent.previous && remote.attachments.some(file => file.id === intent.previous)) {
      await owned.deleteAttachment(key, remote, intent.previous, signal, eligible);
      remote = await read();
    }
    if (remote.attachments.length !== 1 || findNew(remote)?.id !== current.id)
      throw new FluxerError(null, "chase_chart_cleanup_unconfirmed");
    return remote;
  }

}

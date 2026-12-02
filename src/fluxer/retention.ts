import type { RetentionConfig } from "./retention-config.js";
import type { FluxerLog } from "./gateway.js";
import { OwnedMessages } from "./delivery.js";
import type { DeliveryJournal } from "./journal.js";
import { object, snowflake } from "./config.js";
import { FluxerError, type FluxerRest, fluxerFailure } from "./rest.js";

export interface RetentionResult {
  channels: number;
  deleted: number;
  cancelled: number;
  unresolved: number;
  failed: number;
  pruned: number;
  hasMore: boolean;
}

const emptyResult = (): RetentionResult => ({channels: 0, deleted: 0, cancelled: 0,
  unresolved: 0, failed: 0, pruned: 0, hasMore: false});

const maxDestinationsPerPass = 10;
const maxCandidatesPerChannel = 5;
const maxPassMilliseconds = 30_000;

/** Durable, hourly cleanup of app-owned Daily, Alert and Market projections in the configured guild. */
export class DeliveryRetention {
  private bot: string | null = null;
  private revision = 0;
  private wakeCurrent: (() => void) | null = null;
  private stepping: Promise<RetentionResult> | null = null;

  constructor(private readonly journal: DeliveryJournal, private readonly rest: FluxerRest,
    private readonly guild: string, private readonly config: RetentionConfig, private readonly log: FluxerLog,
    private readonly now = Date.now) {
    if (!snowflake(guild)) throw Error("Invalid retention guild");
  }

  /** Request another pass after a synchronous rollover hook or new delivery. */
  wake(): void {
    this.revision++;
    this.wakeCurrent?.();
  }

  status() {
    return this.journal.retentionStatus(this.now());
  }

  private async botId(signal: AbortSignal): Promise<string> {
    if (this.bot) return this.bot;
    const identity = await this.rest.botId(signal);
    this.bot = identity;
    return identity;
  }

  private async authorizedChannel(channelId: string, signal: AbortSignal): Promise<boolean> {
    if (!snowflake(channelId)) return false;
    const {data} = await this.rest.request("GET", `/channels/${channelId}`, signal, {channel: channelId});
    const channel = object(data);
    return channel.id === channelId && channel.guild_id === this.guild &&
      (channel.type === 0 || channel.type === 5);
  }

  private async stepOnce(signal: AbortSignal): Promise<RetentionResult> {
    const result = emptyResult();
    const passSignal = AbortSignal.any([signal, AbortSignal.timeout(maxPassMilliseconds)]);
    const instance = this.rest.apiURL;
    const bot = await this.botId(passSignal);
    const now = this.now();
    const checkedBefore = now - this.config.cleanupIntervalMinutes * 60_000;
    const afterChannel = this.journal.retentionCursor(instance, bot, this.guild);
    const destinations = this.journal.retentionDestinations(instance, bot, this.guild, now, checkedBefore,
      afterChannel, maxDestinationsPerPass);
    let budgetExpired = false;
    for (const destination of destinations) {
      signal.throwIfAborted();
      if (passSignal.aborted) { budgetExpired = true; break; }
      result.channels++;
      const candidates = this.journal.retentionCandidates(instance, bot, this.guild, destination.channel,
        now, checkedBefore, maxCandidatesPerChannel);
      if (!candidates.length) continue;
      try {
        if (!(await this.authorizedChannel(destination.channel, passSignal)))
          throw new FluxerError(null, "retention_destination_not_in_configured_guild");
        const messages = new OwnedMessages(this.journal, this.rest, bot, this.guild, destination.channel,
          null, this.now);
        if (candidates.some(row => row.state === "unknown")) {
          try { await messages.reconcile(passSignal); }
          catch (error) {
            if (signal.aborted) throw error;
            result.failed++;
            for (const candidate of candidates) if (candidate.state === "unknown")
              this.journal.retentionChecked(instance, bot, candidate.key, this.now());
            this.log({component: "fluxer_retention", status: "degraded", guild: this.guild,
              channel: destination.channel, phase: "reconcile", reason: fluxerFailure(error)});
            if (passSignal.aborted) budgetExpired = true;
          }
        }
        for (const candidate of candidates) {
          signal.throwIfAborted();
          if (passSignal.aborted) { budgetExpired = true; break; }
          const current = this.journal.get(instance, bot, candidate.key);
          if (!current) continue;
          if (current.state === "pending" && current.attemptedAt === null) {
            if (this.journal.discardRetentionPending(instance, bot, current.key, this.now())) result.cancelled++;
            else this.journal.retentionChecked(instance, bot, current.key, this.now());
            continue;
          }
          if (current.state === "unknown") {
            // Reconciliation may find a late POST; absence from bounded history is not proof of no send.
            this.journal.retentionChecked(instance, bot, current.key, this.now());
            result.unresolved++;
            continue;
          }
          if (current.state !== "sent") continue;
          if (current.rolloverRequested !== 1 && (current.expiresAt === null || current.expiresAt > this.now())) {
            this.journal.retentionChecked(instance, bot, current.key, this.now());
            continue;
          }
          try {
            const outcome = await messages.delete(current.key, passSignal);
            if (outcome === "deleted") result.deleted++;
            else {
              result.unresolved++;
              this.journal.retentionChecked(instance, bot, current.key, this.now());
            }
          } catch (error) {
            if (passSignal.aborted && !signal.aborted) {
              budgetExpired = true;
              this.journal.retentionChecked(instance, bot, current.key, this.now());
              break;
            }
            result.failed++;
            this.journal.retentionChecked(instance, bot, current.key, this.now());
            this.log({component: "fluxer_retention", status: "degraded", guild: this.guild,
              channel: destination.channel, key: current.key, reason: fluxerFailure(error)});
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
        result.failed++;
        for (const candidate of candidates)
          this.journal.retentionChecked(instance, bot, candidate.key, this.now());
        this.log({component: "fluxer_retention", status: "degraded", guild: this.guild,
          channel: destination.channel, reason: fluxerFailure(error)});
        if (passSignal.aborted) budgetExpired = true;
      }
      this.journal.setRetentionCursor(instance, bot, this.guild, destination.channel, this.now());
      if (budgetExpired) break;
    }
    result.pruned = this.journal.pruneRetention(instance, bot, now, 100);
    result.hasMore = this.journal.retentionHasMore(instance, bot, this.guild, this.now(),
      this.now() - this.config.cleanupIntervalMinutes * 60_000);
    this.log({component: "fluxer_retention", status: "checked", guild: this.guild, ...result,
      queue: this.journal.retentionStatus(this.now()), ...(budgetExpired ? {budgetExpired: true} : {})});
    return result;
  }

  step(signal: AbortSignal): Promise<RetentionResult> {
    if (this.stepping) return this.stepping;
    this.stepping = this.stepOnce(signal).finally(() => { this.stepping = null; });
    return this.stepping;
  }

  /** Run immediately, then hourly; wake() shortens the wait after league rollover. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const revision = this.revision;
      let hasMore = false;
      try { hasMore = (await this.step(signal)).hasMore; }
      catch (error) {
        if (signal.aborted) break;
        this.log({component: "fluxer_retention", status: "degraded", guild: this.guild,
          reason: fluxerFailure(error)});
      }
      if (signal.aborted) break;
      if (revision !== this.revision) continue;
      await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          if (this.wakeCurrent === finish) this.wakeCurrent = null;
          resolve();
        };
        const interval = this.config.cleanupIntervalMinutes * 60_000;
        const delay = hasMore ? Math.min(60_000, interval) : interval;
        const timer = setTimeout(finish, delay);
        this.wakeCurrent = finish;
        signal.addEventListener("abort", finish, {once: true});
      });
    }
  }
}

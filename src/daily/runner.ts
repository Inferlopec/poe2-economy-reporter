import { setTimeout as sleep } from "node:timers/promises";
import type { OwnedMessages } from "../fluxer/delivery.js";
import type { FluxerLog } from "../fluxer/gateway.js";
import type { Message } from "../fluxer/message.js";
import { FluxerError, fluxerFailure } from "../fluxer/rest.js";
import type { DailyConfig } from "./config.js";
import { DailySchedule } from "./schedule.js";
import type { DailyDestination, DailyStore } from "./store.js";

const tickInterval = 30_000;

export class DailyRunner {
  private readonly schedule: DailySchedule;
  private running = false;
  private messages?: OwnedMessages;

  constructor(
    private readonly store: DailyStore,
    config: DailyConfig,
    private readonly target: DailyDestination,
    private readonly build: (now: number) => Message[],
    private readonly connect: (signal: AbortSignal) => Promise<OwnedMessages>,
    private readonly log: FluxerLog,
    private readonly clock = Date.now,
    private readonly isBetweenLeagues: (now: number) => boolean = () => false,
  ) {
    this.schedule = new DailySchedule(config);
  }

  async tick(signal: AbortSignal) {
    if (signal.aborted || this.running) return;
    this.running = true;
    try {
      await this.publish(signal);
    } finally {
      this.running = false;
    }
  }

  private async publish(signal: AbortSignal) {
    const now = this.clock();
    const slot = this.schedule.current(now);
    let run = this.store.latest();
    if ((!run || run.day < slot.day) && now >= slot.scheduledAt && now < slot.eligibleUntil
      && !this.isBetweenLeagues(now)) {
      const parts = this.build(now);
      if (this.store.capture(slot, this.target, now, parts)) {
        this.log({component: "daily", status: "captured", day: slot.day, parts: parts.length,
          channel: this.target.channel, scheduledAt: slot.scheduledAt, capturedAt: now});
      }
      run = this.store.latest();
    }
    if (!run) return;
    const { day, payload, scheduledAt, eligibleUntil, instance, guild, channel } = run;
    if (instance !== this.target.instance || guild !== this.target.guild || channel !== this.target.channel)
      return;

    try {
      this.messages ??= await this.connect(signal);
    } catch (error) {
      if (!signal.aborted) this.transportError(error, "connect", day);
      return;
    }

    const owned = this.messages;
    try {
      const recovered = await owned.reconcile(signal);
      if (recovered) this.log({component: "daily", status: "reconciled", channel, recovered});
    } catch (error) {
      if (!signal.aborted) this.transportError(error, "reconcile", day);
    }

    if (signal.aborted || payload === null || day !== slot.day || now < scheduledAt)
      return;
    const canPublish = () => {
      const currentTime = this.clock();
      return currentTime < eligibleUntil && !this.isBetweenLeagues(currentTime) && this.store.active(day);
    };
    if (!canPublish()) return;
    if (run.bot === null ? !this.store.bindBot(day, owned.bot) : run.bot !== owned.bot) return;
    const parts = JSON.parse(payload) as Message[];
    for (const [index, part] of parts.entries()) {
      if (signal.aborted || !canPublish()) break;
      const key = `daily/${day}/${index + 1}`;
      const state = owned.get(key)?.state;
      if (state === "sent" || state === "deleted") continue;
      try {
        const row = await owned.send(key, part, eligibleUntil, signal, canPublish);
        if (row.state === "sent") this.log({component: "daily", status: "sent", day, channel,
          part: index + 1, message: row.message});
      } catch (error) {
        if (!signal.aborted) this.transportError(error, "send", day, index + 1);
      }
    }
  }

  private transportError(error: unknown, operation: string, day: string, part?: number) {
    if (!(error instanceof FluxerError)) throw error;
    this.log({component: "daily", status: "degraded", operation, day, part,
      channel: this.target.channel, reason: fluxerFailure(error)});
  }

  async run(signal: AbortSignal) {
    while (!signal.aborted) {
      await this.tick(signal);
      await sleep(tickInterval, undefined, {signal}).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }
}

import { HOUR } from "../shared.js";
import type { DailyConfig } from "./config.js";

const minute = 60_000;
const dayMs = 24 * HOUR;

export interface DailySlot {
  day: string;
  scheduledAt: number;
  eligibleUntil: number;
}

export class DailySchedule {
  private readonly format: Intl.DateTimeFormat;
  private slot?: DailySlot;

  constructor(private readonly config: Pick<DailyConfig, "timezone" | "time" | "catchUpMinutes">) {
    // ISO calendar, a fixed digit set and 00–23 hours let us compare two local wall times directly.
    this.format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: config.timezone, calendar: "iso8601", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  }

  private atOrAfter(wallTime: string) {
    const utcGuess = Date.parse(wallTime.replace(" ", "T") + ":00Z");
    // All modern IANA offsets fit this range. UTC order picks the first repeated time
    // and the first valid minute after a spring-forward gap.
    for (let at = utcGuess - 14 * HOUR; at <= utcGuess + 14 * HOUR; at += minute)
      if (this.format.format(at) >= wallTime) return at;
    throw Error("Could not resolve Daily local time");
  }

  current(now: number): DailySlot {
    const day = this.format.format(now).slice(0, 10);
    if (this.slot?.day === day) return this.slot;
    const tomorrow = new Date(Date.parse(day + "T00:00:00Z") + dayMs).toISOString().slice(0, 10);
    const scheduledAt = this.atOrAfter(`${day} ${this.config.time}`);
    const midnight = this.atOrAfter(`${tomorrow} 00:00`);
    this.slot = {
      day, scheduledAt, eligibleUntil: Math.min(scheduledAt + this.config.catchUpMinutes * minute, midnight),
    };
    return this.slot;
  }
}

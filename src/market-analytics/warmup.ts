import { HOUR } from "../shared.js";
import type { WarmupPhase, WarmupSettings } from "./config.js";

export interface Warmup {
  state: "known" | "unknown" | "disabled" | "skipped";
  phase: WarmupPhase | null;
  leagueDay: number | null;
  percentMultiplier: number | null;
  coreAllowed: boolean;
  itemsAllowed: boolean;
  mechanicsAllowed: boolean;
}

export interface LeagueStart {
  leagueId: string;
  at: number;
}

export function leagueWarmup(
  leagueId: string, start: LeagueStart | null, now: number, settings: WarmupSettings,
): Warmup {
  const age = start && start.leagueId === leagueId && Number.isFinite(start.at) &&
    Number.isFinite(now) && start.at <= now ? now - start.at : null;
  const mechanicAgeReady = age !== null && age >= 7 * 24 * HOUR;
  const mechanicPhaseReady = age !== null && age >= Math.max(7 * 24, settings.stabilizationUntilHours) * HOUR;

  if (!settings.enabled || settings.skipForLeagueId === leagueId)
    return { state: !settings.enabled ? "disabled" : "skipped", phase: null, leagueDay: null, percentMultiplier: 1,
      coreAllowed: true, itemsAllowed: true, mechanicsAllowed: settings.enabled ? mechanicPhaseReady : mechanicAgeReady };
  if (age === null)
    return { state: "unknown", phase: null, leagueDay: null, percentMultiplier: null,
      coreAllowed: false, itemsAllowed: false, mechanicsAllowed: false };

  const phase = age < settings.launchHours * HOUR ? "launch"
    : age < settings.earlyUntilHours * HOUR ? "early"
      : age < settings.stabilizationUntilHours * HOUR ? "stabilization" : "established";
  return {
    state: "known", phase, leagueDay: Math.floor(age / (24 * HOUR)) + 1,
    percentMultiplier: settings.multipliers[phase], coreAllowed: true, itemsAllowed: phase !== "launch",
    mechanicsAllowed: phase === "established" && mechanicAgeReady,
  };
}

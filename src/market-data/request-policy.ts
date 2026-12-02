import { HOUR } from "../shared.js";

export const collectionIntervalMs = HOUR;
export const requestSpacingMs = 2_000;
export const requestTimeoutMs = 20_000;
export const retryBackoffMs = 5_000;
export const cooldownFallbackMs = 300_000;
export const startupJitterMs = 60_000;
export const diagnosticsWindowMs = 24 * HOUR;

export type ProviderStop =
  | { status: 429; endpoint: string; receivedAt: number; retryAt: number }
  | { status: 403; endpoint: string; receivedAt: number; retryAt: null };

export interface ProviderState {
  lastRequestAt: number | null;
  stop: ProviderStop | null;
}

export interface ProviderRequestJournal {
  providerState(): ProviderState;
  beginProviderRequest(at: number, retry: boolean): number;
  finishProviderRequest(id: number, status: number | null, stop?: ProviderStop): void;
}

export function requestSpacingEnds(lastRequestAt: number | null): number {
  return lastRequestAt === null ? 0 : lastRequestAt + requestSpacingMs;
}

export class ProviderPaused extends Error {
  constructor(readonly stop: ProviderStop) {
    super(`poe.ninja HTTP ${stop.status} at ${stop.endpoint}`);
  }
}

export class CollectionWindowClosed extends Error {}

import { setTimeout as sleep } from "node:timers/promises";
import type { MarketCollector } from "./collector.js";
import { marketHour } from "./model.js";
import { collectionIntervalMs, requestSpacingEnds, startupJitterMs } from "./request-policy.js";
import type { MarketStore } from "./store.js";

export async function collectHours(
  store: MarketStore, collector: MarketCollector, once: boolean, signal: AbortSignal,
  completed: (hour: number) => void, clock = Date.now, pause = sleep, random = Math.random,
) {
  async function waitUntil(at: number) {
    while (!signal.aborted && clock() < at) {
      // Recheck long server cooldowns periodically, including after a system clock adjustment.
      const delay = Math.min(collectionIntervalMs, Math.max(0, at - clock()));
      await pause(delay, undefined, {signal}).catch(error => {
        if (!signal.aborted) throw error;
      });
      store.pruneProviderRequests(clock());
    }
  }

  store.pruneProviderRequests(clock());
  const startup = clock();
  store.startCollectionCycleTracking(marketHour(startup));
  const startupStop = store.providerState().stop;
  if (startupStop?.status !== 403 && (!once || (startupStop?.retryAt ?? 0) <= startup)) {
    await waitUntil(startup + Math.floor(random() * (startupJitterMs + 1)));
  }
  while (!signal.aborted) {
    const now = clock();
    const hour = marketHour(now);
    const nextHour = (hour + 1) * collectionIntervalMs;
    const state = store.providerState();
    if (state.stop?.status === 403 || (state.stop?.retryAt ?? 0) > now) {
      if (once) return;
      await waitUntil(state.stop?.retryAt ?? nextHour);
      continue;
    }
    const result = await collector.collect(hour, signal);
    if (once || signal.aborted) return;
    if (result === "paused") {
      const {lastRequestAt, stop} = store.providerState();
      if (stop?.status === 429) await waitUntil(Math.max(stop.retryAt, requestSpacingEnds(lastRequestAt)));
      continue;
    }
    const completedAt = clock();
    if (result === "complete" && marketHour(completedAt) === hour) {
      store.recordCompletedCollectionCycle(hour, completedAt);
      completed(hour);
    }
    await waitUntil(nextHour);
  }
}

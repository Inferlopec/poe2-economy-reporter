import type { ResponseMetadata } from "./model.js";

type CacheTiming = Pick<ResponseMetadata, "cacheAgeSeconds" | "httpDate">;

export function responseAgeMs(response: CacheTiming, receivedAt: number): number {
  return Math.max(0, (response.cacheAgeSeconds ?? 0) * 1000,
    response.httpDate === null ? 0 : receivedAt - response.httpDate);
}

export function observationTime(sample: {
  sourceObservedAt: number | null;
  fetchedAt: number;
  cacheAgeSeconds: number | null;
}): number {
  return sample.sourceObservedAt ?? sample.fetchedAt - (sample.cacheAgeSeconds ?? 0) * 1000;
}

export function sampleFreshnessAt(sample: Parameters<typeof observationTime>[0] & CacheTiming): number {
  return sample.sourceObservedAt ?? sample.fetchedAt - responseAgeMs(sample, sample.fetchedAt);
}

export function unchangedEvidenceAt(
  poll: CacheTiming & { checkedAt: number; status: string; lastChangedAt: number | null; fingerprint: string | null },
  sample: Parameters<typeof observationTime>[0] & { snapshotFingerprint: string },
): number | undefined {
  if (poll.status !== "unchanged" || poll.lastChangedAt !== sample.fetchedAt ||
      poll.fingerprint !== sample.snapshotFingerprint || poll.checkedAt <= sample.fetchedAt) return;
  const at = poll.checkedAt - responseAgeMs(poll, poll.checkedAt);
  if (at >= sample.fetchedAt && at > observationTime(sample)) return at;
}

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import lockfile from "proper-lockfile";

export async function lock(dir: string, staleMs = 30_000): Promise<() => Promise<void>> {
  await mkdir(dir, { recursive: true });
  try {
    return await lockfile.lock(join(dir, "writer"), {
      realpath: false,
      stale: staleMs,
      update: 10_000,
    });
  } catch {
    throw Error(
      `Another scheduled writer holds the data directory lock; after a crash allow ${staleMs / 1000} seconds for recovery.`,
    );
  }
}

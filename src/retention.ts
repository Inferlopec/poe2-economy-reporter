import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { Receipt, State } from "./model.js";
import { atomic } from "./storage.js";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export function validReceipt(r: Receipt): boolean {
  try {
    const u = new URL(r.server);
    return ["http:", "https:"].includes(u.protocol) && u.origin === r.server &&
      typeof r.conversationId === "string" && !!r.conversationId &&
      typeof r.messageId === "string" && !!r.messageId &&
      Number.isFinite(r.sentAt) && r.sentAt >= 0;
  } catch { return false; }
}
const journal = (dir: string) => join(dir, "retention-messages");
const receiptPath = (dir: string, r: Receipt) =>
  join(journal(dir), digest(JSON.stringify([r.server, r.conversationId, r.messageId])) + ".json");
export async function remember(dir: string, receipt: Receipt): Promise<void> {
  if (!validReceipt(receipt)) throw Error("Invalid retention receipt");
  await mkdir(journal(dir), { recursive: true });
  const path = receiptPath(dir, receipt);
  try { await stat(path); return; }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  await atomic(path, { ...receipt, status: "pending" });
}
export async function rememberSafely(dir: string, receipt: Receipt | undefined): Promise<void> {
  if (!receipt) {
    console.warn("Retention receipt unavailable; published message will not be tracked for cleanup");
    return;
  }
  try { await remember(dir, receipt); }
  catch { console.warn("Retention journal write failed; publication will not be replayed"); }
}
export type Deleter = {
  ready: () => boolean;
  delete: (r: Receipt) => Promise<"deleted" | "absent">;
  stop: () => Promise<void>;
};
export type Cleaner = Deleter & {
  status: () => "connecting" | "approval" | "permissions" | "ready" | RetentionError;
};
// Messages are fixed locally so SDK payloads and credentials never reach the logs.
export class RetentionError extends Error {}

export function calendarDay(now: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
// Called by a single scheduler writer. Manual sends only create separate receipts.
export async function cleanup(dir: string, server: string, c: Config, now: number, bot: Deleter): Promise<void> {
  if (!c.retention.enabled || !bot.ready()) return;
  await mkdir(journal(dir), { recursive: true });
  const dayPath = join(dir, `retention-day-${digest(server)}.json`);
  const day = calendarDay(now, c.timezone);
  try {
    const previous = JSON.parse(await readFile(dayPath, "utf8"));
    if (!previous || typeof previous.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(previous.day) ||
      (previous.completed !== undefined && previous.completed !== true))
      throw Error("Corrupt cleanup day preserved");
    // Legacy markers recorded the start of a pass, so today's may be incomplete.
    if (previous.day > day || (previous.day === day && previous.completed)) return;
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  let deleted = 0;
  let absent = 0;
  let corrupt = 0;
  for (const file of (await readdir(journal(dir))).sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const path = join(journal(dir), file);
    const data = await readFile(path, "utf8");
    let r: Receipt & { status: string };
    try {
      r = JSON.parse(data);
      if (!r || !validReceipt(r) || !["pending", "deleted", "absent"].includes(r.status) || receiptPath(dir, r) !== path)
        throw Error();
    } catch { corrupt++; continue; }
    if (r.server !== server || r.status !== "pending" || now - r.sentAt < c.retention.days * 86400000) continue;
    const status = await bot.delete(r);
    await atomic(path, { ...r, status });
    if (status === "deleted") deleted++; else absent++;
  }
  await atomic(dayPath, { day, completed: true });
  if (corrupt) console.warn(`Retention skipped and preserved ${corrupt} corrupt receipts; check DATA_DIR`);
  console.log(`Retention cleanup complete: ${deleted} deleted, ${absent} already absent`);
}

export async function recoverReceipts(dir: string, state: State): Promise<void> {
  for (const p of [...state.reports.flatMap(r => r.parts), ...state.alerts.map(a => a.part)]) {
    if (p.status !== "sent" || !p.receipt) continue;
    if (!validReceipt(p.receipt) || p.receipt.messageId !== p.messageId) {
      console.warn("Invalid retention metadata preserved; skipping delivery receipt");
      continue;
    }
    await remember(dir, p.receipt);
  }
}

export function startRetention(
  c: Config, url: string, dir: string, state: State,
  { connect = async (server: string, dir: string) => (await import("./retention-bot.js")).connectCleaner(server, dir),
    intervalMs = 60000 } = {},
): { stop: () => Promise<void> } {
  if (!c.retention.enabled) return { stop: async () => {} };
  let stopped = false;
  let client: Cleaner | undefined;
  let running: Promise<void>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastWarning: string | undefined;
  let stopWarned = false;
  let readyLogged = false;
  const server = new URL(url).origin;

  function warn(message: string) {
    if (stopped || lastWarning === message) return;
    lastWarning = message;
    console.warn(message);
  }
  async function close(active: Cleaner) {
    try { await active.stop(); }
    catch {
      if (!stopWarned) console.warn("Retention SDK shutdown failed; attempted socket disconnect");
      stopWarned = true;
    }
  }
  async function tick() {
    let fileWarning = "Retention bot initialization failed; check the identity file and writable DATA_DIR";
    try {
      client ??= await connect(server, dir);
      if (stopped) { await close(client); return; }
      const status = client.status();
      if (status instanceof RetentionError) throw status;
      if (status === "approval") {
        warn("Retention bot awaiting approval in Gryt Server settings → Bots");
      } else if (status === "permissions") {
        warn("Retention bot needs read_messages and manage_messages in Gryt Server settings → Bots");
      }
      if (status !== "ready") return;
      fileWarning = "Retention journal or day marker could not be processed; check DATA_DIR";
      await recoverReceipts(dir, state);
      await cleanup(dir, server, c, Date.now(), client);
      // The connection can fail while reading the journal or saving the final entry.
      const after = client.status();
      if (after instanceof RetentionError) throw after;
      if (stopped || after !== "ready") return;
      if (!readyLogged || lastWarning) console.log("Retention bot ready");
      readyLogged = true;
      lastWarning = undefined;
      stopWarned = false;
    } catch (error) {
      if (error instanceof RetentionError) {
        warn(`Retention ${error.message}. Will reconnect on the next pass`);
        if (client) await close(client);
        client = undefined;
      } else {
        warn(fileWarning);
      }
    }
  }
  function schedule() {
    running = tick().finally(() => {
      if (!stopped) timer = setTimeout(schedule, intervalMs);
    });
  }
  schedule();
  return { stop: async () => {
    stopped = true;
    clearTimeout(timer);
    if (client) await close(client);
    await running;
  } };
}

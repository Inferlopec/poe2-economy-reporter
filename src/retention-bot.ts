import { GrytBot, createIdentity, loadIdentity } from "@gryt/bot";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { atomic } from "./storage.js";
import type { Receipt } from "./model.js";
import { RetentionError, type Cleaner } from "./retention.js";

export async function connectCleaner(server: string, dir: string): Promise<Cleaner> {
  const path = join(dir, "gryt-retention-identity.json");
  // Existing malformed identities must never silently turn into a different bot.
  try { await stat(path); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const { privateJwk } = await createIdentity();
    await atomic(path, { v: 1, privateJwk });
  }
  const identity = await loadIdentity(path);
  const bot = new GrytBot({ host: server, identity, nickname: "Reporter Retention", wants: ["read_messages", "manage_messages"], description: "Deletes expired Reporter webhook messages only", prefix: "", helpCommand: false });
  return cleanerClient(bot);
}

export function cleanerClient(bot: GrytBot, timeoutMs = 10000, startupMs = 45000): Cleaner {
  const startupDeadline = performance.now() + startupMs;
  let joined = false;
  let awaitingApproval = false;
  let stopped = false;
  let failure: RetentionError | undefined;
  let closing: Promise<void> | undefined;
  let rejectPending: ((e: Error) => void) | undefined;
  let lastDelete = 0;

  function fail(error: RetentionError) {
    if (stopped) return;
    failure ??= error;
    rejectPending?.(failure);
  }
  bot.on("ready", () => { joined = true; });
  bot.on("waiting", () => {
    if (joined) fail(new RetentionError("bot lost approval; check Gryt Server settings → Bots"));
    else awaitingApproval = true;
  });
  // In SDK 0.3.1, ready only fires on the first join of an instance.
  bot.on("disconnected", () => fail(new RetentionError("bot disconnected")));
  bot.on("error", () => {
    // Raw chat errors are handled by the single active deletion below.
    if (!rejectPending) fail(new RetentionError("SDK connection error; check Gryt server logs"));
  });

  // The SDK start promise remains pending during approval. Only a silent join has a deadline.
  void (async () => bot.start())().catch(() => fail(new RetentionError("SDK start failed; check Gryt connectivity")));
  function status(): ReturnType<Cleaner["status"]> {
    if (stopped) return new RetentionError("bot stopped");
    if (failure) return failure;
    if (joined) {
      if (!bot.socket?.connected) return new RetentionError("bot disconnected");
      return bot.permissions.includes("manage_messages") && bot.permissions.includes("read_messages")
        ? "ready" : "permissions";
    }
    if (awaitingApproval) return "approval";
    return performance.now() >= startupDeadline
      ? new RetentionError("bot join timed out; check Gryt connectivity") : "connecting";
  }
  async function close() {
    const socket = bot.socket;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        bot.stop(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(Error("SDK stop timeout")), Math.min(timeoutMs, 5000));
        }),
      ]);
    } catch (error) {
      socket?.disconnect();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  function stop() {
    stopped = true;
    rejectPending?.(new RetentionError("bot stopped"));
    return closing ??= close();
  }
  function readySocket() {
    const current = status();
    if (current instanceof RetentionError) throw current;
    if (current !== "ready" || rejectPending) throw new RetentionError("bot unavailable for deletion");
    return bot.socket!;
  }
  return {
    status,
    ready: () => status() === "ready",
    stop,
    delete: async (r: Receipt) => {
      readySocket();
      // Stay below the verified 30/minute delete limit and spam-score decay.
      const delay = Math.max(0, lastDelete + 3100 - Date.now());
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const socket = readySocket();
      lastDelete = Date.now();
      try {
        return await new Promise<"deleted" | "absent">((resolve, reject) => {
          let settled = false;
          const finish = (error?: Error, result?: "deleted" | "absent") => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            socket.off("chat:deleted", deleted);
            socket.off("chat:error", failed);
            rejectPending = undefined;
            if (error) reject(error); else resolve(result!);
          };
          const deleted = (data: { conversation_id?: string; message_id?: string }) => {
            if (data?.conversation_id === r.conversationId && data?.message_id === r.messageId) finish(undefined, "deleted");
          };
          const failed = (error: unknown) => {
            if (error === "Message not found") finish(undefined, "absent");
            else finish(new RetentionError("delete refused; check channel access and Gryt server logs"));
          };
          const timeout = setTimeout(() => finish(new RetentionError("delete acknowledgement timeout")), timeoutMs);
          rejectPending = error => finish(error);
          socket.on("chat:deleted", deleted);
          socket.on("chat:error", failed);
          void (async () => bot.delete(r.conversationId, r.messageId))().catch(() => {
            finish(new RetentionError("SDK delete failed; check Gryt connectivity and permissions"));
          });
        });
      } catch (e) {
        // No late uncorrelated error from this session may affect the next ID.
        if (e instanceof RetentionError) fail(e);
        throw e;
      }
    },
  };
}

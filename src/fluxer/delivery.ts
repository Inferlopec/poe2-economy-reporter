import { createHash, randomBytes } from "node:crypto";
import { object, snowflake } from "./config.js";
import type { DeliveryJournal, DeliveryRow } from "./journal.js";
import { messageBody, validateMessage, withMarker } from "./message.js";
import type { Message } from "./message.js";
import { canReadHistory } from "./permissions.js";
import { FluxerError, type FluxerRest, readMessage } from "./rest.js";
import type { RemoteMessage } from "./rest.js";

const marker = (nonce: string) => `Reporter delivery ${nonce}`;
const verifiedNonceRetryMs = 290_000; // Leave 10 seconds before Fluxer's documented five-minute expiry.
const historyPageSize = 50;
const historyPages = 3;

function matches(message: RemoteMessage, nonce: string): boolean {
  const tag = marker(nonce);
  const footer = object(object(message.embeds[0]).footer).text;
  return message.content.split("\n").at(-1) === tag ||
    (typeof footer === "string" && (footer === tag || footer.endsWith(` · ${tag}`)));
}

export function deliveryDigest(message: Message): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify({
    content: message.content,
    embeds: message.embeds,
    files: message.files?.map(({filename, description, bytes}) => ({
      filename, description, hash: createHash("sha256").update(bytes).digest("hex"),
    })),
  }));
  return hash.digest("hex");
}

function retainedInlineImage(message: RemoteMessage): {id: string; filename: string; url: string; description?: string} {
  for (const raw of message.embeds) {
    const image = object(object(raw).image);
    if (typeof image.url !== "string") continue;
    let url: URL;
    try { url = new URL(image.url); } catch { continue; }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const parts = url.pathname.split("/").filter(Boolean);
    const [channel, id, encodedFilename] = parts.slice(-3);
    let filename: string;
    try { filename = decodeURIComponent(encodedFilename ?? ""); } catch { continue; }
    if (channel !== message.channel || !snowflake(id) ||
        !/^[a-z0-9][a-z0-9_-]{0,80}\.png$/i.test(filename) ||
        (typeof image.content_type === "string" && image.content_type !== "image/png")) continue;
    return {id, filename, url: image.url,
      ...(typeof image.description === "string" && image.description.trim()
        ? {description: image.description} : {})};
  }
  throw new FluxerError(null, "owned_message_has_no_application_inline_png");
}

export type Presence = {state: "present"; message: RemoteMessage} | {state: "absent"} | {state: "unknown"};

export class OwnedMessages {
  private readonly root: string;
  private readonly busy = new Set<string>();

  constructor(private readonly journal: DeliveryJournal, private readonly rest: FluxerRest,
    readonly bot: string, readonly guild: string, readonly channel: string,
    private readonly nonceVersion: string | null = null, private readonly now = Date.now) {
    if (![bot, guild, channel].every(snowflake)) throw Error("Invalid Fluxer delivery scope");
    this.root = `/channels/${channel}/messages`;
  }

  get(key: string) {
    const row = this.journal.get(this.rest.apiURL, this.bot, key);
    if (row && (row.channel !== this.channel || row.guild !== this.guild))
      throw Error("Fluxer delivery identity already belongs to another destination");
    return row;
  }

  private verify(message: RemoteMessage, row: DeliveryRow): RemoteMessage {
    if (message.author !== this.bot || (row.message && message.id !== row.message) ||
        !matches(message, row.nonce))
      throw new FluxerError(null, "delivery_identity_mismatch");
    return message;
  }

  async send(key: string, message: Message, eligibleUntil: number, signal: AbortSignal,
    isEligible?: () => boolean): Promise<DeliveryRow> {
    if (!key.trim() || key.length > 200 || !Number.isSafeInteger(eligibleUntil))
      throw Error("Invalid Fluxer delivery intent");
    validateMessage(message);
    const instance = this.rest.apiURL;
    const hash = deliveryDigest(message);
    const existing = this.get(key);
    const nonce = existing?.nonce ?? randomBytes(16).toString("hex");
    // Validate the actual wire payload, including its durable marker, before recording an attempt.
    const body = messageBody(withMarker(message, marker(nonce)), false, nonce);
    const row = existing ?? this.journal.reserve(instance, this.bot, {
      key, guild: this.guild, channel: this.channel, digest: hash, nonce,
      eligibleUntil, requestedAt: this.now(),
    });
    if (row.digest !== hash || row.nonce !== nonce)
      throw Error("Fluxer delivery identity already has a different payload");

    const first = row.state === "pending";
    const retry = row.state === "unknown" && row.attemptedAt !== null &&
      this.nonceVersion !== null && row.retryVersion === this.nonceVersion;
    const deadline = Math.min(row.eligibleUntil, retry ? row.attemptedAt! + verifiedNonceRetryMs : Infinity);
    if ((!first && !retry) || this.now() >= deadline || this.busy.has(key)) return row;
    this.busy.add(key);
    try {
      const version = this.nonceVersion ? (await this.rest.gateway(signal)).version : null;
      if ((retry && version !== this.nonceVersion) || isEligible?.() === false) return this.get(key) ?? row;
      let claimed = false;
      let attempted = false;
      try {
        const response = await this.rest.request("POST", this.root, signal, {
          channel: this.channel, body, deadline, onAttempt: () => {
            if (isEligible?.() === false) throw new FluxerError(null, "delivery_cancelled");
            if (first && !claimed) {
              claimed = this.journal.claim(instance, this.bot, key, this.now(),
                version === this.nonceVersion ? version : null);
              if (!claimed) throw new FluxerError(null, "delivery_claim_unavailable");
            }
            attempted = true;
          },
          onRejectedAttempt: () => { attempted = false; },
        });
        const sent = this.verify(readMessage(response.data, this.channel), row);
        this.journal.sent(instance, this.bot, key, sent.id, sent.createdAt);
      } catch (error) {
        if (error instanceof FluxerError && error.code === "delivery_claim_unavailable") return this.get(key) ?? row;
        if (claimed && !attempted) this.journal.rejected(instance, this.bot, key);
        throw error;
      }
      return this.get(key)!;
    } finally {
      this.busy.delete(key);
    }
  }

  async reconcile(signal: AbortSignal): Promise<number> {
    const instance = this.rest.apiURL;
    const now = this.now();
    const unresolved = this.journal.unresolved(instance, this.bot, this.guild, this.channel, now - 60_000)
      .filter(row => !this.busy.has(row.key));
    if (!unresolved.length) return 0;
    const byMarker = new Map<string, RemoteMessage[]>();
    let cursor: string | null = null;
    for (let page = 0; page < historyPages; page++) {
      const query: URLSearchParams = new URLSearchParams({limit: String(historyPageSize)});
      if (cursor) query.set("before", cursor);
      const {data} = await this.rest.request("GET", `${this.root}?${query}`, signal, {channel: this.channel});
      if (!Array.isArray(data) || data.length > historyPageSize) throw new FluxerError(null, "invalid_history_response");
      const messages: RemoteMessage[] = data.map(raw => readMessage(raw, this.channel));
      for (const message of messages) {
        if (message.author !== this.bot) continue;
        for (const row of unresolved) {
          if (!matches(message, row.nonce)) continue;
          const found = byMarker.get(row.key) ?? [];
          if (!found.some(entry => entry.id === message.id)) found.push(message);
          byMarker.set(row.key, found);
        }
      }
      const last = messages.at(-1);
      if (!last || messages.length < historyPageSize || cursor === last.id) break;
      cursor = last.id;
    }
    let recovered = 0;
    for (const row of unresolved) {
      if (this.busy.has(row.key) || this.get(row.key)?.state !== "unknown") continue;
      const found = byMarker.get(row.key);
      if (found?.length === 1) {
        const message = found[0]!;
        this.journal.sent(instance, this.bot, row.key, message.id, message.createdAt);
        recovered++;
      } else {
        this.journal.checked(instance, this.bot, row.key, now);
      }
    }
    return recovered;
  }

  private owned(key: string): DeliveryRow & {message: string} {
    const row = this.get(key);
    if (row?.state !== "sent" || !row.message) throw Error("Fluxer message is not in the active ownership journal");
    return {...row, message: row.message};
  }

  async presence(key: string, signal: AbortSignal): Promise<Presence> {
    const row = this.owned(key);
    const path = `${this.root}/${row.message}`;
    try {
      const {data} = await this.rest.request("GET", path, signal, {channel: this.channel});
      return {state: "present", message: this.verify(readMessage(data, this.channel), row)};
    } catch (error) {
      if (!(error instanceof FluxerError) || error.status !== 404 || error.code !== "UNKNOWN_MESSAGE")
        throw error;
    }
    // 404 can also mean invisible history. Check effective channel permissions and repeat the lookup.
    if (!(await canReadHistory(this.rest, this.guild, this.channel, this.bot, signal)))
      return {state: "unknown"};
    try {
      const {data} = await this.rest.request("GET", path, signal, {channel: this.channel});
      return {state: "present", message: this.verify(readMessage(data, this.channel), row)};
    } catch (error) {
      if (error instanceof FluxerError && error.status === 404 && error.code === "UNKNOWN_MESSAGE")
        return {state: "absent"};
      throw error;
    }
  }

  async edit(key: string, message: Message, signal: AbortSignal,
    retained?: RemoteMessage, isEligible?: () => boolean, retainAttachment?: string): Promise<RemoteMessage> {
    const row = this.owned(key);
    validateMessage(message);
    let projection = message;
    let attachment: ReturnType<typeof retainedInlineImage> | undefined;
    if (retained) {
      this.verify(retained, row);
      attachment = retainedInlineImage(retained);
      const embeds = message.embeds ?? [];
      const hasReplacementImage = Boolean(message.files?.length || embeds.some(embed => embed.image));
      if (!hasReplacementImage) {
        const [first, ...rest] = embeds;
        if (!first) throw new FluxerError(null, "cannot_retain_png_without_embed");
        projection = {...message, embeds: [{...first, image: {url: attachment.url,
          ...(attachment.description ? {description: attachment.description} : {})}}, ...rest]};
      } else {
        attachment = undefined;
      }
    }
    const body = messageBody(withMarker(projection, marker(row.nonce)), true, undefined, attachment, retainAttachment);
    const {data} = await this.rest.request("PATCH", `${this.root}/${row.message}`, signal,
      {channel: this.channel, body, onAttempt: () => {
        if (isEligible?.() === false) throw new FluxerError(null, "delivery_cancelled");
      }});
    return this.verify(readMessage(data, this.channel), row);
  }

  async editProjection(key: string, message: Message, known: RemoteMessage,
    signal: AbortSignal): Promise<RemoteMessage> {
    const row = this.owned(key);
    this.verify(known, row);
    const nextDigest = deliveryDigest(message);
    if (row.digest === nextDigest) return known;
    const updated = await this.edit(key, message, signal);
    this.journal.edited(this.rest.apiURL, this.bot, key, nextDigest);
    return updated;
  }

  async restore(key: string, message: Message, signal: AbortSignal): Promise<DeliveryRow> {
    const instance = this.rest.apiURL;
    const hash = deliveryDigest(message);
    const row = this.get(key);
    if (row?.state !== "deleted") throw Error("Only a confirmed deleted Fluxer projection can be restored");
    if (!this.journal.reopenDeleted(instance, this.bot, key, hash, randomBytes(16).toString("hex"), this.now()))
      return this.get(key)!;
    return this.send(key, message, Number.MAX_SAFE_INTEGER, signal);
  }

  revisePending(key: string, message: Message): void {
    const row = this.get(key);
    if (row?.state !== "pending" || row.attemptedAt !== null)
      throw Error("Only an unattempted Fluxer delivery can be revised");
    this.journal.revisePending(this.rest.apiURL, this.bot, key, deliveryDigest(message));
  }

  markAbsent(key: string): void {
    this.owned(key);
    this.journal.deleted(this.rest.apiURL, this.bot, key);
  }

  async deleteAttachment(key: string, remote: RemoteMessage, id: string, signal: AbortSignal,
    isEligible: () => boolean): Promise<void> {
    const row = this.owned(key);
    this.verify(remote, row);
    if (!remote.attachments.some(file => file.id === id))
      throw new FluxerError(null, "owned_attachment_missing");
    await this.rest.request("DELETE", `${this.root}/${row.message}/attachments/${id}`, signal, {
      channel: this.channel,
      onAttempt: () => {
        if (!isEligible()) throw new FluxerError(null, "delivery_cancelled");
      },
    });
  }

  discard(key: string): boolean {
    if (!key.startsWith("chase/") || this.busy.has(key)) return false;
    const row = this.get(key);
    if (!row) return false;
    return this.journal.discard(this.rest.apiURL, this.bot, key);
  }

  async pin(key: string, pinned: boolean, signal: AbortSignal, isEligible?: () => boolean,
    known?: RemoteMessage): Promise<void> {
    const row = this.owned(key);
    const current = known ? {state: "present" as const, message: this.verify(known, row)} : await this.presence(key, signal);
    if (current.state !== "present") throw new FluxerError(null, "pin_target_unavailable");
    if (current.message.pinned === pinned) return;
    await this.rest.request(pinned ? "PUT" : "DELETE", `/channels/${this.channel}/pins/${row.message}`,
      signal, {channel: this.channel, onAttempt: () => {
        if (isEligible?.() === false) throw new FluxerError(null, "delivery_cancelled");
      }});
  }

  async delete(key: string, signal: AbortSignal): Promise<"deleted" | "unknown"> {
    if (this.get(key)?.state === "deleted") return "deleted";
    const row = this.owned(key);
    try {
      await this.rest.request("DELETE", `${this.root}/${row.message}`, signal, {channel: this.channel});
    } catch (error) {
      if (!(error instanceof FluxerError) || error.status !== 404 || error.code !== "UNKNOWN_MESSAGE") throw error;
      if ((await this.presence(key, signal)).state !== "absent") return "unknown";
    }
    this.journal.deleted(this.rest.apiURL, this.bot, key);
    return "deleted";
  }
}

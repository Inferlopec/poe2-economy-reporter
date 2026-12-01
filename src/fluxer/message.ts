import { snowflake } from "./config.js";
import type { MarketGroup } from "../market-data/model.js";

export const categoryColors = {
  core_currency: 0xe5ae32,
  currency_movers: 0xba8b3d,
  socketables: 0x63bf83,
  crafting: 0x559ae2,
  lineage_supports: 0xb08ae0,
  popular_uniques: 0xe08a52,
  boss_fragments: 0xe06a69,
} satisfies Record<MarketGroup, number>;

export interface RichEmbed {
  title?: string;
  description?: string;
  color?: number;
  url?: string;
  fields?: {name: string; value: string; inline?: boolean}[];
  footer?: {text: string};
  image?: {url: string; description?: string};
  thumbnail?: {url: string; description?: string};
  timestamp?: string;
}

export interface PngAttachment {
  filename: string;
  bytes: Uint8Array;
  description?: string;
}

export interface Message {
  content?: string;
  embeds?: readonly RichEmbed[];
  files?: readonly PngAttachment[];
}

export interface RetainedInlineImage {
  id: string;
  filename: string;
  url: string;
  description?: string;
}

export const messageLimits = {
  content: 4000, embeds: 10, embedTextTotal: 6000, fields: 25,
  title: 256, description: 4096, fieldName: 256, fieldValue: 1024, footer: 2048,
  // Reporter budget for in-memory chart uploads.
  files: 10, totalFileBytes: 8 * 1024 * 1024,
} as const;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function safeText(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/([\\`*_~|<>{}\[\]()#!+=.:>-])/g, "\\$1")
    .replace(/@/g, "@\u200b");
}

export function messageLink(webURL: string, guild: string, channel: string, message: string): string {
  if (![guild, channel, message].every(snowflake)) throw Error("Invalid Fluxer message link IDs");
  return new URL(`/channels/${guild}/${channel}/${message}`, webURL).href;
}

function textLength(value: string | undefined, maximum: number, label: string): number {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !value.trim() || value.length > maximum || value.includes("\0"))
    throw Error(`Invalid Fluxer ${label} (limit ${maximum})`);
  return value.length;
}

function mediaURL(url: string, files: Set<string>): void {
  if (typeof url !== "string" || url.length > 2048 ||
      !(url.startsWith("attachment://") ? files.has(url.slice("attachment://".length)) : validWebURL(url)))
    throw Error("Invalid Fluxer embed media URL");
}

function validWebURL(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validateMessage(message: Message) {
  const { content, embeds = [], files = [] } = message;
  const limits = messageLimits;
  textLength(content, limits.content, "message content");
  if ((!content && !embeds.length && !files.length) || embeds.length > limits.embeds || files.length > limits.files)
    throw Error("Invalid Fluxer message size");
  const filenames = new Set<string>();
  let fileBytes = 0;
  for (const file of files) {
    if (!/^[a-z0-9][a-z0-9_-]{0,80}\.png$/i.test(file.filename) || filenames.has(file.filename) ||
        !pngSignature.equals(file.bytes.subarray(0, pngSignature.length)))
      throw Error("Invalid Fluxer PNG attachment");
    textLength(file.description, limits.description, "attachment description");
    filenames.add(file.filename);
    fileBytes += file.bytes.byteLength;
  }
  if (fileBytes > limits.totalFileBytes) throw Error("Fluxer chart upload exceeds the Reporter size limit");
  let total = 0;
  for (const embed of embeds) {
    if (!embed.title && !embed.description && !embed.fields?.length && !embed.image && !embed.thumbnail && !embed.footer)
      throw Error("Empty Fluxer embed");
    total += textLength(embed.title, limits.title, "embed title");
    total += textLength(embed.description, limits.description, "embed description");
    total += textLength(embed.footer?.text, limits.footer, "embed footer");
    if (embed.color !== undefined && (!Number.isInteger(embed.color) || embed.color < 0 || embed.color > 0xffffff))
      throw Error("Invalid Fluxer embed color");
    if (embed.url !== undefined && (!validWebURL(embed.url) || embed.url.length > 2048))
      throw Error("Invalid Fluxer embed link");
    if (embed.timestamp !== undefined &&
        (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(embed.timestamp) ||
         !Number.isFinite(Date.parse(embed.timestamp))))
      throw Error("Invalid Fluxer embed timestamp");
    if ((embed.fields?.length ?? 0) > limits.fields) throw Error("Too many Fluxer embed fields");
    for (const field of embed.fields ?? []) {
      total += textLength(field.name, limits.fieldName, "embed field name");
      total += textLength(field.value, limits.fieldValue, "embed field value");
    }
    for (const media of [embed.image, embed.thumbnail]) {
      if (!media) continue;
      mediaURL(media.url, filenames);
      textLength(media.description, limits.description, "embed media description");
    }
  }
  if (total > limits.embedTextTotal) throw Error("Fluxer message exceeds the aggregate embed text limit");
}

export function withMarker(message: Message, marker: string): Message {
  const [first, ...rest] = message.embeds ?? [];
  if (first) {
    const footer = first.footer?.text ? `${first.footer.text} · ${marker}` : marker;
    return {...message, embeds: [{...first, footer: {text: footer}}, ...rest]};
  }
  return {...message, content: message.content ? `${message.content}\n${marker}` : marker};
}

export function messageBody(message: Message, edit: boolean, nonce?: string,
  retained?: RetainedInlineImage, retainAttachment?: string): string | FormData {
  validateMessage(message);
  if (retained) {
    let url: URL;
    try { url = new URL(retained.url); } catch { throw Error("Invalid retained Fluxer inline image"); }
    const parts = url.pathname.split("/").filter(Boolean);
    let filename: string;
    try { filename = decodeURIComponent(parts.at(-1) ?? ""); } catch { filename = ""; }
    if (!snowflake(retained.id) || !/^[a-z0-9][a-z0-9_-]{0,80}\.png$/i.test(retained.filename) ||
        !validWebURL(retained.url) || url.protocol !== "https:" || url.username || url.password ||
        parts.at(-2) !== retained.id || filename !== retained.filename)
      throw Error("Invalid retained Fluxer inline image");
    textLength(retained.description, messageLimits.description, "retained image description");
  }
  if (retainAttachment !== undefined && (!edit || !snowflake(retainAttachment)))
    throw Error("Invalid retained Fluxer attachment ID");
  const files = (message.files ?? []).map((file, id) => ({
    id, filename: file.filename, content_type: "image/png", description: file.description,
  }));
  const payload = {
    content: message.content ?? (edit ? null : undefined),
    embeds: message.embeds ?? (edit ? [] : undefined),
    allowed_mentions: {parse: [], users: [], roles: [], replied_user: false},
    nonce,
    // Numeric IDs refer to new files[N]; string IDs retain ordinary attachments.
    attachments: retainAttachment !== undefined ? [...files, {id: retainAttachment}]
      : retained && !files.length ? undefined : (edit || files.length) ? files : undefined,
  };
  const json = JSON.stringify(payload);
  if (!message.files?.length) return json;
  const data = new FormData();
  data.set("payload_json", json);
  message.files.forEach((file, id) => {
    data.set(`files[${id}]`, new Blob([Buffer.from(file.bytes)], {type: "image/png"}), file.filename);
  });
  return data;
}

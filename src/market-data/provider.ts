import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { positive, record } from "../model.js";
import { VERSION } from "../version.js";
import type {
  League, MarketItem, MarketLine, MarketOverview, MarketSource, ResponseMetadata,
} from "./model.js";
import { includeItem, mechanicMembership, publicationGroup } from "./taxonomy.js";

const origin = "https://poe.ninja";
const base = `${origin}/poe2/api/economy/`;
const userAgent = `PoE2EconomyReporter/${VERSION} (+https://github.com/Inferlopec/poe2-economy-reporter)`;
const requestTimeout = 20_000;
const maxBodyBytes = 16 * 1024 * 1024;
const minimumRateLimitDelay = 60_000;
const retryBackoff = 1000;

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

const leagueLabel = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 120 && value === value.trim() &&
  /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._,'’()&:!\p{Pd}]*$/u.test(value);

export function validateLeagueList(raw: unknown): League {
  if (!Array.isArray(raw) || !raw.length) throw Error("Empty or invalid league list");
  const ids = new Set<string>();
  const names = new Set<string>();
  const leagues = raw.map((entry) => {
    const { id, name } = record(entry);
    if (!leagueLabel(id) || !leagueLabel(name))
      throw Error("Invalid league id or name");
    const idKey = id.toLowerCase();
    const nameKey = name.toLowerCase();
    if (ids.has(idKey) || names.has(nameKey)) throw Error("Ambiguous league list");
    ids.add(idKey);
    names.add(nameKey);
    return { id, name };
  });
  const [first] = leagues as [League, ...League[]];
  const ineligible = /\b(?:standard|hardcore|hc|ssf|solo[ -]self[ -]found|ruthless|private)\b/i;
  if (ineligible.test(first.id) || ineligible.test(first.name))
    throw Error("First league is ineligible for trade collection");
  return first;
}

function iconUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value, origin);
    if (url.protocol === "https:" && !url.username && !url.password &&
        ["poe.ninja", "web.poecdn.com"].includes(url.host) &&
        url.pathname.startsWith("/gen/image/"))
      return url.href;
  } catch {
    // Invalid optional metadata does not invalidate the price or identity.
  }
  return null;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

const money = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function exchangeMetadata(envelope: Record<string, unknown>, core: Record<string, unknown>) {
  const metadata = new Map<string, Record<string, unknown>>();
  for (const fields of [core.items, envelope.items]) {
    if (!Array.isArray(fields)) continue;
    const ids = new Set<string>();
    for (const value of fields) {
      const item = record(value);
      const id = text(item.id);
      if (!id || !text(item.name)) continue;
      if (ids.has(id)) throw Error("Duplicate exchange item metadata");
      ids.add(id);
      metadata.set(id, item);
    }
  }
  return metadata;
}

export function normalizeOverview(raw: unknown, source: MarketSource): MarketOverview {
  const envelope = record(raw);
  const core = record(envelope.core);
  if (!Array.isArray(envelope.lines) || !envelope.lines.length)
    throw Error("Empty or invalid overview lines");
  const currencyId = /^[a-z][a-z0-9-]*$/;
  const primary = typeof core.primary === "string" && currencyId.test(core.primary)
    ? core.primary : null;
  const rates: Record<string, number> = Object.create(null);
  if (primary) {
    if (core.rates != null) {
      for (const [quote, rate] of Object.entries(record(core.rates)).sort()) {
        if (currencyId.test(quote) && positive(rate)) rates[quote] = rate;
      }
    }
    rates[primary] = 1;
  }

  const stash = source.family === "stash";
  const metadata = stash ? null : exchangeMetadata(envelope, core);
  const keys = new Set<string>();
  const lines: MarketLine[] = [];
  for (const value of envelope.lines) {
    const line = record(value);
    const sourceId = text(stash ? line.itemId : line.id);
    if (!sourceId || sourceId !== sourceId.trim()) throw Error("Missing or invalid item identity");
    if (!includeItem(source.type, sourceId)) continue;
    const fields = stash ? line : metadata?.get(sourceId);
    const name = text(fields?.name);
    if (!name) throw Error("Missing market item name");
    if (stash && (typeof line.corrupted !== "boolean" ||
        (line.variant != null && typeof line.variant !== "string")))
      throw Error("Invalid stash variant identity");
    const variant = stash ? text(line.variant) : null;
    const corrupted = stash ? line.corrupted === true : null;
    const key = JSON.stringify([source.family, source.type, sourceId, variant, corrupted]);
    if (keys.has(key)) throw Error("Duplicate market item identity");
    keys.add(key);
    const item: MarketItem = {
      key, source: source.type, family: source.family, sourceId, name, variant, corrupted,
      category: text(fields?.category),
      group: publicationGroup(source.type, sourceId),
      mechanics: mechanicMembership(source.type, sourceId),
      iconUrl: iconUrl(stash ? fields?.icon : fields?.image),
      detailsId: text(fields?.detailsId),
    };
    lines.push({
      item,
      price: primary && positive(line.primaryValue) ? line.primaryValue : null,
      activity: stash ? count(line.listingCount) : money(line.volumePrimaryValue),
    });
  }
  return { source, primary, rates, lines };
}

export function overviewFingerprint(overview: MarketOverview): string {
  const rows = overview.lines.map(({ item, price, activity }) => [item.key, price, activity] as const);
  rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify([overview.primary, Object.entries(overview.rates).sort(), rows]))
    .digest("hex");
}

export type ProviderResponse<T> =
  | { status: "ok"; value: T; metadata: ResponseMetadata }
  | { status: "unchanged" | "stale"; metadata: ResponseMetadata };

export class SourceError extends Error {
  constructor(message: string, readonly retryAt: number | null = null) {
    super(message);
  }
}

function integerHeader(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function dateHeader(value: string | null): number | null {
  const n = value ? Date.parse(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function cacheMetadata(headers: Headers, now: number) {
  const cacheAgeSeconds = integerHeader(headers.get("age"));
  const maxAge = integerHeader(
    /(?:^|,)\s*max-age=(\d+)(?:\s*,|$)/i.exec(headers.get("cache-control") ?? "")?.[1] ?? null,
  );
  const stale = /^(STALE|UPDATING)$/i.test(headers.get("cf-cache-status") ?? "") ||
    /(?:^|,)\s*11[01]\s/.test(headers.get("warning") ?? "") ||
    (cacheAgeSeconds !== null && maxAge !== null && cacheAgeSeconds > maxAge);
  const metadata: ResponseMetadata = {
    etag: headers.get("etag"),
    httpDate: dateHeader(headers.get("date")),
    cacheAgeSeconds,
    nextRequestAt: !stale && maxAge !== null && maxAge > (cacheAgeSeconds ?? 0)
      ? now + (maxAge - (cacheAgeSeconds ?? 0)) * 1000 : null,
  };
  return { stale, metadata };
}

function retryDeadline(response: Response, now: number): number | null {
  const raw = response.headers.get("retry-after");
  const seconds = integerHeader(raw);
  const advised = seconds === null ? dateHeader(raw) : now + seconds * 1000;
  if (response.status === 429)
    return Math.max(now + minimumRateLimitDelay, advised ?? now);
  return advised;
}

async function readJson(response: Response): Promise<unknown> {
  const length = integerHeader(response.headers.get("content-length"));
  if (!response.body || (length !== null && length > maxBodyBytes)) {
    await response.body?.cancel().catch(() => {});
    throw new SourceError("Missing or oversized response");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let raw = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) throw new SourceError("Oversized response");
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class PoeNinja {
  constructor(
    private readonly net: typeof fetch = fetch,
    private readonly clock: () => number = Date.now,
    private readonly pause = sleep,
  ) {}

  discover(etag: string | null, signal: AbortSignal) {
    return this.request(base + "leagues", etag, validateLeagueList, signal);
  }

  overview(league: League, source: MarketSource, etag: string | null, signal: AbortSignal) {
    const path = source.family === "stash" ? "stash/current/item" : "exchange/current";
    const query = new URLSearchParams({ league: league.id, type: source.type });
    return this.request(`${base}${path}/overview?${query}`, etag,
      (raw) => normalizeOverview(raw, source), signal);
  }

  private async request<T>(
    url: string, etag: string | null, parse: (raw: unknown) => T, signal: AbortSignal,
  ): Promise<ProviderResponse<T>> {
    const headers = { "User-Agent": userAgent, ...(etag ? { "If-None-Match": etag } : {}) };
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const timeout = AbortSignal.timeout(requestTimeout);
      let response: Response;
      try {
        response = await this.net(url, {
          headers,
          signal: AbortSignal.any([signal, timeout]),
        });
      } catch (error) {
        signal.throwIfAborted();
        if (attempt === 0) {
          await this.pause(retryBackoff, undefined, { signal });
          continue;
        }
        throw new SourceError(error instanceof Error && error.name === "TimeoutError"
          ? "Provider request timed out" : "Provider connection failed");
      }

      if (response.url && new URL(response.url).origin !== origin) {
        await response.body?.cancel().catch(() => {});
        throw new SourceError("Unexpected provider response origin");
      }
      if (response.status === 304 || response.status === 200) {
        const { stale, metadata } = cacheMetadata(response.headers, this.clock());
        if (stale || response.status === 304) {
          await response.body?.cancel().catch(() => {});
          if (stale) return { status: "stale", metadata };
          if (!etag) throw new SourceError("304 without a validated conditional request");
          return { status: "unchanged", metadata };
        }
        try {
          return { status: "ok", value: parse(await readJson(response)), metadata };
        } catch (error) {
          signal.throwIfAborted();
          if (timeout.aborted) {
            if (attempt === 0) {
              await this.pause(retryBackoff, undefined, { signal });
              continue;
            }
            throw new SourceError("Provider response timed out");
          }
          if (error instanceof SourceError) throw error;
          throw new SourceError(`Invalid overview or discovery response${error instanceof Error && error.name === "Error"
            ? `: ${error.message}` : ""}`);
        }
      }

      await response.body?.cancel().catch(() => {});
      const retryAt = retryDeadline(response, this.clock());
      if (attempt === 0 && response.status >= 500 && retryAt === null) {
        await this.pause(retryBackoff, undefined, { signal });
        continue;
      }
      throw new SourceError(`HTTP ${response.status}`, retryAt);
    }
  }
}

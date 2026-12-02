import { includeItem } from "../market-data/taxonomy.js";
import type { MarketItem } from "../market-data/model.js";

export const MAX_QUERY_LENGTH = 120;
const MAX_LABEL_LENGTH = 120;
const MAX_SELECTIONS = 1_000;
const SELECTION_TTL = 5 * 60_000;

const aliases = new Map<string, string>([
  ["div", "divine orb"],
  ["ex", "exalted orb"],
]);

function normalized(value: string): string {
  return value.slice(0, MAX_LABEL_LENGTH).normalize("NFKC").trim()
    .toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function itemLabel(item: MarketItem): string {
  const distinctions: string[] = [];
  if (item.variant) distinctions.push(item.variant);
  if (item.corrupted === true) distinctions.push("Corrupted");
  else if (item.corrupted === false) distinctions.push("Uncorrupted");
  return distinctions.length ? `${item.name} (${distinctions.join(", ")})` : item.name;
}

function editDistanceAtMost(left: string, right: string, limit: number): number {
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = new Array<number>(right.length + 1).fill(limit + 1);
    current[0] = i;
    let rowMinimum = current[0]!;
    const start = Math.max(1, i - limit);
    const end = Math.min(right.length, i + limit);
    for (let j = start; j <= end; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      rowMinimum = Math.min(rowMinimum, current[j]!);
    }
    if (rowMinimum > limit) return limit + 1;
    previous = current;
  }
  return previous[right.length]!;
}

export function searchMarketItems(items: readonly MarketItem[], query: string, allowedKeys?: ReadonlySet<string>): MarketItem[] {
  if (typeof query !== "string" || query.length > MAX_QUERY_LENGTH) return [];
  const term = normalized(query);
  if (!term) return [];
  const candidates = items.filter(({ source, sourceId }) => includeItem(source, sourceId));
  const allowed = (item: MarketItem) => !allowedKeys || allowedKeys.has(item.key);
  const matchesDisplayExact = (item: MarketItem, target: string) =>
    normalized(item.name) === target || normalized(itemLabel(item)) === target;
  const matchesExact = (item: MarketItem, target: string) =>
    matchesDisplayExact(item, target) || normalized(item.sourceId) === target;
  const exact = candidates.filter((item) => matchesExact(item, term));
  const allowedExact = exact.filter(allowed);
  if (allowedExact.length) return allowedExact.slice(0, 5);
  // Refuse partial/fuzzy fallback when the query explicitly names an untracked item or variant.
  if (exact.some((item) => matchesDisplayExact(item, term))) return [];
  const alias = aliases.get(term);
  if (alias) {
    const aliased = candidates.filter(item => matchesExact(item, alias));
    if (aliased.length) return aliased.filter(allowed).slice(0, 5);
  }

  const partial = candidates.filter((item) => {
    const name = normalized(item.name);
    return allowed(item) && (name.includes(term) || normalized(item.sourceId).includes(term) || normalized(itemLabel(item)).includes(term));
  });
  if (partial.length) return partial.slice(0, 5);

  if (term.length < 3) return [];
  const maxDistance = Math.max(1, Math.min(3, Math.floor(term.length * 0.25)));
  const matches: Array<{ item: MarketItem; distance: number }> = [];
  const byConfidence = (a: (typeof matches)[number], b: (typeof matches)[number]) =>
    a.distance - b.distance || (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0);
  for (const item of candidates) {
    if (!allowed(item)) continue;
    const distance = editDistanceAtMost(term, normalized(item.name), maxDistance);
    if (distance <= maxDistance) {
      matches.push({ item, distance });
      matches.sort(byConfidence);
      if (matches.length > 5) matches.pop();
    }
  }
  return matches.map(({ item }) => item);
}

interface Selection<T> {
  operation: T;
  keys: readonly string[];
  generation: number;
  expiresAt: number;
}

export class MarketSelections<T> {
  private readonly selections = new Map<string, Selection<T>>();

  set(user: string, channel: string, generation: number, operation: T, keys: readonly string[], now: number): void {
    this.prune(now);
    const scope = this.scope(user, channel);
    this.selections.delete(scope);
    if (!scope || !Number.isSafeInteger(generation) || !Number.isFinite(now) ||
        keys.length === 0 || keys.length > 5 || keys.some((key) => typeof key !== "string" || key.length > 256)) return;
    while (this.selections.size >= MAX_SELECTIONS) {
      const oldest = this.selections.keys().next().value;
      if (oldest === undefined) break;
      this.selections.delete(oldest);
    }
    this.selections.set(scope, { operation, keys: [...keys], generation, expiresAt: now + SELECTION_TTL });
  }

  clear(user: string, channel: string): void {
    this.selections.delete(this.scope(user, channel));
  }

  select(user: string, channel: string, generation: number, index: number, now: number): { operation: T; key: string } | null {
    this.prune(now);
    const scope = this.scope(user, channel);
    const selection = this.selections.get(scope);
    if (!selection || selection.generation !== generation || !Number.isInteger(index) ||
        index < 1 || index > selection.keys.length) return null;
    const key = selection.keys[index - 1];
    if (key === undefined) return null;
    this.selections.delete(scope);
    return { operation: selection.operation, key };
  }

  private scope(user: string, channel: string): string {
    if (typeof user !== "string" || typeof channel !== "string" || user.length > 128 || channel.length > 128) return "";
    return JSON.stringify([user, channel]);
  }

  private prune(now: number): void {
    if (!Number.isFinite(now)) return;
    for (const [scope, selection] of this.selections) {
      if (selection.expiresAt <= now) this.selections.delete(scope);
    }
  }
}

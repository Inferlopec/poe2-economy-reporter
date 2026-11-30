import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import { record } from "../model.js";
import { marketSources } from "./model.js";
import type { MarketFamily, MarketSource } from "./model.js";

interface MarketConfig {
  leagueStartById: ReadonlyMap<string, number>;
  sources: readonly MarketSource[];
}

function mapping(value: unknown, path: string, keys: readonly string[]) {
  const obj = record(value);
  const unknown = Object.keys(obj).find((key) => !keys.includes(key));
  if (unknown) throw Error(`Unknown configuration setting: ${path}${unknown}`);
  return obj;
}

export function marketConfig(input: unknown = {}): MarketConfig {
  const root = mapping(input, "", ["market"]);
  const market = mapping(root.market === undefined ? {} : root.market, "market.", ["league_start_by_id", "additional_sources"]);
  const leagueStartById = new Map<string, number>();
  for (const [id, value] of Object.entries(record(market.league_start_by_id === undefined ? {} : market.league_start_by_id))) {
    if (!id || id !== id.trim()) throw Error("League starts must use exact, nonempty league IDs");
    if (typeof value !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
      throw Error(`market.league_start_by_id[${id}] must be a UTC ISO-8601 timestamp`);
    const timestamp = Date.parse(value);
    const canonical = value.includes(".") ? value : value.replace(/Z$/, ".000Z");
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== canonical)
      throw Error(`market.league_start_by_id[${id}] is not a valid UTC date and time`);
    leagueStartById.set(id, timestamp);
  }

  const additional = mapping(market.additional_sources === undefined ? {} : market.additional_sources, "market.additional_sources.",
    ["exchange", "stash"]);
  const sources = [...marketSources];
  const types = new Set(["leagues", ...sources.map(({ type }) => type.toLowerCase())]);
  const families: readonly MarketFamily[] = ["exchange", "stash"];
  for (const family of families) {
    const list = additional[family] === undefined ? [] : additional[family];
    if (!Array.isArray(list) || list.length > 12)
      throw Error(`market.additional_sources.${family} requires a list of up to 12 category types`);
    for (const type of list) {
      if (typeof type !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(type))
        throw Error(`Invalid category type in market.additional_sources.${family}`);
      if (types.has(type.toLowerCase())) throw Error(`Duplicate market category: ${type}`);
      types.add(type.toLowerCase());
      sources.push({ type, family });
    }
  }
  return { leagueStartById, sources };
}

export async function loadMarketConfig(explicitPath = process.env.MARKET_CONFIG_PATH) {
  const path = explicitPath || "config.market.yaml";
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (!explicitPath && (error as NodeJS.ErrnoException).code === "ENOENT") return marketConfig();
    throw error;
  }
  const yaml = parseDocument(raw, { uniqueKeys: true });
  if (yaml.errors.length) throw Error("Invalid market configuration YAML");
  return marketConfig(yaml.toJS({ maxAliasCount: 20 }) ?? {});
}

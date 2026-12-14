import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOUR } from "../dist/shared.js";
import { buildDailyReport } from "../dist/daily/report.js";
import { stripAnsi } from "../dist/market-analytics/display.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { buildItemCard } from "../dist/market-commands/item-card.js";
import { MarketCollector, marketHour } from "../dist/market-data/collector.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketSources } from "../dist/market-data/model.js";
import { normalizeOverview, overviewFingerprint, PoeNinja, validateLeagueList } from "../dist/market-data/provider.js";
import { MarketStore } from "../dist/market-data/store.js";
import { coreCurrencies, publicationGroup } from "../dist/market-data/taxonomy.js";
import { removeLifecycleTables } from "./fixtures/market-schema.mjs";

const fixture = async (name, recent = true) => JSON.parse(await readFile(new URL(
  `./fixtures/${recent ? "market-data/" : ""}${name}.json`, import.meta.url), "utf8"));
const currency = { type: "Currency", family: "exchange" };
const tablets = { type: "PrecursorTablets", family: "stash" };
const signal = () => new AbortController().signal;
const available = (id) => [{ id, name: id }, { id: "Standard", name: "Standard" }];
const status = (code, headers = {}) => new Response(null, { status: code, headers });

test("every documented PoE2 source normalizes synthetic response fixtures", async () => {
  for (const source of marketSources) {
    const raw = await fixture(source.type, false);
    const overview = normalizeOverview(raw, source);
    assert.equal(overview.lines.length, source.type === "UncutGems" ? 4 : raw.lines.length, source.type);
    assert.equal(overview.primary, "divine");
    assert.equal(overview.rates.divine, 1);
    assert.ok(overview.rates.exalted > 1);
    assert.ok(overview.lines.every((line) => line.price > 0 && line.activity >= 0));
    assert.equal(new Set(overview.lines.map(({ item }) => item.key)).size, overview.lines.length);
  }
});

test("fragment, expedition, variant and Uncut IDs map to distinct identities", async () => {
  const fragmentRaw = await fixture("Fragments");
  const expRaw = await fixture("Expedition");
  const gemRaw = await fixture("UncutGems");
  const gems = normalizeOverview(gemRaw, { type: "UncutGems", family: "exchange" });
  const futureGems = normalizeOverview(gemRaw, { type: "FutureGems", family: "exchange" });
  assert.deepEqual(futureGems.lines.map(({ item }) => item.sourceId),
    gems.lines.map(({ item }) => item.sourceId));
  assert.deepEqual(gems.lines.map(({ item }) => item.sourceId).sort(), [
    "uncut-skill-gem-19", "uncut-skill-gem-20", "uncut-spirit-gem-19", "uncut-spirit-gem-20",
  ]);
  const fragment = normalizeOverview(fragmentRaw, { type: "Fragments", family: "exchange" });
  const groups = new Map(fragment.lines.map(({ item }) => [item.sourceId, item.group]));
  assert.equal(groups.get("ancient-crisis-fragment"), "boss_fragments");
  assert.equal(groups.get("the-triskelion-reforged"), "boss_fragments");
  assert.equal(groups.get("simulacrum-splinter"), null);
  assert.equal(groups.get("azmeri-reliquary-key"), null);
  const expedition = normalizeOverview(expRaw, { type: "Expedition", family: "exchange" });
  const roles = new Map(expedition.lines.map(({ item }) => [item.sourceId, [item.group, item.mechanics]]));
  assert.deepEqual(roles.get("blazing-flux"), ["crafting", ["expedition"]]);
  assert.deepEqual(roles.get("olroths-saga"), ["boss_fragments", ["expedition", "bossing"]]);
  assert.deepEqual(roles.get("expedition-logbook"), [null, ["expedition"]]);

  const quotes = normalizeOverview(await fixture("Currency"), currency);
  for (const { id } of coreCurrencies)
    assert.equal(quotes.lines.find(({ item }) => item.sourceId === id).item.group, "core_currency");
  assert.equal(publicationGroup("Currency", "alch"), "currency_movers");
  assert.equal(publicationGroup("Currency", "cryptic-key"), null);
  assert.equal(publicationGroup("Breach", "breachstone"), "boss_fragments");
  assert.equal(publicationGroup("Breach", "breach-splinter"), null);
  assert.equal(publicationGroup("Abyss", "gnawed-jawbone"), "crafting");
  assert.equal(publicationGroup("Abyss", "kurgals-gaze"), null);
  assert.equal(publicationGroup("Ritual", "an-audience-with-the-king"), "boss_fragments");
  assert.equal(publicationGroup("Ritual", "head-of-the-king"), "boss_fragments");
  assert.equal(publicationGroup("Ritual", "sacred-bloom"), null);
  assert.equal(publicationGroup("Verisium", "adaptive-alloy"), "crafting");

  const variants = normalizeOverview(await fixture("PrecursorTablets"), tablets);
  assert.equal(variants.lines.length, 3);
  assert.equal(new Set(variants.lines.map(({ item }) => item.name)).size, 1);
  assert.deepEqual(variants.lines.map(({ item }) => item.variant).sort(), ["Magic", "Normal", "Rare"]);
  assert.ok(variants.lines.every(({ item }) => item.group === null && item.iconUrl === null));
});

test("optional amounts are independent, preserve legitimate zero activity and reject ambiguous identity", async () => {
  const data = await fixture("Currency");
  const alch = data.lines.find((line) => line.id === "alch");
  const meta = data.items.find((item) => item.id === "alch");
  const raw = { core: { primary: "exalted", rates: { divine: 0.0025, chaos: 0 } },
    items: [{ ...meta, image: "//untrusted.example/gen/image/a" }],
    lines: [{ id: alch.id, primaryValue: 0, volumePrimaryValue: 0 }] };
  const normalized = normalizeOverview(raw, currency);
  assert.deepEqual({ ...normalized.rates }, { exalted: 1, divine: 0.0025 });
  assert.equal(normalized.lines[0].price, null);
  assert.equal(normalized.lines[0].activity, 0);
  assert.equal(normalized.lines[0].item.iconUrl, null);
  raw.lines[0] = { ...raw.lines[0], primaryValue: 0.123456789, volumePrimaryValue: -3 };
  assert.equal(normalizeOverview(raw, currency).lines[0].price, 0.123456789);
  assert.equal(normalizeOverview(raw, currency).lines[0].activity, null);
  assert.equal(normalizeOverview({ ...raw, core: {} }, currency).lines[0].price, null);
  assert.throws(() => normalizeOverview({ ...raw, lines: [] }, currency), /lines/);
  assert.throws(() => normalizeOverview({ ...raw, items: [] }, currency), /name/);
  assert.throws(() => normalizeOverview({ ...raw, lines: [raw.lines[0], raw.lines[0]] }, currency), /Duplicate/);

  const stash = await fixture("PrecursorTablets");
  const [item] = stash.lines;
  const stashRows = [
    { ...item, listingCount: 1.2 },
    { ...item, listingCount: 0, corrupted: !item.corrupted, primaryValue: undefined },
  ];
  const lines = normalizeOverview({ ...stash, lines: stashRows }, tablets).lines;
  assert.equal(lines[0].activity, null);
  assert.equal(lines[1].price, null);
  assert.equal(lines[1].activity, 0);
  assert.notEqual(lines[0].item.key, lines[1].item.key);
  assert.throws(() => normalizeOverview({ ...stash, lines: [{ ...item, corrupted: undefined }] }, tablets), /identity/);
  assert.throws(() => normalizeOverview({ ...stash, lines: [item, item] }, tablets), /Duplicate/);
});

test("discovery uses the first eligible trade entry and rejects ambiguous or malformed lists", async () => {
  assert.deepEqual(validateLeagueList(await fixture("leagues")), { id: "Forbidden Rites", name: "Forbidden Rites" });
  for (const input of [
    null, [], { leagues: available("Candidate") },
    [{ id: "Candidate" }], [{ id: "Candidate", name: "Candidate" }, null],
    [{ id: "Candidate", name: "Candidate" }, { id: "candidate", name: "Other" }],
    [{ id: "Candidate", name: "Candidate" }, { id: "Other", name: "candidate" }],
    ...[" Standard ", "Standard", "Hardcore", "HC Candidate", "Candidate SSF", "Ruthless Test",
      "Solo Self-Found Candidate", "Private League"].map(available),
  ])
    assert.throws(() => validateLeagueList(input));
});

test("M1 config keys league starts exactly and permits new categories in either supported family", () => {
  const config = marketConfig({ market: {
    league_start_by_id: { "Example Trade": "2026-10-25T01:30:00Z" },
    additional_sources: { exchange: ["Future-Exchange"], stash: ["FutureStash"] },
  } });
  assert.equal(config.leagueStartById.get("Example Trade"), Date.UTC(2026, 9, 25, 1, 30));
  assert.equal(config.leagueStartById.get("example trade"), undefined);
  assert.deepEqual(config.sources.slice(-2), [
    { type: "Future-Exchange", family: "exchange" }, { type: "FutureStash", family: "stash" },
  ]);
  const defaultSources = marketConfig().sources;
  assert.deepEqual(defaultSources.filter(({ type }) => type === "Forgemarks"),
    [{ type: "Forgemarks", family: "exchange" }]);
  assert.deepEqual(marketConfig({ market: { additional_sources: { exchange: ["Forgemarks"] } } }).sources,
    defaultSources);
  assert.throws(() => marketConfig({ market: { additional_sources: { exchange: ["Forgemarks", "forgemarks"] } } }),
    /Duplicate market category/);
  assert.throws(() => marketConfig({ market: { additional_sources: { stash: ["Forgemarks"] } } }),
    /Duplicate market category/);
  for (const invalid of ["2026-02-30T12:00:00Z", "2026-11-24T07:00:00+02:00", "2026-11-24"])
    assert.throws(() => marketConfig({ market: { league_start_by_id: { League: invalid } } }), /UTC/);
  for (const invalid of ["../Currency", "currency", "leagues", "UniqueWeapons"])
    assert.throws(() => marketConfig({ market: { additional_sources: { exchange: [invalid] } } }), /category/i);
});

async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "reporter-market-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "market.sqlite");
}

test("zero-lifetime direct responses are accepted while stale cache evidence is rejected", async () => {
  const data = await fixture("Currency");
  let now = Date.UTC(2026, 11, 3, 10, 0, 0) + 450;
  let call = 0;
  const provider = new PoeNinja(async () => {
    const date = new Date(now - 1_450).toUTCString();
    const current = call++;
    if (current === 0) return Response.json(data, { headers: {
      etag: '"zero"', date, "cache-control": "no-cache, max-age=0",
    } });
    if (current === 1) return status(304, {
      etag: 'W/"zero"', date, "cache-control": "no-cache, max-age=0",
    });
    if (current === 2) return Response.json(data, { headers: { age: "1", "cache-control": "max-age=0" } });
    if (current === 3) return Response.json(data, { headers: { age: "0", "cf-cache-status": "HIT",
      "cache-control": "max-age=0" } });
    if (current === 4) return Response.json(data, { headers: { warning: '110 - "Response is stale"',
      "cache-control": "max-age=0" } });
    if (current === 5) return Response.json(data, { headers: { "cf-cache-status": "STALE",
      "cache-control": "max-age=0" } });
    return Response.json(data, { headers: { "cf-cache-status": "UPDATING", "cache-control": "max-age=0" } });
  }, () => now, async delay => { now += delay; });

  const direct = await provider.overview(available("First Trade"), currency, null, signal());
  assert.equal(direct.status, "ok");
  assert.equal(direct.metadata.nextRequestAt, now);
  const unchanged = await provider.overview(available("First Trade"), currency, '"zero"', signal());
  assert.equal(unchanged.status, "unchanged");
  assert.equal(unchanged.metadata.nextRequestAt, now);
  for (let index = 0; index < 5; index++) {
    const stale = await provider.overview(available("First Trade"), currency, '"zero"', signal());
    assert.equal(stale.status, "stale", `stale response ${index}`);
  }
});

test("restart, HTTP 304 and reordered 200s cannot create fresh independent observations", async (t) => {
  const path = await isolated(t);
  const data = await fixture("Currency");
  const changed = structuredClone(data);
  changed.lines.find(({ id }) => id === "chaos").primaryValue *= 1.5;
  const reordered = { ...data, lines: [...data.lines].reverse() };
  assert.equal(overviewFingerprint(normalizeOverview(data, currency)),
    overviewFingerprint(normalizeOverview(reordered, currency)));

  let now = Date.UTC(2026, 10, 30, 10, 0, 7);
  const startHour = marketHour(now);
  const clock = () => now;
  let mode = "initial";
  const calls = [];
  const provider = new PoeNinja(async (rawUrl, options) => {
    const url = new URL(rawUrl);
    const requestHeaders = new Headers(options.headers);
    assert.match(requestHeaders.get("user-agent"), /^PoE2EconomyReporter\//);
    calls.push(url.href);
    if (url.pathname.endsWith("/leagues")) {
      if (mode === "initial") return Response.json(available("First Trade"), { headers: { etag: '"league"' } });
      assert.equal(requestHeaders.get("if-none-match"), '"league"');
      if (mode === "stale") return Response.json(available("Other Trade"), {
        headers: { age: "7200", "cache-control": "public, max-age=1800" },
      });
      return status(304);
    }
    assert.equal(url.searchParams.get("league"), "First Trade");
    assert.equal(url.searchParams.get("type"), "Currency");
    switch (mode) {
      case "initial":
        return Response.json(data, { headers: { etag: '"first"', age: "68",
          date: "Mon, 30 Nov 2026 10:00:04 GMT", "cache-control": "public, max-age=1800" } });
      case "304":
        assert.equal(requestHeaders.get("if-none-match"), '"first"');
        return status(304);
      case "reorder":
        return Response.json(reordered, { headers: { etag: '"new"' } });
      case "stale":
        return Response.json(changed, { headers: { "cf-cache-status": "UPDATING" } });
      default:
        assert.equal(requestHeaders.get("if-none-match"), '"new"');
        return Response.json(changed);
    }
  }, clock, async delay => { now += delay; });

  let store = new MarketStore(path);
  const run = () => new MarketCollector(store, provider, new Map(), [currency], clock, () => {})
    .collect(marketHour(now), signal());
  await run();
  const league = store.currentLeague();
  const [first] = [...store.observationsAt(league, startHour)];
  assert.equal(league.selectedAt, now - 2_000);
  assert.equal(league.startAt, null);
  assert.equal(first.fetchedAt, now);
  assert.equal(first.sourceObservedAt, null);
  assert.equal(first.cacheAgeSeconds, 68);
  assert.equal(first.httpDate, Date.UTC(2026, 10, 30, 10, 0, 4));
  assert.equal(first.activityKind, "turnover");
  assert.equal(first.activityUnit, "divine");
  const rates = store.coreRates(league, startHour);
  assert.ok(rates.every(({ rate }) => rate > 0));
  assert.equal(rates.find(({ id }) => id === "divine").rate, data.core.rates.exalted);
  assert.equal(rates.find(({ id }) => id === "mirror").rate,
    data.lines.find(({ id }) => id === "mirror").primaryValue);
  assert.equal(store.sampleRates(league, first.sampleId).get("exalted"), data.core.rates.exalted);

  store.close();
  store = new MarketStore(path);
  t.after(() => store.close());
  await run();
  assert.equal(calls.length, 2);
  assert.equal(store.currentLeague().selectedAt, league.selectedAt);

  for (const next of ["304", "reorder", "stale", "changed"]) {
    mode = next;
    now += HOUR;
    await run();
    const health = store.sourceHealth("Currency", "exchange");
    const n = [...store.observationsAt(league, marketHour(now))].length;
    if (next === "changed") {
      assert.equal(health.status, "changed");
      assert.equal(n, data.lines.length);
    } else {
      assert.equal(health.status, next === "stale" ? "stale" : "unchanged");
      assert.equal(health.lastChangedAt, first.fetchedAt);
      assert.equal(n, 0);
      assert.ok(store.coreRates(league, marketHour(now)).every(({ rate }) => rate === null));
    }
    assert.equal(store.currentLeague().id, "First Trade");
    assert.equal(store.currentLeague().selectedAt, league.selectedAt);
  }
  assert.deepEqual([...store.history(league, first.key)].map(({ hour }) => hour), [startHour, startHour + 4]);
});

test("RC2 polls support unchanged comparisons, keep gaps, and share stored snapshots across restart", async t => {
  const path = await isolated(t);
  const source = { type: "UniqueArmours", family: "stash" };
  const start = Date.UTC(2026, 11, 2, 4, 10);
  const at = hour => start + hour * HOUR;
  const data = price => ({
    core: { primary: "divine", rates: { exalted: 400 } },
    lines: [{ itemId: "sacrosanctum", name: "Sacrosanctum", corrupted: false,
      primaryValue: price, listingCount: 20 }],
  });
  let now = start;
  let cycle = 0;
  let store = new MarketStore(path);
  t.after(() => store.close());
  const clock = () => now;
  const provider = () => new PoeNinja(async (raw, options) => {
    if (new URL(raw).pathname.endsWith("/leagues"))
      return Response.json(available(cycle < 170 ? "First Trade" : "Next Trade"));
    const header = new Headers(options.headers);
    if (cycle === 27)
      return Response.json(data(99), { headers: { age: "60", "cache-control": "max-age=60" } });
    if (cycle === 29) return status(404);
    if (cycle >= 35 && cycle <= 37)
      return Response.json(data(2), { headers: { etag: '"original"',
        date: new Date(at(34)).toUTCString(), "cache-control": "max-age=1800" } });
    if (cycle === 38) return new Response(null, { status: 304, headers: { etag: '"other"' } });
    if (cycle === 39)
      return Response.json(data(2), { headers: { etag: '"original"', date: new Date(at(34)).toUTCString() } });
    if (cycle === 41)
      return status(304, { age: "660" });
    if (cycle >= 4 && cycle <= 168 && cycle % 2 === 0) {
      assert.equal(header.get("if-none-match"), '"original"');
      return status(304);
    }
    return Response.json(data(cycle >= 169 ? 3 : 2), { headers: { etag: cycle >= 169 ? '"new"' : '"original"' } });
  }, clock, async delay => { now += delay; });
  let client = provider();
  const collect = async hour => {
    cycle = hour;
    now = at(hour);
    await new MarketCollector(store, client, new Map(), [source], clock, () => {})
      .collect(marketHour(now), signal());
  };
  const config = marketConfig();
  const read = () => new MarketAnalytics(store, config);
  await collect(0);
  const league = store.currentLeague();
  const [item] = store.catalog(league);
  const original = read().item(item.key, now).current;
  const initialPages = store.status().storage.pages;
  for (let hour = 1; hour <= 168; hour++) {
    if (hour === 28) continue;
    await collect(hour);
    if (hour === 3) {
      const current = read().item(item.key, now);
      assert.equal(current.status, "fresh");
      assert.equal(current.current.at, original.at);
      assert.equal(current.current.validatedAt, now);
    }
    if (hour === 6) assert.equal(read().item(item.key, now).change6h.percent, 0);
    if (hour === 34) assert.equal(read().item(item.key, now).change6h, null);
    if (hour >= 35 && hour <= 37) {
      assert.equal(read().item(item.key, now).status, "stale");
      assert.equal(store.sourceHealth(source.type, source.family).lastSuccessAt, at(34) + 2000);
    }
    if (hour === 38) assert.match(store.sourceHealth(source.type, source.family).error, /validator does not match/);
    if (hour === 39) {
      assert.equal(store.sourceHealth(source.type, source.family).status, "unchanged");
      assert.equal(read().item(item.key, now).status, "stale");
    }
    if (hour === 41) {
      const current = read().item(item.key, now);
      assert.equal(current.status, "fresh");
      assert.equal(current.current.validatedAt, now - 660_000);
      assert.equal(read().history(item.key, "league", now).coverage.lastAt, at(40) + 2000);
    }
  }
  const checkedAt = now;
  const stored = new DatabaseSync(path, { readOnly: true });
  try {
    for (const [table, count] of [["samples", 1], ["observations", 1], ["sample_rates", 2]])
      assert.equal(stored.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, count);
    assert.ok(store.status().storage.pages - initialPages <= 32);
  } finally { stored.close(); }
  store.close();
  store = new MarketStore(path);
  client = provider();
  assert.equal(store.status().schemaVersion, 10);
  const fresh = read().item(item.key, checkedAt);
  for (const hours of [6, 24, 168]) {
    const comparison = fresh[hours === 168 ? "change7d" : `change${hours}h`];
    assert.equal(comparison.percent, 0);
    assert.equal(comparison.current.timeBasis, "revalidated");
    assert.equal(comparison.reference.observation.sampleId, original.observation.sampleId);
  }
  assert.equal(fresh.current.at, original.at);
  assert.equal(fresh.current.validatedAt, checkedAt);
  const chart = read().history(item.key, "league", checkedAt);
  assert.ok(chart.points.some(({ timeBasis }) => timeBasis === "revalidated"));
  const card = buildItemCard(fresh, fresh.displayRange7d, "7d", checkedAt, { ...config.daily, analytics: config.analytics });
  assert.match(stripAnsi(card.embeds[0].description), /6h\s+0%\s+\(0 (?:Div|Ex)\)/);
  assert.match(card.embeds[0].footer.text, /Confirmed unchanged/);
  assert.match(card.files[0].description, /unchanged checks/);
  for (const [from, to] of [[27, 29], [35, 39], [41, 41]])
    assert.ok(chart.gaps.some(gap => gap.fromHour === marketHour(at(from)) && gap.toHour === marketHour(at(to))));
  const diagnostic = store.status().sources.find(({ endpoint }) => endpoint === source.type);
  assert.equal(diagnostic.lastSuccessAt, checkedAt);
  assert.equal(diagnostic.freshnessAt, checkedAt);
  assert.equal(diagnostic.lastChangedAt, original.at);
  assert.equal(diagnostic.latestObservationAt, original.at);
  const dailyAnalysis = read().daily(checkedAt);
  const daily = dailyAnalysis.sourceFreshness.find(({ source }) => source.type === "UniqueArmours");
  assert.equal(daily.status, "fresh");
  assert.equal(daily.freshnessAt, checkedAt);
  assert.match(JSON.stringify(buildDailyReport(dailyAnalysis, checkedAt, config.daily)), /unchanged confirmed/);

  await collect(169);
  const changed = read().item(item.key, now);
  assert.equal(changed.current.validatedAt, undefined);
  assert.equal(changed.change6h.percent, 50);
  assert.equal(changed.change6h.reference.timeBasis, "revalidated");
  await collect(170);
  assert.equal(store.currentLeague().generation, league.generation + 1);
  assert.equal(read().item(item.key, now).change6h, null);
  assert.equal([...store.validatedHistory(league, item.key, 0, marketHour(now), now)].length, 0);
});

test("ordinary partial failures preserve catalog and healthy new categories", async (t) => {
  const store = new MarketStore(await isolated(t));
  t.after(() => store.close());
  const config = marketConfig({ market: { additional_sources: { exchange: ["FutureTokens"], stash: ["FutureStash"] } } });
  const selected = config.sources.filter(({ type }) => ["Currency", "FutureTokens", "FutureStash"].includes(type));
  let now = Date.UTC(2026, 10, 30, 10);
  let phase = 0;
  const sleeps = [];
  const calls = [];
  const money = await fixture("Currency");
  const unique = await fixture("UniqueCharms");
  const provider = new PoeNinja(async (rawUrl) => {
    const url = new URL(rawUrl);
    const type = url.searchParams.get("type");
    calls.push(type);
    if (!type) return phase === 0 ? Response.json(available("Known Trade")) : Response.json([]);
    assert.equal(url.searchParams.get("league"), "Known Trade");
    if (type === "Currency") {
      if (phase === 0) return Response.json(money);
      if (phase === 1) return status(503, { "retry-after": "7200" });
      return status(503);
    }
    if (type === "FutureStash") {
      assert.ok(url.pathname.includes("/stash/current/item/"));
      return phase === 0 ? Response.json(unique) : Response.json({ core: {}, lines: [] });
    }
    assert.ok(url.pathname.includes("/exchange/current/"));
    const fresh = structuredClone(money);
    fresh.lines[0].primaryValue += phase + 1;
    return Response.json(fresh);
  }, () => now, async delay => { sleeps.push(delay); now += delay; });
  const run = () => new MarketCollector(store, provider, config.leagueStartById, selected, () => now, () => {})
    .collect(marketHour(now), signal());
  await run();
  const league = store.currentLeague();
  const entries = store.catalog(league);
  assert.equal(entries.find(({ source }) => source === "FutureTokens").group, null);
  const custom = entries.find(({ source }) => source === "FutureStash");
  const [observation] = [...store.history(league, custom.key)];
  assert.equal(observation.activityKind, "listings");
  assert.equal(observation.activityUnit, "count");
  for (phase = 1; phase <= 3; phase++) {
    calls.length = 0;
    now += HOUR;
    await run();
    assert.equal(calls.filter((type) => type === "Currency").length, [1, 0, 2][phase - 1]);
    assert.equal(store.currentLeague().id, "Known Trade");
    assert.deepEqual(store.catalog(league), entries);
    assert.equal(store.sourceHealth("FutureTokens", "exchange").status, "changed");
    assert.equal(store.sourceHealth("FutureStash", "stash").status, "unavailable");
    assert.equal(store.sourceHealth("leagues", "discovery").status, "unavailable");
  }
  assert.equal(sleeps.filter(delay => delay === 5_000).length, 1);
});

test("invalid first startup waits, verified rollover is transactional and rejects old generations", async (t) => {
  const path = await isolated(t);
  const store = new MarketStore(path);
  t.after(() => store.close());
  const data = await fixture("Currency");
  const start = "2026-10-25T01:30:00Z";
  const { leagueStartById } = marketConfig({ market: { league_start_by_id: { "New Trade": start } } });
  let now = Date.UTC(2026, 10, 30, 9);
  let discovery = available("Standard");
  let discoveryStatus = 200;
  let rowsAvailable = true;
  let overviewCalls = 0;
  const provider = new PoeNinja(async (rawUrl) => {
    if (new URL(rawUrl).pathname.endsWith("/leagues"))
      return Response.json(discovery, { status: discoveryStatus });
    overviewCalls++;
    return rowsAvailable ? Response.json(data) : status(404);
  }, () => now, async delay => { now += delay; });
  const run = () => new MarketCollector(store, provider, leagueStartById, [currency], () => now, () => {})
    .collect(marketHour(now), signal());
  await run();
  assert.equal(store.currentLeague(), null);
  assert.equal(overviewCalls, 0);

  now += HOUR;
  discovery = available("First Trade");
  await run();
  const first = store.currentLeague();
  assert.equal(first.selectedAt, now - 2_000);
  const instance = "https://fluxer.example/api";
  const key = "daily/2026-11-30/1";
  store.delivery.reserve(instance, "102", { key, guild: "100", channel: "101",
    digest: "old-report", nonce: "marker", requestedAt: now, eligibleUntil: now + HOUR });
  assert.ok(store.delivery.claim(instance, "102", key, now, null));
  store.delivery.sent(instance, "102", key, "123", now);
  const firstHour = marketHour(now);
  const catalog = store.catalog(first);
  assert.equal(first.startAt, null);
  now += HOUR;
  discovery = available("New Trade");
  discoveryStatus = 206;
  await run();
  assert.equal(store.currentLeague().id, first.id);
  assert.equal(store.currentLeague().selectedAt, first.selectedAt);
  assert.equal(store.sourceHealth("leagues", "discovery").error, "HTTP 206");
  discoveryStatus = 200;
  const write = new DatabaseSync(path);
  try {
    write.exec(`CREATE TRIGGER fail_rollover BEFORE DELETE ON catalog
      BEGIN SELECT raise(ABORT, 'simulated database error'); END;`);
    now += HOUR;
    discovery = available("New Trade");
    rowsAvailable = false;
    await assert.rejects(() => run(), /simulated database error/);
    assert.deepEqual(store.currentLeague(), first);
    assert.equal(store.delivery.get(instance, "102", key).rolloverRequested, 0);
    assert.equal([...store.observationsAt(first, firstHour)].length, catalog.length);
    write.exec("DROP TRIGGER fail_rollover");
  } finally {
    write.close();
  }
  await run();
  const next = store.currentLeague();
  assert.equal(next.id, "New Trade");
  assert.equal(next.selectedAt, now - 2_000);
  assert.equal(next.startAt, Date.parse(start));
  assert.equal(store.delivery.get(instance, "102", key).rolloverRequested, 1);
  assert.deepEqual(store.catalog(next), []);
  assert.equal(store.status().latestCurrencyHour, null);
  assert.deepEqual([...store.history(first, catalog[0].key)], []);
  assert.throws(() => store.recordOverview(first, store.sourceHealth("Currency", "exchange")), /changed while/);
  assert.equal(store.sourceHealth("Currency", "exchange").lastSuccessAt, null);

  now += HOUR;
  discovery = available("First Trade");
  rowsAvailable = true;
  await run();
  assert.notEqual(store.currentLeague().generation, first.generation);
  assert.deepEqual([...store.history(first, catalog[0].key)], []);
});

test("v5 upgrades with durable expiry for old messages and preserves current-league and Chase ownership", async t => {
  const path = await isolated(t);
  const config = marketConfig({retention: {daily_hours: 3, market_hours: 6}});
  const before = Date.UTC(2026, 11, 1, 7);
  const selectedAt = before + HOUR;
  const keys = ["daily/2026-12-01/1", "alert/1/10/item_price", "market/101/201",
    "chase/index/probe", "daily/2026-12-01/2", "alert/2/11/currency_rate"];
  const instance = "https://fluxer.example/api";
  const bot = "102";
  let store = new MarketStore(path);
  try {
    const discovery = checkedAt => ({ endpoint: "leagues", family: "discovery", hour: marketHour(checkedAt),
      status: "changed", checkedAt, lastSuccessAt: checkedAt, lastChangedAt: checkedAt, fingerprint: String(checkedAt),
      etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null, error: null });
    const old = store.recordDiscovery(null, {id: "Old", name: "Old"}, null, discovery(before));
    store.recordDiscovery(old, {id: "New", name: "New"}, null, discovery(selectedAt));
    for (const [index, key] of keys.entries()) {
      const time = index < 4 ? before : selectedAt;
      store.delivery.reserve(instance, bot, { key, guild: "100", channel: "101",
        digest: key, nonce: key, requestedAt: time, eligibleUntil: time + HOUR });
      assert.ok(store.delivery.claim(instance, bot, key, time, null));
      store.delivery.sent(instance, bot, key, String(700 + index), time);
    }
  } finally { store.close(); }
  const previous = new DatabaseSync(path);
  try {
    removeLifecycleTables(previous);
    previous.exec("DROP TABLE alert_outcomes; DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 5");
  } finally { previous.close(); }
  store = new MarketStore(path, true);
  try { assert.equal(store.status().retention, null); }
  finally { store.close(); }
  store = new MarketStore(path, false, config.retention);
  try {
    assert.equal(store.status().schemaVersion, 10);
    const rows = keys.map(key => store.delivery.get(instance, bot, key));
    assert.deepEqual(rows.map(row => row.rolloverRequested), [1, 1, 0, 0, 0, 0]);
    assert.deepEqual(rows.map(row => row.expiresAt), [
      before + 3 * HOUR, before + 24 * HOUR, before + 6 * HOUR, null, selectedAt + 3 * HOUR, selectedAt + 24 * HOUR,
    ]);
  } finally { store.close(); }
});

test("post-rollover WAL truncation yields to an open reader and succeeds after its snapshot closes", async t => {
  const path = await isolated(t);
  const store = new MarketStore(path);
  const reader = new DatabaseSync(path, {readOnly: true});
  const now = Date.UTC(2026, 11, 1, 7);
  const discovery = checkedAt => ({ endpoint: "leagues", family: "discovery", hour: marketHour(checkedAt),
    status: "changed", checkedAt, lastSuccessAt: checkedAt, lastChangedAt: checkedAt, fingerprint: String(checkedAt),
    etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null, error: null });
  try {
    const old = store.recordDiscovery(null, {id: "Old", name: "Old"}, null, discovery(now));
    reader.exec("BEGIN");
    assert.equal(reader.prepare("SELECT id FROM current_league").get().id, "Old");
    store.recordDiscovery(old, {id: "New", name: "New"}, null, discovery(now + HOUR));
    assert.equal(store.truncateWalAfterRollover().busy, 1);
    assert.equal(reader.prepare("SELECT id FROM current_league").get().id, "Old");
    reader.exec("COMMIT");
    assert.equal(store.truncateWalAfterRollover().busy, 0);
    assert.equal(reader.prepare("SELECT id FROM current_league").get().id, "New");
  } finally {
    reader.close();
    store.close();
  }
});

test("source-defined same-name variants keep separate histories when a later overview omits one", async (t) => {
  const store = new MarketStore(await isolated(t));
  t.after(() => store.close());
  const raw = await fixture("PrecursorTablets");
  const variants = normalizeOverview(raw, tablets).lines;
  let now = Date.UTC(2026, 10, 30, 13);
  const firstHour = marketHour(now);
  const provider = new PoeNinja(async (rawUrl) => {
    if (new URL(rawUrl).pathname.endsWith("/leagues")) return Response.json(available("Trade League"));
    if (marketHour(now) === firstHour) return Response.json(raw);
    const lines = raw.lines.filter(({ variant }) => variant !== "Magic")
      .map((line) => ({ ...line, primaryValue: line.primaryValue * 2 }));
    return Response.json({ ...raw, lines });
  }, () => now, async delay => { now += delay; });
  const collector = new MarketCollector(store, provider, new Map(), [tablets], () => now, () => {});
  await collector.collect(firstHour, signal());
  const league = store.currentLeague();
  now += HOUR;
  await collector.collect(firstHour + 1, signal());
  assert.equal(store.catalog(league).length, variants.length);
  for (const { item, price } of variants) {
    const history = [...store.history(league, item.key)];
    assert.deepEqual(history.map(({ price }) => price), item.variant === "Magic" ? [price] : [price, price * 2]);
  }
});

test("native core rates use the same sample's quotes and leave missing inputs unavailable", async (t) => {
  const store = new MarketStore(await isolated(t));
  t.after(() => store.close());
  const raw = await fixture("Currency");
  raw.core.primary = "exalted";
  raw.core.rates = { divine: 0.0025 };
  raw.lines = raw.lines.filter(({ id }) => id !== "annul");
  raw.lines.find(({ id }) => id === "divine").primaryValue = 400;
  raw.lines.find(({ id }) => id === "mirror").primaryValue = 320_000;
  let now = Date.UTC(2026, 10, 30, 13);
  const provider = new PoeNinja(async (rawUrl) => new URL(rawUrl).pathname.endsWith("/leagues")
    ? Response.json(available("Trade League")) : Response.json(raw), () => now, async delay => { now += delay; });
  const collector = new MarketCollector(store, provider, new Map(), [currency], () => now, () => {});
  await collector.collect(marketHour(now), signal());
  const league = store.currentLeague();
  const quotes = new Map(store.coreRates(league, marketHour(now)).map(({ id, rate }) => [id, rate]));
  assert.equal(quotes.size, 6);
  assert.equal(quotes.get("divine"), 400);
  assert.equal(quotes.get("mirror"), 800);
  assert.equal(quotes.get("annul"), null);
});

test("shutdown cancels a pending request without recording false source health", async (t) => {
  const store = new MarketStore(await isolated(t));
  t.after(() => store.close());
  let now = Date.UTC(2026, 10, 30, 13);
  const controller = new AbortController();
  let calls = 0;
  const provider = new PoeNinja(async (rawUrl, { signal }) => {
    calls++;
    if (new URL(rawUrl).pathname.endsWith("/leagues")) return Response.json(available("Trade League"));
    controller.abort();
    signal.throwIfAborted();
  }, () => now, async delay => { now += delay; });
  const collector = new MarketCollector(store, provider, new Map(), [currency, tablets], () => now, () => {});
  await collector.collect(marketHour(now), controller.signal);
  assert.equal(calls, 2);
  assert.ok(store.currentLeague());
  assert.equal(store.sourceHealth("Currency", "exchange"), null);
  assert.equal(store.sourceHealth("PrecursorTablets", "stash"), null);
});

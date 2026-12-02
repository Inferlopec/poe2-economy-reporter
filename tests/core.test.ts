import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configure } from "../dist/config.js";
import {
  activeSources,
  bossIds,
  baseline,
  classify,
  coverage,
  current,
  ingest,
  normalize,
  recentRetrieval,
  usableForAlerts,
} from "../dist/market.js";
import { discover, refresh } from "../dist/api.js";
import { percentile, reserveSignals, signals } from "../dist/analysis.js";
import {
  alertPayload,
  complete,
  currencyCard,
  report,
  split,
  validate,
} from "../dist/format.js";
import { demo } from "../dist/demo.js";
import { emptyHistory, emptyState, HOUR, sources } from "../dist/model.js";
import {
  atomic,
  loadHistory,
  loadState,
  lock,
  saveHistory,
  saveState,
} from "../dist/storage.js";
const c = configure({}, {});
const now = Date.UTC(2026, 0, 15, 9);
const fixture = async (s: string) =>
  JSON.parse(
    await readFile(new URL(`./fixtures/${s}.json`, import.meta.url), "utf8"),
  );
const raw = (value = 1, volume = 100, id = "rune") => ({
  core: {
    primary: "divine",
    rates: { exalted: 500, chaos: 10 },
    items: [{ id, name: id }],
  },
  lines: [{ id, primaryValue: value, volumePrimaryValue: volume }],
});
const fetcher = (fn: Function) =>
  (async (...args: unknown[]) => fn(...args)) as typeof fetch;
for (const source of sources)
  test(`representative adapter: ${source}`, async () => {
    const observations = normalize(
      await fixture(source),
      source,
      "Forbidden Rites",
      now,
      c,
    );
    assert.ok(observations.length);
    assert.ok(
      observations.every((o) => Number.isFinite(o.price) && o.price > 0),
    );
  });
test("configuration defaults, merge, lists and timezone", () => {
  const x = configure(
    {
      currency: { excluded_ids: ["foo"] },
      liquidity: { exchange_min_volume_divine: { Runes: 50 } },
    },
    { TZ: "UTC" },
  );
  assert.equal(x.timezone, "UTC");
  assert.equal(x.liquidity.exchange_min_volume_divine["Currency"], 20);
  assert.equal(x.liquidity.exchange_min_volume_divine["Runes"], 50);
  assert.deepEqual(x.currency.excluded_ids, ["foo"]);
  assert.deepEqual(configure({}, {}).alerts.categories, [
    "socketable",
    "lineage_supports",
    "crafting",
    "uniques",
    "boss_fragments",
  ]);
  const independent = configure(
    {
      daily_report: { categories: ["socketable"] },
      alerts: { categories: ["boss_fragments"] },
    },
    {},
  );
  assert.deepEqual(independent.daily_report.categories, ["socketable"]);
  assert.deepEqual(independent.alerts.categories, ["boss_fragments"]);
  assert.deepEqual(configure({ alerts: { categories: [] } }, {}).alerts.categories, []);
  assert.equal(
    configure({ timezone: "Europe/Riga" }, { TZ: "UTC" }).timezone,
    "Europe/Riga",
  );
});
for (const invalid of [
  { bad: true },
  { alerts: { enabled: "yes" } },
  { sources: { disabled: ["Currency"] } },
  { sources: { disabled: ["NoSuch"] } },
  { sources: { disabled: ["Idols", "Idols"] } },
  { freshness: { max_unchanged_hours: 0.5 } },
  { daily_report: { time: "24:00" } },
  { daily_report: { categories: [] } },
  {
    daily_report: {
      mover_thresholds: { boss_fragments: { min_change_percent: 10 } },
    },
  },
  { daily_report: { mover_thresholds: { uniques: { min_change_divine: 0 } } } },
  { daily_report: { mover_thresholds: { crafting: { min_change_percent: "10" } } } },
  { alerts: { categories: ["not-a-category"] } },
  { alerts: { categories: ["uniques", "uniques"] } },
  { alerts: { max_per_day: 4 } },
  { alerts: { confirmation_checks: 1 } },
  { alerts: { category: { min_affected_percent: 101 } } },
  { alerts: { item: { window_hours: 168 } } },
  {
    classification: {
      overrides: [{ source: "Currency", id: "divine", group: null }],
    },
  },
  {
    classification: {
      overrides: [{ source: "Runes", id: "a", group: "uniques" }],
    },
  },
  {
    classification: {
      overrides: [{ source: "Abyss", id: "a", group: "crafting" }],
    },
  },
])
  test(`reject config ${JSON.stringify(invalid)}`, () =>
    assert.throws(() => configure(invalid, {})));
test("source-specific conversion direction and activity", () => {
  const d = raw(100, 200);
  d.core.primary = "exalted";
  d.core.rates = { divine: 0.002, chaos: 0.02 } as never;
  const [o] = normalize(d, "Runes", "L", now, c);
  assert.equal(o!.price, 0.2);
  assert.equal(o!.activity, 0.4);
});
test("source-specific synthetic cores are retained independently", async () => {
  const a = normalize(await fixture("Currency"), "Currency", "L", now, c)[0]!;
  const b = normalize(
    await fixture("UniqueWeapons"),
    "UniqueWeapons",
    "L",
    now,
    c,
  )[0]!;
  assert.notEqual(a.rates.exalted, b.rates.exalted);
});
test("mixed IDs, exclusions, boss rules, dormant and activation", () => {
  assert.equal(
    classify("Ritual", "an-audience-with-the-king", c),
    "boss_fragments",
  );
  assert.equal(classify("Breach", "breach-splinter", c), null);
  assert.equal(classify("Fragments", "twilight-reliquary-key", c), null);
  assert.equal(classify("Abyss", "ancient-rib", c), null);
  const x = configure(
    {
      classification: {
        overrides: [
          { source: "Abyss", id: "ancient-rib", group: "boss_fragments" },
        ],
      },
    },
    {},
  );
  assert.ok(activeSources(x).includes("Abyss"));
  assert.equal(classify("Abyss", "ancient-rib", x), "boss_fragments");
  const y = configure(
    { sources: { disabled: ["Abyss"] }, classification: x.classification },
    {},
  );
  assert.equal(classify("Abyss", "ancient-rib", y), null);
  assert.ok(coverage(y, "boss_fragments").includes("Abyss"));
});
test("stash variants/corruption stay separate; overrides apply to all", () => {
  const x = configure(
    {
      classification: {
        overrides: [{ source: "UniqueWeapons", id: "id", group: null }],
      },
    },
    {},
  );
  const d = {
    core: raw().core,
    lines: [
      {
        itemId: "id",
        name: "Name",
        primaryValue: 2,
        listingCount: 50,
        variant: "A",
        corrupted: false,
      },
      {
        itemId: "id",
        name: "Name",
        primaryValue: 3,
        listingCount: 50,
        variant: "B",
        corrupted: true,
      },
    ],
  };
  const o = normalize(d, "UniqueWeapons", "L", now, x);
  assert.notEqual(o[0]!.key, o[1]!.key);
  assert.ok(o.every((x) => x.group === null));
});
test("baseline closest, tie earlier, endpoint activity, no zero or cross-league", () => {
  const h = emptyHistory("L");
  ingest(h, "Runes", raw(1), now - 7 * HOUR, c);
  ingest(h, "Runes", raw(2), now - 5 * HOUR, c);
  ingest(h, "Runes", raw(3), now, c);
  const o = h.sources.Runes!.observations[0]!;
  assert.equal(baseline(o, h, 6, c)!.price, 1);
  h.observations[0]!.activity = 0;
  assert.equal(baseline(o, h, 6, c)!.price, 2);
  h.observations[1]!.league = "Other";
  assert.equal(baseline(o, h, 6, c), undefined);
});
test("freshness ignores order, metadata and ETag changes", () => {
  const h = emptyHistory("L");
  ingest(h, "Runes", raw(), now, c, "a");
  ingest(h, "Runes", { ...raw(), irrelevant: "changed" }, now + HOUR, c, "b");
  assert.equal(h.sources.Runes!.changed, now);
  assert.ok(usableForAlerts(h.sources.Runes, c, now + 2 * HOUR));
  assert.ok(!usableForAlerts(h.sources.Runes, c, now + 2 * HOUR + 1));
  assert.ok(recentRetrieval(h.sources.Runes, c, now + 3 * HOUR));
  assert.ok(!recentRetrieval(h.sources.Runes, c, now + 3 * HOUR + 1));
});
test("304 advances retrieval, not content evidence or content freshness", async () => {
  const x = configure(
    { sources: { disabled: activeSources(c).filter((s) => s !== "Currency") } },
    {},
  );
  const h = emptyHistory("L");
  ingest(h, "Currency", raw(1, 100, "divine"), now, x, "e");
  const evidence = h.sources.Currency!.observations[0]!.evidence;
  await refresh(
    h,
    x,
    now + 24 * HOUR,
    fetcher(() => new Response(null, { status: 304 })),
  );
  assert.equal(h.sources.Currency!.changed, now);
  assert.equal(h.sources.Currency!.at, now + 24 * HOUR);
  assert.equal(h.sources.Currency!.observations[0]!.at, now + 24 * HOUR);
  assert.equal(h.sources.Currency!.observations[0]!.evidence, evidence);
  assert.equal(h.observations.length, 2);
  assert.ok(recentRetrieval(h.sources.Currency, x, now + 24 * HOUR));
  assert.ok(!usableForAlerts(h.sources.Currency, x, now + 24 * HOUR));
});
test("daily report uses unchanged Unique data and expires by retrieval age", async () => {
  const source = "UniqueAccessories";
  const x = configure(
    {
      daily_report: { categories: ["uniques"] },
      sources: {
        disabled: activeSources(c).filter((s) => s !== "Currency" && s !== source),
      },
    },
    {},
  );
  const h = emptyHistory("L");
  const currency = await fixture("Currency");
  const uniques = await fixture(source);
  const first = now - 25 * HOUR;
  ingest(h, "Currency", currency, first, x);
  ingest(h, source, uniques, first, x, "unique");
  for (let at = first + HOUR; at <= now; at += HOUR) {
    const errors = await refresh(
      h,
      x,
      at,
      fetcher((url: string) => {
        const type = new URL(url).searchParams.get("type");
        if (type === "Currency") {
          return Response.json(currency, {
            headers: at === now - HOUR ? { "cache-control": "max-age=7200" } : {},
          });
        }
        return at === now
          ? new Response(null, { status: 304 })
          : Response.json(uniques, { headers: { etag: "unique" } });
      }),
    );
    assert.deepEqual(errors, []);
  }
  assert.equal(h.sources[source]!.changed, first);
  const currentUnique = current(h, x, now).find((o) => o.name === "Mageblood")!;
  assert.equal(currentUnique.at, now);
  assert.equal(baseline(currentUnique, h, 24, x)?.at, now - 24 * HOUR);
  assert.ok(!current(h, x, now, usableForAlerts).some((o) => o.source === source));

  const output = JSON.stringify(report(h, x, now));
  assert.match(output, /Mageblood/);
  assert.doesNotMatch(output, /STALE \/ INCOMPLETE/);

  const failureAt = now + HOUR / 2;
  const errors = await refresh(
    h, x, failureAt, fetcher(() => new Response(null, { status: 503 })),
  );
  assert.equal(errors.length, 1);
  assert.equal(h.sources[source]!.at, now);
});
test("304 cannot turn a rate-limit placeholder into a fresh source", async () => {
  const x = configure(
    { sources: { disabled: activeSources(c).filter((s) => s !== "Currency") } },
    {},
  );
  const h = emptyHistory("L");
  await refresh(h, x, now, fetcher(() => new Response(null, { status: 429 })));
  const errors = await refresh(
    h, x, now + HOUR, fetcher(() => new Response(null, { status: 304 })),
  );
  assert.equal(errors.length, 1);
  assert.ok(!recentRetrieval(h.sources.Currency, x, now + HOUR));
});
test("failures do not extend freshness, disabled sources never fetched", async () => {
  const x = configure(
    { sources: { disabled: activeSources(c).filter((s) => s !== "Currency") } },
    {},
  );
  const h = emptyHistory("L");
  ingest(h, "Currency", raw(1, 100, "divine"), now, x);
  let calls = 0;
  const e = await refresh(
    h,
    x,
    now + HOUR,
    fetcher(() => {
      calls++;
      return new Response("", { status: 503 });
    }),
  );
  assert.equal(calls, 1);
  assert.equal(e.length, 1);
  assert.equal(h.sources.Currency!.at, now);
  assert.ok(!recentRetrieval(h.sources.Currency, x, now));
});
test("league discovery fallback and first failure", async () => {
  assert.equal(
    await discover(
      c,
      "Last",
      fetcher(() => {
        throw Error();
      }),
    ),
    "Last",
  );
  await assert.rejects(
    discover(
      c,
      null,
      fetcher(() => {
        throw Error();
      }),
    ),
  );
  assert.equal(
    await discover(
      c,
      null,
      fetcher(() => Response.json([{ id: "New" }])),
    ),
    "New",
  );
});
test("all rankings and split preserve rows; currency stays separate", () => {
  const { c, h, now } = demo();
  const p = report(h, c, now);
  p.forEach(validate);
  assert.ok(p.length > 1);
  const text = JSON.stringify(p);
  assert.ok(text.includes("Boss Fragments"));
  assert.ok(text.includes("Most expensive"));
  assert.ok(!text.includes("transmute:"));
  const cards = p.flatMap((p) => p.cards!);
  assert.equal(
    cards.filter((x) => x.title?.includes("Market movements")).length,
    4,
  );
  assert.equal(
    cards.filter((x) => x.title?.includes("Most expensive")).length,
    5,
  );
});
test("payload boundaries, unicode bytes and long name continuation", () => {
  assert.throws(() => validate({ cards: [{ description: "x".repeat(4001) }] }));
  assert.throws(() =>
    validate({ cards: Array(11).fill({ description: "a" }) }),
  );
  assert.throws(() =>
    validate({
      cards: [
        { description: "a".repeat(3500) },
        { description: "b".repeat(3500) },
      ],
    }),
  );
  const name = "𐐀".repeat(5000);
  const p = split([{ title: "Long name", description: name }]);
  assert.equal(
    p
      .flatMap((x) => x.cards!)
      .map((c) => c.description)
      .join(""),
    name,
  );
  p.forEach(validate);
});
test("reduced coverage disclosed and failed source blocks report", () => {
  const { h, now } = demo();
  const x = configure({ sources: { disabled: ["Idols"] } }, {});
  assert.ok(JSON.stringify(report(h, x, now)).includes("Reduced coverage"));
  h.sources.Runes!.error = "failed";
  assert.equal(complete(h, x, now), false);
  assert.ok(JSON.stringify(report(h, x, now)).includes("INCOMPLETE"));
});
test("percentile ties and singleton", () => {
  assert.equal(percentile([1], 1), 0.5);
  assert.equal(percentile([1, 1, 3], 1), 0.25);
});
test("individual confirmation, duplicate, cooldown and repeat-price", () => {
  const { h, c, now } = demo();
  const s = emptyState();
  let out = signals(h, c, s, now);
  assert.equal(out.length, 0);
  assert.equal(signals(h, c, s, now + 1000).length, 0);
  for (const source of Object.values(h.sources))
    for (const o of source.observations) {
      o.evidence += "new";
      o.at += HOUR;
    }
  out = signals(h, c, s, now + HOUR);
  assert.ok(out.some((x) => x.source !== "group"));
  reserveSignals(s, out, now + HOUR);
  assert.ok(out.every(({key}) => s.memory[key]?.lastAt === now + HOUR && !s.memory[key]?.pending));
  assert.equal(signals(h, c, s, now + HOUR).length, 0);
});
test("alert categories gate item and group alerts and reset only disabled confirmations", () => {
  const { h, c: config, now } = demo({
    daily_report: { categories: ["socketable"] },
    alerts: { categories: ["uniques"] },
  });
  const state = emptyState();
  const disabledItem = h.observations.find((o) => o.group === "socketable")!;
  const itemKey = `${h.league}:item:${disabledItem.key}`;
  const groupKey = `${h.league}:group:socketable:1`;
  state.memory[itemKey] = {
    lastAt: now - 1000,
    lastPrice: 4,
    pending: { direction: 1, count: 1, evidence: "pending-item", at: now },
  };
  state.memory[groupKey] = {
    lastAt: now - 2000,
    armed: false,
    pending: { direction: 1, count: 1, evidence: "pending-group", at: now },
  };
  state.alerts.push({
    day: "2026-01-15",
    expires: now + HOUR,
    signals: [],
    part: { payload: { text: "already reserved" }, status: "unknown" },
  });

  const out = signals(h, config, state, now);
  assert.ok(out.every((signal) => signal.group === "uniques"));
  assert.equal(state.memory[itemKey]!.pending, undefined);
  assert.equal(state.memory[itemKey]!.lastAt, now - 1000);
  assert.equal(state.memory[itemKey]!.lastPrice, 4);
  assert.equal(state.memory[groupKey]!.pending, undefined);
  assert.equal(state.memory[groupKey]!.lastAt, now - 2000);
  assert.equal(state.memory[groupKey]!.armed, false);
  assert.equal(state.alerts.length, 1);
  assert.equal(state.alerts[0]!.part.status, "unknown");
});
test("reclassified items confirm in an enabled category despite retained disabled-category history", () => {
  const config = configure({
    classification: {
      overrides: [{ source: "Runes", id: "rune", group: "crafting" }],
    },
    alerts: { categories: ["crafting"] },
  }, {});
  const h = emptyHistory("L");
  const state = emptyState();
  ingest(h, "Runes", raw(1), now - 12 * HOUR, c);
  ingest(h, "Runes", raw(1.01), now - 6 * HOUR, config);
  ingest(h, "Runes", raw(2), now, config);
  ingest(h, "Currency", raw(1, 100, "divine"), now, config);
  const key = `L:item:${h.sources.Runes!.observations[0]!.key}`;

  assert.ok(h.observations.some((o) => o.group === "socketable"));
  assert.equal(signals(h, config, state, now).length, 0);
  assert.equal(state.memory[key]!.pending!.count, 1);

  ingest(h, "Runes", raw(2.1), now + HOUR, config);
  const confirmed = signals(h, config, state, now + HOUR);
  assert.equal(state.memory[key]!.pending!.count, 2);
  assert.ok(confirmed.some((signal) => signal.key === key && signal.group === "crafting"));
});
test("group denominator rounds upward and rearming persists", () => {
  const { h, c, now } = demo();
  const s = emptyState();
  signals(h, c, s, now);
  for (const source of Object.values(h.sources))
    for (const o of source.observations) {
      o.evidence += "new";
      o.at += HOUR;
    }
  const out = signals(h, c, s, now + HOUR);
  assert.ok(out.some((x) => x.source === "group" && x.denominator! >= 10));
  const group = out.find((x) => x.source === "group")!;
  reserveSignals(s, [group], now + HOUR);
  assert.equal(s.memory[group.key]!.armed, false);
});
test("atomic storage, lock contention, corruption retained", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poe-test-"));
  try {
    const release = await lock(dir);
    await assert.rejects(lock(dir));
    await release();
    const h = emptyHistory("L");
    await saveHistory(dir, h);
    assert.deepEqual(await loadHistory(dir, "L"), h);
    await saveState(dir, emptyState());
    assert.equal((await loadState(dir)).version, 1);
    await writeFile(join(dir, "state.json"), "{broken");
    await assert.rejects(loadState(dir));
    assert.equal(await readFile(join(dir, "state.json"), "utf8"), "{broken");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("offline demo command cannot fetch or modify production state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poe-demo-"));
  try {
    const script =
      "globalThis.fetch=()=>{throw Error('Network forbidden')};console.log=()=>{};const {main}=await import('./dist/cli.js');await main(['preview','--demo']);";
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { env: { ...process.env, DATA_DIR: dir }, encoding: "utf8" },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    await assert.rejects(stat(join(dir, "state.json")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("unrelated updates cannot confirm a group; stale cycles reset pending", () => {
  const { h, c, now } = demo();
  const s = emptyState();
  signals(h, c, s, now);
  h.sources.Currency!.fingerprint = "unrelated";
  assert.equal(signals(h, c, s, now + 1000).length, 0);
  signals(h, c, s, now + 4 * HOUR);
  assert.ok(Object.values(s.memory).every((m) => !m.pending));
});
test("source disabled data ignored, and Currency baseline survives unrelated mapping edit", () => {
  const { h, c, now } = demo();
  const o = h.sources.Currency!.observations.find((o) => o.id === "divine")!;
  const x = configure({ sources: { disabled: ["Idols"] } }, {});
  assert.ok(!current(h, x, now).some((o) => o.source === "Idols"));
  assert.ok(baseline(o, h, 24, x));
});
test("valid JSON with invalid nested delivery state blocks sends", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poe-corrupt-"));
  try {
    await atomic(join(dir, "state.json"), {
      ...emptyState(),
      memory: { x: { lastPrice: -4 } },
    });
    await assert.rejects(loadState(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("currency anchor ratios use the pair, independent of Div-price change", () => {
  const { h, c, now } = demo();
  const text = currencyCard(h, c, now).description!;
  assert.match(
    text,
    /⚪ \*\*0%\*\* \| \*\*500 Ex per Div\*\* \| Divine \/ Exalted/,
  );
  assert.match(
    text,
    /⚪ \*\*0%\*\* \| \*\*50 Ex per Chaos\*\* \| Chaos \/ Exalted/,
  );
  assert.match(
    text,
    /⚪ \*\*0%\*\* \| \*\*800 Div per Mirror\*\* \| Mirror \/ Divine/,
  );
});
test("first-fetch 429 honors an HTTP-date Retry-After without corrupting state", async () => {
  const x = configure(
    { sources: { disabled: activeSources(c).filter((s) => s !== "Currency") } },
    {},
  );
  const h = emptyHistory("L");
  let calls = 0;
  const net = fetcher(() => {
    calls++;
    return new Response("", {
      status: 429,
      headers: { "retry-after": new Date(now + 3 * HOUR).toUTCString() },
    });
  });
  await refresh(h, x, now, net);
  assert.equal(h.sources.Currency!.nextFetch, now + 3 * HOUR);
  await refresh(h, x, now + HOUR, net);
  assert.equal(calls, 1);
  assert.ok(JSON.stringify(h).includes("Rate limited"));
});
test("unknown inherited config keys are rejected", () =>
  assert.throws(() => configure(JSON.parse('{"__proto__":{}}'), {})));
const selectedFragments = [
  ["simulacrum", "Simulacrum"],
  ["cowardly-fate", "Cowardly Fate"],
  ["faded-crisis-fragment", "Faded Crisis Fragment"],
  ["kulemaks-invitation", "Kulemak's Invitation"],
  ["victorious-fate", "Victorious Fate"],
  ["breachlord-sac", "Breachlord Sac"],
  ["deadly-fate", "Deadly Fate"],
  ["weathered-crisis-fragment", "Weathered Crisis Fragment"],
  ["call-of-the-shadows", "Call of the Shadows"],
  ["ancient-crisis-fragment", "Ancient Crisis Fragment"],
  ["ravens-reflection", "Raven's Reflection"],
  ["origin-cradle", "Origin Cradle"],
  ["origin-spark", "Origin Spark"],
  ["origin-core", "Origin Core"],
] as const;

test("Fragments membership exactly matches the screenshot's 14 names and API IDs", async () => {
  const data = await fixture("Fragments");
  const observations = normalize(data, "Fragments", "L", now, c);
  const selected = new Set(selectedFragments.map(([id]) => id));
  assert.deepEqual(new Set(bossIds.Fragments), selected);
  for (const [id, name] of selectedFragments) {
    assert.equal(
      data.items.find((item: { id: string }) => item.id === id)?.name,
      name,
    );
    const row = observations.find((o) => o.id === id)!;
    assert.equal(row.name, name);
    assert.equal(row.group, "boss_fragments");
    assert.ok(row.activity >= c.liquidity.boss_fragments_min_volume_divine);
  }
  assert.ok(
    observations
      .filter((o) => !selected.has(o.id as never))
      .every((o) => o.group === null),
  );
  assert.equal(
    classify("Ritual", "an-audience-with-the-king", c),
    "boss_fragments",
  );
  assert.equal(classify("Breach", "breachstone", c), "boss_fragments");
  assert.equal(classify("Fragments", "unreviewed-future-entry", c), null);
});

test("selected Fragments support top-ten ranking and a confirmed group alert without lowering filters", async () => {
  const config = configure(
    {
      sources: { disabled: ["Ritual", "Breach"] },
      daily_report: { categories: ["boss_fragments"] },
    },
    {},
  );
  const h = emptyHistory("L");
  const state = emptyState();
  const fragments = await fixture("Fragments");
  const currency = await fixture("Currency");
  const stage = (at: number, factor: number) => {
    const data = structuredClone(fragments);
    for (const row of data.lines) row.primaryValue *= factor;
    const money = structuredClone(currency);
    for (const row of money.lines) row.volumePrimaryValue += factor;
    ingest(h, "Currency", money, at, config);
    ingest(h, "Fragments", data, at, config);
  };
  stage(now - 24 * HOUR, 1);
  stage(now - 6 * HOUR, 1);
  stage(now - HOUR, 1.3);
  assert.equal(signals(h, config, state, now - HOUR).length, 0);
  stage(now, 1.4);
  const selected = current(h, config, now).filter(
    (o) => o.group === "boss_fragments",
  );
  assert.equal(selected.length, 14);
  const group = signals(h, config, state, now).find(
    (s) =>
      s.source === "group" && s.group === "boss_fragments" && s.direction === 1,
  );
  assert.ok(group);
  assert.equal(group.denominator, 14);
  assert.equal(group.count, 14);
  const cards = report(h, config, now).flatMap((p) => p.cards!);
  const ranking = cards.find(
    (card) => card.title === "🗝️ Boss Fragments — Most expensive",
  )!;
  const expected = selected
    .sort((a, b) => b.price - a.price || a.key.localeCompare(b.key))
    .slice(0, 10);
  const rows = ranking
    .description!.split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => /^(?:🟩|🟥|⚪) \*\*/.test(line));
  assert.equal(rows.length, 10);
  expected.forEach((o, i) =>
    assert.ok(rows[i]!.endsWith(` | ${o.name}`)),
  );
});

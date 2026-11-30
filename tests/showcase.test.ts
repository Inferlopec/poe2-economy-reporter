import { test } from "node:test";
import assert from "node:assert/strict";
import { showcase } from "../dist/showcase.js";
import { categoryStyles, validate } from "../dist/format.js";
import { bossIds } from "../dist/market.js";
import { demo } from "../dist/demo.js";

const caseIds = [
  "daily",
  "currency",
  "fragments",
  "item-up",
  "item-down",
  "group-up",
  "group-down",
  "combined",
  "no-history",
  "empty",
  "reduced",
  "stale",
  "long-names",
];

test("complete suite is deterministic, labeled, validated and covers every case", () => {
  const suite = showcase();
  assert.deepEqual(showcase(), suite);
  assert.deepEqual(new Set(suite.cases.map((c) => c.id)), new Set(caseIds));
  assert.equal(
    suite.totalMessages,
    suite.cases.reduce((n, c) => n + c.messages.length, 0),
  );
  for (const scenario of suite.cases)
    for (const [i, payload] of scenario.messages.entries()) {
      validate(payload);
      assert.ok(payload.text.startsWith(`[DEMO] ${scenario.id}`));
      assert.ok(
        payload.text.endsWith(`Part ${i + 1}/${scenario.messages.length}`),
      );
      assert.ok(payload.cards.every((c) => c.title.startsWith("[DEMO]")));
    }
});

test("alert cases render both directions for all groups and preserve three combined examples", () => {
  for (const id of [
    "item-up",
    "item-down",
    "group-up",
    "group-down",
    "combined",
  ]) {
    const scenario = showcase(id).cases[0];
    assert.equal(scenario.messages.length, 5);
    for (const group of [
      "socketable",
      "lineage_supports",
      "crafting",
      "uniques",
      "boss_fragments",
    ])
      assert.ok(
        scenario.messages.some((p) =>
          p.cards[0].title.includes(categoryStyles[group].name),
        ),
      );
    const text = JSON.stringify(scenario.messages);
    if (id.startsWith("item-"))
      assert.ok(text.includes(id.endsWith("up") ? "+50%" : "−50%"));
    if (id.startsWith("group-"))
      assert.ok(text.includes(id.endsWith("up") ? "moved up" : "moved down"));
    if (id === "combined")
      assert.equal((text.match(/2 Div → 3 Div/g) || []).length, 15);
  }
});

test("full daily report fills all rankings and Fragments case shows the complete selected list", () => {
  const daily = showcase("daily").cases[0];
  const cards = daily.messages.flatMap((p) => p.cards);
  const rankings = cards.filter((c) =>
    /Market movements|Most expensive/.test(c.title),
  );
  const rows = rankings.flatMap((c) =>
    c.description
      .split("\n")
      .filter((line) => /^[🟩🟥]|^\*\*\d+\.\*\*/u.test(line)),
  );
  assert.equal(rows.length, 90);
  assert.ok(JSON.stringify(daily).includes("High roll"));
  assert.ok(JSON.stringify(daily).includes("corrupted"));
  const { h } = demo();
  const fragmentNames = h.sources.Fragments.observations.map((o) => o.name);
  assert.equal(fragmentNames.length, 14);
  assert.equal(bossIds.Fragments.length, 14);
  const fragmentText = JSON.stringify(showcase("fragments"));
  for (const name of fragmentNames) assert.ok(fragmentText.includes(name));
});

test("edge cases render unavailable comparisons, empty rankings, coverage and continuations", () => {
  assert.ok(JSON.stringify(showcase("no-history")).includes("—"));
  assert.ok(JSON.stringify(showcase("empty")).includes("no eligible items"));
  assert.ok(JSON.stringify(showcase("reduced")).includes("Reduced coverage"));
  assert.ok(JSON.stringify(showcase("reduced")).includes("Idols"));
  assert.ok(JSON.stringify(showcase("stale")).includes("STALE / INCOMPLETE"));
  const long = showcase("long-names").cases[0];
  assert.ok(long.messages.length > showcase("daily").totalMessages);
  assert.ok(JSON.stringify(long).includes("continued"));
  assert.ok(JSON.stringify(long).includes("Unicode Ω and 𐐀"));
});

test("unknown case is rejected", () =>
  assert.throws(() => showcase("not-a-case"), /Available:/));

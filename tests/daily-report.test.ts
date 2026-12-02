import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildDailyReport } from "../dist/daily/report.js";
import { validateMessage } from "../dist/fluxer/message.js";
import { marketConfig } from "../dist/market-data/config.js";
import { dailyExample } from "./fixtures/daily-example.ts";

const now = Date.UTC(2026, 10, 30, 7);
const options = marketConfig().daily;

test("Daily defaults render exactly three themes and all 57 configured positions", () => {
  const messages = buildDailyReport(dailyExample(now), now, options);
  const golden = JSON.parse(readFileSync(new URL("./fixtures/daily-full.json", import.meta.url), "utf8"));
  assert.deepEqual(messages, golden);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.map(({ embeds }) => embeds.length), [2, 3, 2]);
  assert.deepEqual(messages.map(({ content }) => content.split("\n")[0]), ["**Currency Overview**", "**Crafting & Upgrades**", "**Equipment & Bossing**"]);
  for (const message of messages) validateMessage(message);
  const currency = messages[0].embeds[0];
  assert.equal(currency.fields.length, 6);
  assert.equal(currency.fields[0].name, "Divine Orb");
  assert.match(currency.fields[0].value, /^\*\*12 Ex\*\*/u);
  assert.ok(messages[0].embeds[1].description.includes("%"));
  assert.ok(messages[0].embeds[1].description.includes("Div"));
  const rowCount = currency.fields.length + countMovers(messages) +
    messages[2].embeds[1].description.split("\n").filter((line) => /^Turnover /.test(line)).length;
  assert.equal(rowCount, 57);
  assert.ok(messages.every(({ content }) => content.includes("Synthetic Test League") &&
    content.includes("poe.ninja") && content.includes("Warmup")));
  assert.ok(messages.flatMap(({ embeds }) => embeds).every(({ footer }) => footer === undefined));
  assert.match(messages[0].embeds[1].description, /🟢 Gainers[\s\S]*\+33\.3% \|\s+2\.4 Div \| Fracturing Orb[\s\S]*🔴 Losers/u);
  assert.match(messages[2].embeds[1].description, /24h 🟢 \+33\.3%\nTurnover 1000 Div/u);
});

function countMovers(messages: ReturnType<typeof buildDailyReport>) {
  return messages.flatMap(({ embeds }) => embeds).reduce((count, { description }) =>
    count + (description?.split("\n").filter(line => /^\s*[+-].+% \|/u.test(line)).length ?? 0), 0);
}

test("empty healthy categories, no league, and all-source failure stay distinct", () => {
  const empty = dailyExample(now, { rowsPerSide: 0 });
  const messages = buildDailyReport(empty, now, options);
  assert.ok(messages[0].embeds[1].description.includes("No significant market movements"));
  assert.ok(messages[1].embeds.every(({ description }) => description.includes("No significant market movements")));
  assert.match(buildDailyReport(null, now, options)[0].content, /no current league/i);
  assert.match(buildDailyReport(dailyExample(now, { allDown: true }), now, options)[0].content,
    /no fresh market sources.*unavailable/i);
  const staleOnly = dailyExample(now);
  staleOnly.sourceFreshness.forEach((source) => { source.status = "stale"; });
  assert.match(buildDailyReport(staleOnly, now, options)[0].content, /no fresh market sources.*stale.*Last observation/i);
});

test("partial failure, stale data, history gaps, rates, warmup and variants are explicit", () => {
  const data = dailyExample(now, { rowsPerSide: 0 });
  data.sourceFreshness[0].status = "stale";
  data.sourceFreshness[1].status = "unavailable";
  data.groupStatus.currency_movers.staleSources.push("Currency");
  data.groupStatus.currency_movers.unavailableSources.push("Currency");
  data.groupStatus.currency_movers.missingHistory = 3;
  data.groupStatus.core_currency.missingRates = 2;
  data.coreRates[1].rate = null;
  data.coreRates[1].status = "missing_rate";
  data.coreRates[0].change24h.absolute = -2;
  data.coreRates[0].change7d.absolute = 0;
  data.bossFragments[0].change24h = null;
  const report = buildDailyReport(data, now, options);
  const mover = report[0].embeds[1];
  assert.ok(mover.footer.text.includes("Stale source"));
  assert.ok(mover.footer.text.includes("Unavailable source"));
  assert.ok(mover.footer.text.includes("Insufficient 24h history"));
  assert.match(report[0].embeds[0].footer.text, /🟡 Missing exchange rates/u);
  assert.equal(report[0].embeds[0].fields[0].value, "**12 Ex**\n24h 🔴 -2 Ex\n7d 0 Ex");
  assert.equal(report[0].embeds[0].fields[1].value, "**N/A**\n24h N/A\n7d N/A");
  assert.match(report[2].embeds[1].description, /24h N\/A\nTurnover 1000 Div/);
  assert.ok(report[0].content.includes("Warmup"));
  const variant = dailyExample(now).movers.currency_movers.gainers[1].item.variant;
  assert.equal(variant, "Variant II");
  assert.ok(buildDailyReport(dailyExample(now), now, options)[0].embeds[1].description.includes("Variant II"));
});

test("long names are sanitized and large configured results split without dropping rows", () => {
  const long = dailyExample(now, { longNames: true });
  long.movers.currency_movers.gainers[0].item.name = "x".repeat(88) + "📈 trailing text";
  long.movers.currency_movers.gainers[1].item.name = `@everyone ${"x".repeat(200)}\u202e`;
  const report = buildDailyReport(long, now, options);
  assert.equal(report.length, 3);
  assert.ok(report[0].embeds[1].description.includes("@\u200b"));
  assert.ok(report[0].embeds[1].description.includes("Variant II"));
  assert.doesNotMatch(report[0].embeds[1].description, /\p{Surrogate}/u);
  assert.ok(report[0].embeds[1].description.length < 4096);
  for (const message of report) validateMessage(message);

  const large = buildDailyReport(dailyExample(now, { rowsPerSide: 100, longNames: true }), now, options);
  assert.ok(large.length > 3);
  for (const message of large) validateMessage(message);
  assert.equal(countMovers(large), 1000);
});

test("Exalted-quoted non-Divine core currencies display Divine equivalent at or above 1 Div", () => {
  const data = dailyExample(now, { rowsPerSide: 0 });
  const setCore = (id: string, rate: number, divine: number | null) => {
    const entry = data.coreRates.find((row) => row.id === id)!;
    entry.rate = rate;
    entry.current = { ...entry.current, exalted: entry.quote === "exalted" ? rate : null, divine };
  };
  setCore("divine", 500, 1);
  setCore("chaos", 400, null);
  setCore("perfect-chaos-orb", 499, 0.999);
  setCore("perfect-exalted-orb", 1240, 2.154);
  setCore("annul", 500, 1);
  setCore("mirror", 800, 800);

  const fields = buildDailyReport(data, now, options)[0].embeds[0].fields;
  assert.equal(fields[0].value, "**500 Ex**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
  assert.equal(fields[1].value, "**400 Ex**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
  assert.equal(fields[2].value, "**499 Ex**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
  assert.equal(fields[3].value, "**1240 Ex (2.15 Div)**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
  assert.equal(fields[4].value, "**500 Ex (1 Div)**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
  assert.equal(fields[5].value, "**800 Div**\n24h 🟢 +2 Div\n7d 🟢 +1 Div");

  setCore("annul", 500, 1 - Number.EPSILON);
  const epsilonFields = buildDailyReport(data, now, options)[0].embeds[0].fields;
  assert.equal(epsilonFields[4].value, "**500 Ex (1 Div)**\n24h 🟢 +2 Ex\n7d 🟢 +1 Ex");
});

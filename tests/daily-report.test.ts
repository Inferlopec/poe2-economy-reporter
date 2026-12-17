import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildDailyReport } from "../dist/daily/report.js";
import { validateMessage } from "../dist/fluxer/message.js";
import { stripAnsi } from "../dist/market-analytics/display.js";
import { marketConfig } from "../dist/market-data/config.js";
import { dailyExample } from "./fixtures/daily-example.ts";

const now = Date.UTC(2026, 10, 30, 7);
const options = marketConfig().daily;

test("Daily defaults render exactly three themes and all 58 configured positions", () => {
  const messages = buildDailyReport(dailyExample(now), now, options);
  const golden = JSON.parse(readFileSync(new URL("./fixtures/daily-full.json", import.meta.url), "utf8"));
  assert.deepEqual(messages, golden);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.map(({ embeds }) => embeds.length), [2, 3, 2]);
  assert.deepEqual(messages.map(({ content }) => content.split("\n")[0]),
    ["### Currency Overview", "### Crafting & Upgrades", "### Equipment & Bossing"]);
  for (const message of messages) validateMessage(message);

  const currencyPlain = stripAnsi(messages[0].embeds[0].description);
  const currencyRows = currencyPlain.split("\n").filter((line) =>
    /^(?:Divine Orb|Chaos Orb|Perfect Chaos|Perfect Exalt|Annulment|Mirror)\b/.test(line));
  assert.equal(currencyRows.length, 7);
  assert.match(currencyRows[0], /^Divine Orb\s+12 Ex\s+\+20%\(\+2\)\s+\+10%\(\+1\)/);
  assert.match(currencyRows[1], /^Divine Orb \(Chaos\)\s+20 Chaos\s+\+11\.1%\(\+2\)\s+\+25%\(\+4\)/);

  const moversPlain = stripAnsi(messages[0].embeds[1].description);
  assert.ok(moversPlain.includes("%"));
  assert.ok(moversPlain.includes("Div"));
  const bossPlain = stripAnsi(messages[2].embeds[1].description);
  const bossCount = bossPlain.split("\n").filter((line) => /^\d+\.\s+/.test(line)).length;
  assert.equal(currencyRows.length + countMovers(messages) + bossCount, 58);
  assert.ok(messages.every(({ content }) => content.includes("Synthetic Test League") &&
    content.includes("poe.ninja") && content.includes("Warmup")));
  assert.ok(messages.flatMap(({ embeds }) => embeds).every(({ footer }) => footer === undefined));
  assert.match(moversPlain, /▲ Gainers[\s\S]*\+33\.3%\s+2\.4 Div\s+Fracturing Orb[\s\S]*▼ Losers/u);
  assert.match(bossPlain, /1\.\s+5 Div\s+\+33\.3%\s+Vol 1,000 Div\s+Ancient Crisis Fragment/u);
});

function countMovers(messages: ReturnType<typeof buildDailyReport>) {
  return messages.flatMap(({ embeds }) => embeds).reduce((count, { description }) =>
    count + (description ? stripAnsi(description).split("\n").filter((line) =>
      /^\s*[+-]\d+(?:\.\d+)?%\s+/.test(line)).length : 0), 0);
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
  data.coreRates[1].displayRate = null;
  data.coreRates[1].displayStatus = "missing_rate";
  data.divineChaosRate.displayRate = null;
  data.divineChaosRate.displayStatus = "missing_rate";
  data.coreRates[0].displayChanges.change24h.absolute = -2;
  data.coreRates[0].displayChanges.change24h.percent = -14.3;
  data.coreRates[0].displayChanges.change7d.absolute = 0;
  data.coreRates[0].displayChanges.change7d.percent = 0;
  data.bossFragments[0].change24h = null;
  const report = buildDailyReport(data, now, options);
  const mover = report[0].embeds[1];
  assert.ok(mover.footer.text.includes("Stale source"));
  assert.ok(mover.footer.text.includes("Unavailable source"));
  assert.ok(mover.footer.text.includes("Insufficient 24h history"));
  assert.match(report[0].embeds[0].footer.text, /🟡 Missing exchange rates/u);
  const corePlain = stripAnsi(report[0].embeds[0].description);
  assert.match(corePlain, /Divine Orb\s+12 Ex\s+-14\.3%\(-2\)\s+0%\(0\)/);
  assert.match(corePlain, /Divine Orb \(Chaos\)\s+N\/A\s+N\/A\s+N\/A/);
  assert.match(corePlain, /Chaos Orb\s+N\/A\s+N\/A\s+N\/A/);
  assert.match(stripAnsi(report[2].embeds[1].description), /1\.\s+5 Div\s+N\/A\s+Vol 1,000 Div/);
  assert.ok(report[0].content.includes("Warmup"));
  const variant = dailyExample(now).movers.currency_movers.gainers[1].item.variant;
  assert.equal(variant, "Variant II");
  assert.ok(buildDailyReport(dailyExample(now), now, options)[0].embeds[1].description.includes("Variant II"));
});

test("long names are sanitized and large configured results split without dropping rows", () => {
  const long = dailyExample(now, { longNames: true });
  long.movers.currency_movers.gainers[0].item.name = "x".repeat(88) + "📈 trailing text";
  long.movers.currency_movers.gainers[1].item.name = `@everyone \u001b[31m${"x".repeat(200)}\u202e`;
  const report = buildDailyReport(long, now, options);
  assert.equal(report.length, 3);
  assert.ok(report[0].embeds[1].description.includes("@\u200b"));
  assert.ok(report[0].embeds[1].description.includes("Variant II"));
  assert.doesNotMatch(report[0].embeds[1].description, /\p{Surrogate}/u);
  assert.doesNotMatch(stripAnsi(report[0].embeds[1].description), /\[31m/);
  assert.ok(report[0].embeds[1].description.length < 4096);
  for (const message of report) validateMessage(message);

  const large = buildDailyReport(dailyExample(now, { rowsPerSide: 100, longNames: true }), now, options);
  assert.ok(large.length > 3);
  for (const message of large) validateMessage(message);
  assert.equal(countMovers(large), 1000);
});

test("Exalted-quoted non-Divine core currencies switch to Divine at or above 1 Div with authentic Div deltas", () => {
  const data = dailyExample(now, { rowsPerSide: 0 });
  const setCore = (id: string, rate: number, divine: number | null, divDelta?: { abs24: number; pct24: number; abs7: number; pct7: number }) => {
    const entry = data.coreRates.find((row) => row.id === id)!;
    entry.rate = rate;
    entry.current = { ...entry.current, exalted: entry.quote === "exalted" ? rate : null, divine };
    entry.displayQuote = id !== "divine" && id !== "mirror" && divine !== null &&
      (divine >= 1 || 1 - divine <= Number.EPSILON)
      ? "divine" : entry.quote;
    entry.displayRate = entry.current[entry.displayQuote] ?? null;
    entry.displayStatus = entry.displayRate === null ? "missing_rate" : "fresh";
    if (divDelta && divine !== null) {
      const curPt = { ...entry.change24h.current, quote: "divine" as const, price: divine };
      const ref24 = { ...entry.change24h.reference, quote: "divine" as const, price: divine - divDelta.abs24 };
      const ref7 = { ...entry.change7d.reference, quote: "divine" as const, price: divine - divDelta.abs7 };
      entry.displayChanges = {
        change6h: null,
        change24h: { current: curPt, reference: ref24, absolute: divDelta.abs24, percent: divDelta.pct24 },
        change7d: { current: curPt, reference: ref7, absolute: divDelta.abs7, percent: divDelta.pct7 },
      };
    }
  };
  setCore("divine", 500, 1);
  setCore("chaos", 400, null);
  setCore("perfect-chaos-orb", 499, 0.999);
  setCore("perfect-exalted-orb", 1240, 2.154, { abs24: 0.25, pct24: 13.1, abs7: -0.1, pct7: -4.4 });
  setCore("annul", 500, 1, { abs24: 0.1, pct24: 11.1, abs7: 0.2, pct7: 25 });
  setCore("mirror", 800, 800);

  const plain = stripAnsi(buildDailyReport(data, now, options)[0].embeds[0].description);
  assert.match(plain, /Divine Orb\s+500 Ex\s+\+20%\(\+2\)\s+\+10%\(\+1\)/);
  assert.match(plain, /Chaos Orb\s+400 Ex\s+\+20%\(\+2\)\s+\+10%\(\+1\)/);
  assert.match(plain, /Perfect Chaos\s+499 Ex\s+\+20%\(\+2\)\s+\+10%\(\+1\)/);
  assert.match(plain, /Perfect Exalt\s+2\.15 Div\s+\+13\.1%\(\+0\.25\)\s+-4\.4%\(-0\.1\)/);
  assert.match(plain, /Annulment\s+1 Div\s+\+11\.1%\(\+0\.1\)\s+\+25%\(\+0\.2\)/);
  assert.match(plain, /Mirror\s+800 Div\s+\+20%\(\+2\)\s+\+10%\(\+1\)/);

  setCore("annul", 500, 1 - Number.EPSILON, { abs24: 0.1, pct24: 11.1, abs7: 0.2, pct7: 25 });
  const epsilonPlain = stripAnsi(buildDailyReport(data, now, options)[0].embeds[0].description);
  assert.match(epsilonPlain, /Annulment\s+1 Div\s+\+11\.1%\(\+0\.1\)\s+\+25%\(\+0\.2\)/);
});

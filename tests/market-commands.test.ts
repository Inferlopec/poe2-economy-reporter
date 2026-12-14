import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDailyReport } from "../dist/daily/report.js";
import { MarketCommands, parseMarketCommand } from "../dist/market-commands/commands.js";
import { validateMessage } from "../dist/fluxer/message.js";
import { stripAnsi } from "../dist/market-analytics/display.js";
import { marketConfig } from "../dist/market-data/config.js";
import { MarketStore } from "../dist/market-data/store.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { HOUR } from "../dist/shared.js";
import { poll, sample, seedMarketCommandExample } from "./fixtures/market-command-example.mjs";

const now = Date.UTC(2026, 10, 30, 12);
const request = { user: "123", channel: "456", now };

function setup(t, config = marketConfig()) {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const league = seedMarketCommandExample(store, now);
  const commands = new MarketCommands(new MarketAnalytics(store, config), { ...config.daily, analytics: config.analytics });
  return { store, league, commands, run(content: string, context = request) {
    const { command, args } = parseMarketCommand(content)!;
    const messages = commands.run(command, args, context);
    messages.forEach(validateMessage);
    return messages;
  } };
}

test("Market parses the prefix, publishes help and validates arguments", t => {
  const { run } = setup(t);
  assert.equal(parseMarketCommand("something !poe help"), null);
  assert.equal(parseMarketCommand("!poetry help"), null);
  assert.deepEqual(parseMarketCommand(" !Poe ToP   Soul   Cores "), { command: "top", args: "Soul Cores" });
  const [help] = run("!poe help")[0].embeds;
  assert.match(help.description, /!poe history/);
  const aliases = help.fields.find(field => field.name === "Category aliases").value;
  assert.deepEqual(aliases.split(" · "), [
    "currency", "socket / socketables", "rune / runes", "soul core / soul cores / soulcore / soulcores",
    "idol / idols", "craft / crafting", "forgemarks / bloodmarks", "lineage", "unique / uniques",
    "boss / fragments (top only)",
  ]);
  assert.equal(help.fields.find(field => field.name === "Item aliases").value, "div · ex");
  assert.match(run("!poe history Affordable Rune 14d")[0].content, /Usage/);
  assert.match(run("!poe movers cards")[0].content, /Categories/);
  assert.match(run("!poe movers boss")[0].content, /!poe top boss/);
  assert.match(run("!poe what")[0].content, /Unknown Market command/);
});

test("Forgemarks and Bloodmarks aliases filter top and movers to the combined source", t => {
  const { store, league, run } = setup(t);
  for (const [at, price] of [[now - 24 * HOUR, 1], [now, 2]]) {
    sample(store, league, "Forgemarks", "exchange", at, [
      { id: "crimson-iron", name: "Crimson Iron", price, activity: 300 },
      { id: "bloodvial-of-komaki", name: "Bloodvial of Komaki", price, activity: 300 },
    ]);
    sample(store, league, "Essences", "exchange", at, [
      { id: "essence-of-haste", name: "Essence of Haste", price, activity: 300 },
    ]);
  }
  for (const command of ["top", "movers"]) {
    const [forgemarks] = run(`!poe ${command} forgemarks`);
    assert.deepEqual(run(`!poe ${command} bloodmarks`), run(`!poe ${command} forgemarks`));
    const output = forgemarks.embeds[0].description;
    assert.match(output, /Crimson Iron/);
    assert.match(output, /Bloodvial of Komaki/);
    assert.doesNotMatch(output, /Essence of Haste/);
    assert.match(run(`!poe ${command} craft`)[0].embeds[0].description, /Essence of Haste/);
  }
});

test("cheap items, listing counts, unavailable quotes and missing history stay queryable", t => {
  const { store, league, run } = setup(t);
  const [cheap] = run("!poe price Affordable Rune");
  const [card] = cheap.embeds;
  const cheapPlain = stripAnsi(card.description);
  assert.equal(card.title, "Affordable Rune");
  // < 1 Div auto-switches to Ex display with matching Ex chart
  assert.match(cheapPlain, /### 8 Ex/);
  assert.match(cheapPlain, /> \[!WARNING\]\n> Low trading volume/);
  assert.match(cheapPlain, /Volume\s+3 Div/);
  assert.equal(cheap.files[0].filename, "market-history.png");
  assert.equal(card.image.url, "attachment://market-history.png");
  assert.match(cheap.files[0].description, /Exalted Orb price chart/);
  assert.match(cheap.files[0].description, /Market data: poe\.ninja/);
  assert.match(cheapPlain, /7d history: .*20 obs/);

  const [unpriced] = run("!poe price Unpriced Rune");
  assert.equal(unpriced.files, undefined);
  assert.match(stripAnsi(unpriced.embeds[0].description), /### N\/A/);
  assert.match(unpriced.embeds[0].description, /Insufficient market data/);

  const [listing] = run("!poe price Example Bow (Two Sockets, Uncorrupted)");
  const listingPlain = stripAnsi(listing.embeds[0].description);
  assert.match(listingPlain, /Low listing count behind this estimate/);
  assert.match(listingPlain, /\[Market data: poe\.ninja\]\(https:\/\/poe\.ninja\/poe2\/economy\)/);
  assert.equal(listing.embeds[0].url, undefined);
  assert.equal(listing.embeds[0].thumbnail, undefined);
  assert.match(listingPlain, /Listings\s+4/);

  const later = now + HOUR;
  sample(store, league, "Runes", "exchange", later, [
    { id: "affordable-rune", name: "Affordable Rune", price: 10, activity: 3 },
  ], "exalted", { exalted: 1 });
  const [missingRate] = run("!poe price Affordable Rune", { ...request, now: later });
  const missingPlain = stripAnsi(missingRate.embeds[0].description);
  assert.match(missingPlain, /### 10 Ex/);
  assert.doesNotMatch(missingPlain, /Missing exchange rate/);
  assert.match(missingPlain, /24h\s+\+140%\s+\(\+5\.83 Ex\)/);
  const [lastKnown] = run("!poe price Affordable Rune", { ...request, now: later + 3 * HOUR });
  const lastKnownPlain = stripAnsi(lastKnown.embeds[0].description);
  assert.match(lastKnownPlain, /### 10 Ex \(last known\)/);
  assert.match(lastKnownPlain, /Stale data/);
});

test("outage, omission and age remain distinct and retain historical price", t => {
  const { store, league, run } = setup(t);
  const read = (at: number) => run("!poe price Rising Rune", { ...request, now: at })[0].embeds[0];
  const stale = read(now + 3 * HOUR);
  const stalePlain = stripAnsi(stale.description);
  assert.match(stalePlain, /Stale data/);
  assert.match(stalePlain, /### 2 Div \(last known\)/);
  assert.match(stalePlain, /24h\s+N\/A/);
  store.recordOverview(league, poll("Runes", "exchange", now + HOUR, "unavailable"));
  assert.match(read(now + HOUR).description, /Source unavailable/);
  sample(store, league, "Runes", "exchange", now + 2 * HOUR, [
    { id: "new-rune", name: "New Rune", price: 1 },
  ]);
  assert.match(read(now + 2 * HOUR).description, /Item unavailable in the latest catalog/);
});

test("an unpriced current snapshot preserves the last known denomination", t => {
  const { store, league, run } = setup(t);
  const current = now + HOUR;
  sample(store, league, "Runes", "exchange", current, [
    { id: "affordable-rune", name: "Affordable Rune", price: null, activity: 200 },
  ], "divine", { divine: 1, exalted: 800 });
  const [message] = run("!poe price Affordable Rune", { ...request, now: current });
  const plain = stripAnsi(message.embeds[0].description);
  assert.match(plain, /### 8 Ex \(last known\)/);
  assert.match(plain, /24h\s+N\/A/);
});

test("selection preserves the requested period and cannot cross user, channel or league", t => {
  const { store, league, run } = setup(t);
  const [candidates] = run("!poe history Example Bow 30d");
  assert.match(candidates.embeds[0].description, /Two Sockets.*Uncorrupted.*Three Sockets/s);
  for (const context of [{ ...request, user: "321" }, { ...request, channel: "654" }]) {
    assert.match(run("!poe select 1", context)[0].content, /No matching pending/);
  }
  const [selected] = run("!poe select 1");
  assert.match(selected.embeds[0].description, /-# 30d history:/);
  assert.match(run("!poe select 1")[0].content, /No matching pending/);
  run("!poe price Example Bow");
  assert.match(run("!poe select 1", { ...request, now: now + 5 * 60_000 })[0].content, /No matching pending/);
  run("!poe price Example Bow");
  const rollover = now + HOUR;
  store.recordDiscovery(league, { id: "New League", name: "New League" }, null,
    poll("leagues", "discovery", rollover));
  assert.match(run("!poe select 1", { ...request, now: rollover })[0].content, /No matching pending/);
});

test("rates use the six native rows while top and movers apply their respective rules", t => {
  const { run } = setup(t);
  const ratesPlain = stripAnsi(run("!poe rates")[0].embeds[0].description);
  const rateRows = ratesPlain.split("\n").filter(line =>
    /^(?:Divine Orb|Chaos Orb|Perfect Chaos|Perfect Exalt|Annulment|Mirror)\s+/.test(line));
  assert.equal(rateRows.length, 6);
  assert.match(rateRows[0], /Divine Orb\s+400 Ex/);
  assert.match(rateRows[1], /Chaos Orb\s+N\/A/);
  assert.match(rateRows[5], /Mirror\s+800 Div/);

  const top = run("!poe top rune")[0].embeds[0];
  const topPlain = stripAnsi(top.description);
  assert.match(top.title, /by price/);
  assert.match(topPlain, /8 Ex\s+Affordable Rune/);
  assert.match(stripAnsi(run("!poe top currency")[0].embeds[0].description), /800 Div\s+Mirror of Kalandra/);

  const [gainers, losers] = run("!poe movers runes").map(message => stripAnsi(message.embeds[0].description));
  assert.match(gainers, /\+100%\s+2 Div\s+Rising Rune/);
  assert.doesNotMatch(gainers, /Affordable Rune/);
  assert.match(losers, /-50%\s+1 Div\s+Falling Rune/);
});

test("movers paginate large configured results without filling or dropping rows", t => {
  const { store, league, run } = setup(t, marketConfig({daily: {movers: {socketables: {limit: 22}}}}));
  const items = Array.from({length: 23}, (_, i) => ({
    id: `rune-${i}`, name: `Rune ${i}`, price: 1, activity: 200,
  }));
  const recent = now + 30 * HOUR;
  sample(store, league, "Runes", "exchange", recent - 24 * HOUR, items);
  sample(store, league, "Runes", "exchange", recent, items.map(item => ({...item, price: 2})));
  const [first, second, empty] = run("!poe movers runes", {...request, now: recent}).map(message => message.embeds[0]);
  assert.match(first.title, /Gainers \(1\/2\)/);
  assert.match(second.title, /Gainers \(2\/2\)/);
  assert.equal(stripAnsi(first.description).split("\n").filter(line => /^\d+\./.test(line)).length, 16);
  assert.equal(stripAnsi(second.description).split("\n").filter(line => /^\d+\./.test(line)).length, 6);
  assert.match(empty.description, /No eligible moves/);
});

test("rates, item card and disambiguation auto-switch Ex <-> Div at 1 Div", t => {
  const { store, league, run } = setup(t);
  const later = now + HOUR;
  sample(store, league, "Runes", "exchange", later, [
    { id: "affordable-rune", name: "Affordable Rune", price: 0.02, activity: 3 },
  ], "divine", { divine: 1, exalted: 800 });
  sample(store, league, "Currency", "exchange", later, [
    { id: "divine", name: "Divine Orb", price: 1, activity: 8000 },
    { id: "exalted", name: "Exalted Orb", price: 0.005, activity: 8000 },
    { id: "chaos", name: "Chaos Orb", price: 0.05, activity: 5000 },
    { id: "perfect-chaos-orb", name: "Perfect Chaos Orb", price: 0.5, activity: 1200 },
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 2.5, activity: 900 },
    { id: "annul", name: "Orb of Annulment", price: 1, activity: 1500 },
    { id: "mirror", name: "Mirror of Kalandra", price: 800, activity: 10 },
  ]);

  const ratesPlain = stripAnsi(run("!poe rates", { ...request, now: later })[0].embeds[0].description);
  assert.match(ratesPlain, /Divine Orb\s+400 Ex/);
  assert.match(ratesPlain, /Chaos Orb\s+20 Ex/);
  assert.match(ratesPlain, /Perfect Chaos\s+200 Ex/);
  assert.match(ratesPlain, /Perfect Exalt\s+2\.5 Div/);
  assert.match(ratesPlain, /Annulment\s+1 Div/);
  assert.match(ratesPlain, /Mirror\s+800 Div/);
  const rateChanged = stripAnsi(run("!poe price Affordable Rune", { ...request, now: later })[0].embeds[0].description);
  assert.match(rateChanged, /### 16 Ex/);
  assert.match(rateChanged, /24h\s+\+284%/);

  const [card] = run("!poe price Perfect Exalted Orb", { ...request, now: later });
  const cardPlain = stripAnsi(card.embeds[0].description);
  assert.match(cardPlain, /### 2\.5 Div/);
  assert.match(cardPlain, /7d Range\s+2\.5 – 2\.5 Div/);
  const [exalted] = run("!poe history ex", { ...request, now: later });
  assert.match(stripAnsi(exalted.embeds[0].description), /7d Range\s+0\.003 – 0\.005 Div/);
  assert.match(exalted.files[0].description, /Divine Orb price chart/);

  const [matches] = run("!poe price Perfect", { ...request, now: later });
  assert.match(matches.embeds[0].description, /Perfect Chaos Orb\*\* · Currency · 200 Ex\n/);
  assert.match(matches.embeds[0].description, /Perfect Exalted Orb\*\* · Currency · 2\.5 Div/);

  const noDivRate = later + HOUR;
  sample(store, league, "Currency", "exchange", noDivRate, [
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 1000, activity: 900 },
  ], "exalted", { exalted: 1 });
  const missingDivPlain = stripAnsi(run("!poe rates", { ...request, now: noDivRate })[0].embeds[0].description);
  assert.match(missingDivPlain, /Perfect Exalt\s+1,000 Ex/);

  const divOnly = noDivRate + HOUR;
  sample(store, league, "Currency", "exchange", divOnly, [
    { id: "divine", name: "Divine Orb", price: 1 },
    { id: "chaos", name: "Chaos Orb", price: 0.02 },
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 1.2 },
    { id: "mirror", name: "Mirror of Kalandra", price: 800 },
  ], "divine", { divine: 1 });
  const divOnlyPlain = stripAnsi(run("!poe rates", { ...request, now: divOnly })[0].embeds[0].description);
  assert.match(divOnlyPlain, /Perfect Exalt\s+1\.2 Div/);
  assert.doesNotMatch(divOnlyPlain, /Perfect Exalt: Missing exchange rate/);
});

test("Daily counts missing 24h history in the selected currency and shows a Div-only price", t => {
  const config = marketConfig();
  const { store, league } = setup(t, config);
  const referenceAt = now + HOUR;
  const at = referenceAt + 24 * HOUR;
  const orb = { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 200 };
  sample(store, league, "Currency", "exchange", referenceAt, [orb], "exalted", {});
  sample(store, league, "Currency", "exchange", at, [{...orb, price: 1.2}]);
  const analytics = new MarketAnalytics(store, config);
  const daily = analytics.daily(at)!;
  const rate = daily.coreRates.find(({id}) => id === orb.id)!;
  assert.equal(rate.change24h?.absolute, 280);
  assert.equal(rate.displayChanges.change24h, null);
  assert.equal(daily.groupStatus.core_currency.missingHistory, 1);
  const table = buildDailyReport(daily, at, config.daily)[0].embeds[0];
  assert.match(table.footer.text, /Insufficient 24h history: 1/);
  assert.match(stripAnsi(table.description), /Perfect Exalt\s+1\.2 Div\s+N\/A/);

  sample(store, league, "Currency", "exchange", at + HOUR, [{...orb, price: 1.3}], "divine", {});
  const divOnly = buildDailyReport(analytics.daily(at + HOUR), at + HOUR, config.daily)[0].embeds[0];
  assert.match(stripAnsi(divOnly.description), /Perfect Exalt\s+1\.3 Div/);
  assert.doesNotMatch(divOnly.footer.text, /Missing exchange rates/);
});

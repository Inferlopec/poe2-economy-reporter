import assert from "node:assert/strict";
import { test } from "node:test";
import { MarketCommands, parseMarketCommand } from "../dist/market-commands/commands.js";
import { validateMessage } from "../dist/fluxer/message.js";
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
  assert.match(run("!poe help")[0].embeds[0].description, /!poe history/);
  assert.match(run("!poe history Affordable Rune 14d")[0].content, /Usage/);
  assert.match(run("!poe movers cards")[0].content, /Categories/);
  assert.match(run("!poe movers boss")[0].content, /!poe top boss/);
  assert.match(run("!poe what")[0].content, /Unknown Market command/);
});

test("cheap items, listing counts, unavailable quotes and missing history stay queryable", t => {
  const { store, league, run } = setup(t);
  const [cheap] = run("!poe price Affordable Rune");
  const [card] = cheap.embeds;
  assert.equal(card.title, "Affordable Rune");
  assert.equal(card.fields[0].value, "0.02 Div / 8 Ex");
  assert.match(card.description, /Low trading volume/);
  assert.deepEqual(card.fields[1], { name: "Trade Volume", value: "3 Div", inline: true });
  assert.equal(cheap.files[0].filename, "market-history.png");
  assert.equal(card.image.url, "attachment://market-history.png");
  assert.match(cheap.files[0].description, /Market data: poe\.ninja/);
  assert.match(card.fields[6].value, /20 observations/);
  const [unpriced] = run("!poe price Unpriced Rune");
  assert.equal(unpriced.files, undefined);
  assert.equal(unpriced.embeds[0].fields[0].value, "N/A");
  assert.match(unpriced.embeds[0].description, /Insufficient market data/);

  const [listing] = run("!poe price Example Bow (Two Sockets, Uncorrupted)");
  assert.match(listing.embeds[0].description, /Low listing count behind this estimate/);
  assert.match(listing.embeds[0].description, /\[Market data: poe\.ninja\]\(https:\/\/poe\.ninja\/poe2\/economy\)/);
  assert.equal(listing.embeds[0].url, undefined);
  assert.equal(listing.embeds[0].thumbnail, undefined);
  assert.deepEqual(listing.embeds[0].fields[1], { name: "Listings", value: "4", inline: true });

  const later = now + HOUR;
  sample(store, league, "Runes", "exchange", later, [
    { id: "affordable-rune", name: "Affordable Rune", price: 10, activity: 3 },
  ], "exalted", { exalted: 1 });
  const [missingRate] = run("!poe price Affordable Rune", { ...request, now: later });
  assert.equal(missingRate.embeds[0].fields[0].value, "N/A / 10 Ex");
  assert.match(missingRate.embeds[0].description, /Missing exchange rate/);
  assert.equal(missingRate.embeds[0].fields[4].value, "N/A");
  const [lastKnown] = run("!poe price Affordable Rune", { ...request, now: later + 3 * HOUR });
  assert.equal(lastKnown.embeds[0].fields[0].name, "Last known price");
  assert.equal(lastKnown.embeds[0].fields[0].value, "N/A / 10 Ex");
});

test("outage, omission and age remain distinct and retain historical price", t => {
  const { store, league, run } = setup(t);
  const read = (at: number) => run("!poe price Rising Rune", { ...request, now: at })[0].embeds[0];
  const stale = read(now + 3 * HOUR);
  assert.match(stale.description, /Stale data/);
  assert.equal(stale.fields[0].name, "Last known price");
  assert.equal(stale.fields[0].value, "2 Div / 800 Ex");
  assert.equal(stale.fields[4].value, "N/A");
  store.recordOverview(league, poll("Runes", "exchange", now + HOUR, "unavailable"));
  assert.match(read(now + HOUR).description, /Source unavailable/);
  sample(store, league, "Runes", "exchange", now + 2 * HOUR, [
    { id: "new-rune", name: "New Rune", price: 1 },
  ]);
  assert.match(read(now + 2 * HOUR).description, /Item unavailable in the latest catalog/);
});

test("selection preserves the requested period and cannot cross user, channel or league", t => {
  const { store, league, run } = setup(t);
  const [candidates] = run("!poe history Example Bow 30d");
  assert.match(candidates.embeds[0].description, /Two Sockets.*Uncorrupted.*Three Sockets/s);
  for (const context of [{ ...request, user: "321" }, { ...request, channel: "654" }]) {
    assert.match(run("!poe select 1", context)[0].content, /No matching pending/);
  }
  const [selected] = run("!poe select 1");
  assert.equal(selected.embeds[0].fields[6].name, "History (30d)");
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
  const rates = run("!poe rates")[0].embeds[0].fields;
  assert.equal(rates.length, 6);
  assert.match(rates[0].value, /400 Ex/);
  assert.match(rates[1].value, /N\/A/);
  assert.match(rates[5].value, /800 Div/);
  const top = run("!poe top rune")[0].embeds[0];
  assert.match(top.title, /by price/);
  assert.match(top.description, /Affordable Rune.*0.02 Div/);
  assert.match(run("!poe top currency")[0].embeds[0].description, /Mirror of Kalandra.*800 Div/);
  const [gainers, losers] = run("!poe movers runes").map(message => message.embeds[0].description);
  assert.match(gainers, /Rising Rune.*\+100%/);
  assert.doesNotMatch(gainers, /Affordable Rune/);
  assert.match(losers, /Falling Rune.*-50%/);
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
  assert.equal(first.description.split("\n").filter(line => /^\d+\./.test(line)).length, 16);
  assert.equal(second.description.split("\n").filter(line => /^\d+\./.test(line)).length, 6);
  assert.match(empty.description, /No eligible moves/);
});

test("rates, item card and disambiguation show Div equivalent for Exalted core currencies >= 1 Div", t => {
  const { store, league, run } = setup(t);
  const later = now + HOUR;
  sample(store, league, "Currency", "exchange", later, [
    { id: "divine", name: "Divine Orb", price: 1, activity: 8000 },
    { id: "chaos", name: "Chaos Orb", price: 0.05, activity: 5000 },
    { id: "perfect-chaos-orb", name: "Perfect Chaos Orb", price: 0.5, activity: 1200 },
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 2.5, activity: 900 },
    { id: "annul", name: "Orb of Annulment", price: 1, activity: 1500 },
    { id: "mirror", name: "Mirror of Kalandra", price: 800, activity: 10 },
  ]);

  const rates = run("!poe rates", { ...request, now: later })[0].embeds[0].fields;
  assert.match(rates[0].value, /^\*\*400 Ex\*\*/);
  assert.match(rates[1].value, /^\*\*20 Ex\*\*/);
  assert.match(rates[2].value, /^\*\*200 Ex\*\*/);
  assert.match(rates[3].value, /^\*\*1000 Ex \(2\.5 Div\)\*\*/);
  assert.match(rates[4].value, /^\*\*400 Ex \(1 Div\)\*\*/);
  assert.match(rates[5].value, /^\*\*800 Div\*\*/);

  const [card] = run("!poe price Perfect Exalted Orb", { ...request, now: later });
  assert.equal(card.embeds[0].fields[0].value, "1000 Ex (2.5 Div)");
  assert.equal(card.embeds[0].fields[2].value, "1000 Ex / 1000 Ex");

  const [matches] = run("!poe price Perfect", { ...request, now: later });
  assert.match(matches.embeds[0].description, /Perfect Chaos Orb · Currency · 200 Ex\n/);
  assert.match(matches.embeds[0].description, /Perfect Exalted Orb · Currency · 1000 Ex \(2\.5 Div\)/);

  const noDivRate = later + HOUR;
  sample(store, league, "Currency", "exchange", noDivRate, [
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 1000, activity: 900 },
  ], "exalted", { exalted: 1 });
  const missingDiv = run("!poe rates", { ...request, now: noDivRate })[0].embeds[0].fields;
  assert.match(missingDiv[3].value, /^\*\*1000 Ex\*\*/);
});

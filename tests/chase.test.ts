import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ChaseService } from "../dist/chase/service.js";
import { chaseIndexSlot } from "../dist/chase/store.js";
import { chaseChannel } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { validateMessage } from "../dist/fluxer/message.js";
import { FluxerRest } from "../dist/fluxer/rest.js";
import { stripAnsi } from "../dist/market-analytics/display.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands, parseMarketCommand } from "../dist/market-commands/commands.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { MarketStore } from "../dist/market-data/store.js";
import { HOUR } from "../dist/shared.js";
import { poll, sample, seedMarketCommandExample } from "./fixtures/market-command-example.mjs";
import { restoreLegacyChaseEntries } from "./fixtures/market-schema.mjs";

const start = Date.UTC(2026, 11, 1, 10);
const target = { instance: "https://fluxer.example/api", webURL: "https://fluxer.example",
  guild: "100", channel: "101" };
const bot = "102";
const root = `/channels/${target.channel}/messages`;
const signal = new AbortController().signal;
const affordable = { id: "affordable-rune", name: "Affordable Rune", price: 0.02, activity: 3 };
const noPrice = { id: "priceless-rune", name: "Unpriced Rune", price: null };
const bow1 = "Example Bow (Two Sockets, Uncorrupted)";
const bow2 = "Example Bow (Three Sockets, Corrupted)";

function fakeChannel(now: () => number) {
  let id = 1000;
  let backoff = 0;
  const state = {
    messages: new Map<string, any>(),
    calls: [] as { method: string; path: string; body: any; upload: File | null }[],
    before: undefined as ((method: string, path: string, body: any) => Promise<Response | undefined>) | undefined,
    after: undefined as ((method: string, path: string, body: any) => void) | undefined,
    history: true,
  };
  const rest = new FluxerRest(target.instance, "test-credential", {now: () => now() + backoff,
    wait: async ms => { backoff += ms; },
    fetch: async (url, init) => {
      const method = init!.method!;
      const request = new URL(String(url));
      const path = request.pathname.slice("/api/v1".length);
      const form = init!.body instanceof FormData ? init!.body : null;
      const body = init!.body ? JSON.parse(form ? String(form.get("payload_json")) : String(init!.body)) : null;
      const upload = (form?.get("files[0]") ?? null) as File | null;
      state.calls.push({method, path, body, upload});
      const intercept = await state.before?.(method, path, body);
      if (intercept) return intercept;
      const json = (body: unknown, status = 200) => Response.json(body, {status});
      if (method === "GET" && path === root) return json([...state.messages.values()].reverse());
      if (method === "GET" && path === `/guilds/${target.guild}`)
        return json({id: target.guild, owner_id: "999", permissions: state.history ? "66560" : "1024"});
      if (method === "GET" && path === `/guilds/${target.guild}/members/${bot}`)
        return json({user: {id: bot}, roles: []});
      if (method === "GET" && path === `/channels/${target.channel}`)
        return json({id: target.channel, guild_id: target.guild, type: 0, permission_overwrites: []});
      if (method === "PUT" && path.startsWith(`/channels/${target.channel}/pins/`)) {
        state.messages.get(path.split("/").at(-1)!).pinned = true;
        return new Response(null, {status: 204});
      }
      if (method === "POST" || method === "PATCH") {
        const key = method === "POST" ? String(++id) : path.split("/").at(-1)!;
        const prior = state.messages.get(key);
        const message = {
          id: key, channel_id: target.channel, author: {id: bot, bot: true}, timestamp: new Date(now()).toISOString(),
          content: body.content ?? "", pinned: prior?.pinned ?? false, mentions: [], mention_roles: [],
          mention_everyone: false, attachments: [
            ...(body.attachments === undefined ? prior?.attachments ?? [] : (prior?.attachments ?? [])
              .filter(file => body.attachments.some(entry => entry.id === file.id))),
            ...(upload && !body.embeds.some(embed => embed.image?.url === `attachment://${upload.name}`)
              ? [{id: String(++id), filename: upload.name, content_type: "image/png"}] : []),
          ], embeds: body.embeds.map((embed: any) => {
            if (!upload || !embed.image) return embed;
            assert.equal(embed.image.url, `attachment://${upload.name}`);
            return {...embed, image: {
              ...embed.image, content_type: "image/png",
              url: `${target.webURL}/media/attachments/${target.channel}/${++id}/${upload.name}`,
            }};
          }),
        };
        state.messages.set(key, message);
        state.after?.(method, path, body);
        return json(message);
      }
      if (method === "DELETE" && path.includes("/attachments/")) {
        const [messageId, , attachmentId] = path.split("/").slice(-3);
        const message = state.messages.get(messageId!);
        if (!message?.attachments.some(file => file.id === attachmentId))
          return json({code: "UNKNOWN_MESSAGE"}, 404);
        message.attachments = message.attachments.filter(file => file.id !== attachmentId);
        state.after?.(method, path, body);
        return new Response(null, {status: 204});
      }
      if (path.startsWith(root + "/")) {
        const key = path.split("/").at(-1)!;
        const message = state.messages.get(key);
        if (!message) return json({code: "UNKNOWN_MESSAGE"}, 404);
        if (method === "GET") return json(message);
        if (method === "DELETE") {
          state.messages.delete(key);
          return new Response(null, {status: 204});
        }
      }
      throw Error(`Unexpected ${method} ${path}`);
    }});
  return { ...state, rest, state };
}

function setup(t, persist = false, seed = true) {
  let clock = start;
  const now = () => clock;
  const config = marketConfig();
  const dir = persist ? mkdtempSync(join(tmpdir(), "reporter-chase-")) : null;
  const path = dir ? join(dir, "market.sqlite") : ":memory:";
  let store = new MarketStore(path);
  const league = seed ? seedMarketCommandExample(store, start) : null;
  const server = fakeChannel(now);
  const log: Record<string, unknown>[] = [];
  const attach = () => {
    const analytics = new MarketAnalytics(store, config);
    const options = {...config.daily, analytics: config.analytics};
    const chase = new ChaseService(store, analytics, {...options, ...config.chase}, target,
      async () => new OwnedMessages(store.delivery, server.rest, bot, target.guild, target.channel, null, now),
      entry => log.push(entry), now);
    const commands = new MarketCommands(analytics, options, chase);
    return { analytics, chase, commands };
  };
  let runtime = attach();
  t.after(() => {
    store.close();
    if (dir) rmSync(dir, {recursive: true, force: true});
  });
  return {
    league, server, log, now,
    get chase() { return runtime.chase; },
    get store() { return store; },
    get analytics() { return runtime.analytics; },
    at(time: number) { clock = time; runtime.chase.collected(marketHour(clock)); },
    restart(beforeOpen?: (db: DatabaseSync) => void) {
      assert.ok(dir);
      store.close();
      if (beforeOpen) {
        const db = new DatabaseSync(path);
        try { beforeOpen(db); } finally { db.close(); }
      }
      store = new MarketStore(path);
      runtime = attach();
    },
    run(content: string, user = "211", channel = "220") {
      const {command, args} = parseMarketCommand(content)!;
      const [message] = runtime.commands.run(command, args, {user, channel, now: clock});
      validateMessage(message);
      return message;
    },
    refresh() { return runtime.chase.refresh(signal); },
    index() { return [...server.messages.values()].find(message => message.embeds[0].title.startsWith("Chase Items")); },
    card(name: string) { return [...server.messages.values()].find(message => message.embeds[0].title === name); },
  };
}

const plain = (message: any) => stripAnsi(message.embeds[0].description);
const historyLine = (message: any) => plain(message).split("\n").find((line: string) => line.startsWith("-# 7d history:")) ?? "";

test("Chase validates configuration and publishes exactly one pinned empty index on startup and restart", async t => {
  assert.equal(marketConfig().chase.maxItems, 10);
  assert.equal(marketConfig({chase: {max_items: 12}}).chase.maxItems, 12);
  for (const max_items of [0, 13, 1.1, "10", null])
    assert.throws(() => marketConfig({chase: {max_items}}), /chase.max_items/);
  assert.equal(chaseChannel({}), null);
  assert.throws(() => chaseChannel({FLUXER_CHASE_CHANNEL_ID: "not-an-id"}), /FLUXER_CHASE_CHANNEL_ID/);
  const ctx = setup(t, true, false);
  assert.equal(await ctx.refresh(), false);
  const index = ctx.index();
  assert.equal(index.pinned, true);
  assert.match(index.embeds[0].description, /!poe chase add.*!poe chase remove.*!poe chase list/);
  assert.match(index.embeds[0].description, /Market data: poe\.ninja/);
  assert.equal(ctx.run("!poe chase list").embeds[0].url, `${target.webURL}/channels/100/101/${index.id}`);
  assert.match(ctx.run("!poe help").embeds[0].fields.at(-1).value, /!poe chase add/);
  ctx.restart();
  await ctx.refresh();
  assert.equal(ctx.server.messages.size, 1);
  assert.equal(ctx.index().id, index.id);
  assert.equal(ctx.server.calls.filter(call => call.method === "POST" || call.method === "PUT").length, 2);
});

test("alert links require a present, journal-owned card in the current Chase projection", async t => {
  const ctx = setup(t);
  ctx.run("!poe chase add Affordable Rune");
  const [entry] = ctx.store.chase.list();
  assert.equal(await ctx.chase.verifiedCardLink(entry.itemKey, entry.generation, bot, signal), null);
  await ctx.refresh();
  const card = ctx.card(affordable.name);
  assert.equal(await ctx.chase.verifiedCardLink(entry.itemKey, entry.generation, bot, signal),
    `${target.webURL}/channels/100/101/${card.id}`);
  assert.equal(await ctx.chase.verifiedCardLink(entry.itemKey, entry.generation, "999", signal), null);
  ctx.server.messages.delete(card.id);
  assert.equal(await ctx.chase.verifiedCardLink(entry.itemKey, entry.generation, bot, signal), null);
});

test("Chase shares M5 selection, distinguishes variants, and enforces the ten-item cap without resetting a duplicate", async t => {
  const ctx = setup(t);
  const many = Array.from({length: 9}, (_, i) => ({id: `test-${i}`, name: `Test Rune ${i}`, price: i + 1}));
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [affordable, ...many]);
  assert.match(ctx.run("!poe chase add Example Bow").embeds[0].description, /Two Sockets.*Three Sockets/s);
  assert.match(ctx.run("!poe select 1", "212").content, /No matching pending/);
  assert.match(ctx.run("!poe select 1", "211", "221").content, /No matching pending/);
  assert.match(ctx.run("!poe select 1").content, /Now tracking.*Two Sockets/);
  assert.match(ctx.run(`!poe chase remove ${bow2}`, "212").content, /No matching tracked item/);
  assert.match(ctx.run(`!poe chase add ${bow2}`, "212").content, /Now tracking.*Three Sockets/);
  assert.match(ctx.run("!poe chase remove Example Bow", "212").embeds[0].description, /Two Sockets.*Three Sockets/s);
  assert.match(ctx.run("!poe select 2", "212").content, /Stopped tracking.*Three Sockets/);
  const attempts = await Promise.all(many.map(({name}) => Promise.resolve().then(() => ctx.run(`!poe chase add ${name}`))));
  assert.equal(attempts.filter(message => /Now tracking/.test(message.content)).length, 9);
  assert.match(ctx.run("!poe chase add Affordable Rune").content, /Chase is full \(10 items\)/);
  await ctx.refresh();
  assert.equal(ctx.server.messages.size, 11);
  assert.equal(ctx.index().embeds[0].title, "Chase Items · 10/10");
  const baseline = ctx.store.chase.list().find(entry => entry.baselineDivine === 3 && entry.itemKey.includes("example-bow"));
  assert.ok(baseline);
  ctx.at(start + HOUR + 100);
  assert.match(ctx.run(`!poe chase add ${bow1}`, "212").content, /Already tracking \[.*\]\(https:\/\//);
  assert.deepEqual(ctx.store.chase.list().find(entry => entry.id === baseline.id), baseline);
});

test("fresh same-price observations and validations replace the PNG in place; outages and omissions preserve it", async t => {
  const ctx = setup(t);
  ctx.run("!poe chase add Affordable Rune");
  ctx.run("!poe chase add Unpriced Rune");
  await ctx.refresh();
  const first = ctx.card(affordable.name);
  const unpriced = ctx.card(noPrice.name);
  assert.match(plain(first), /Tracking active/);
  assert.match(plain(first), /Baseline\s+8 Ex/);
  assert.match(plain(first), /Since 01 Dec\s+0%\s+\(0 Ex\)/);
  assert.match(plain(unpriced), /Baseline\s+N\/A/);

  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, activity: 4}, {...noPrice, price: 1}]);
  await ctx.refresh();
  const second = ctx.card(affordable.name);
  assert.equal(second.id, first.id);
  assert.notEqual(second.attachments[0].id, first.attachments[0].id);
  assert.match(plain(ctx.card(noPrice.name)), /Baseline\s+1 Div/);
  assert.match(plain(ctx.card(noPrice.name)), /Since 01 Dec\s+0%\s+\(0 Div\)/);
  assert.equal(ctx.server.calls.filter(call => call.method === "PATCH" && call.path.endsWith(first.id) && call.upload).length, 1);

  ctx.at(start + 2 * HOUR);
  const previous = ctx.store.sourceHealth("Runes", "exchange");
  ctx.store.recordOverview(ctx.league, {...poll("Runes", "exchange", ctx.now(), "unchanged"),
    lastChangedAt: previous.lastChangedAt, fingerprint: previous.fingerprint});
  await ctx.refresh();
  const renewed = ctx.card(affordable.name);
  assert.notEqual(renewed.attachments[0].id, second.attachments[0].id);
  assert.match(historyLine(renewed), /1 unchanged/);
  assert.match(renewed.embeds[0].footer.text, /Confirmed unchanged/);
  ctx.at(start + 3 * HOUR);
  ctx.store.recordOverview(ctx.league, poll("Runes", "exchange", ctx.now(), "unavailable"));
  await ctx.refresh();
  let unavailable = ctx.card(affordable.name);
  assert.match(unavailable.embeds[0].description, /Source unavailable/);
  assert.match(plain(unavailable), /### 8 Ex \(last known\)/);
  assert.equal(historyLine(unavailable), historyLine(renewed));
  assert.equal(unavailable.attachments[0].id, renewed.attachments[0].id);
  const patch = ctx.server.calls.findLast(call => call.method === "PATCH" && call.path.endsWith(first.id));
  assert.equal(patch.upload, null);
  assert.deepEqual(patch.body.attachments, [{id: renewed.attachments[0].id}]);
  assert.match(ctx.index().embeds[0].description, /Affordable Rune.*Source unavailable/);
  ctx.at(start + 4 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [noPrice]);
  await ctx.refresh();
  unavailable = ctx.card(affordable.name);
  assert.match(unavailable.embeds[0].description, /Item unavailable in the latest catalog/);
  assert.equal(unavailable.attachments[0].id, renewed.attachments[0].id);
  ctx.server.messages.delete(unavailable.id);
  await ctx.refresh();
  const rebuilt = ctx.card(affordable.name);
  assert.notEqual(rebuilt.id, unavailable.id);
  assert.equal(rebuilt.attachments.length, 1);
  assert.equal(historyLine(rebuilt), historyLine(renewed));
  ctx.at(start + 5 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, price: 0.03}]);
  await ctx.refresh();
  const resumed = ctx.card(affordable.name);
  assert.equal(resumed.id, rebuilt.id);
  assert.notEqual(resumed.attachments[0].id, rebuilt.attachments[0].id);
  assert.match(plain(resumed), /Since 01 Dec\s+\+50%\s+\(\+4 Ex\)/);
});

test("Chase resumes an interrupted chart replacement using the owned message and durable edit", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  await ctx.refresh();
  const original = ctx.card(affordable.name);
  const old = original.attachments[0].id;
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, price: 0.03}]);

  const patchPath = `${root}/${original.id}`;
  const deletePath = `${patchPath}/attachments/${old}`;
  // Fluxer commits PATCH, but its response never arrives.
  ctx.server.state.after = (method, path) => {
    if (method === "PATCH" && path === patchPath) throw Error("Connection interrupted");
  };
  assert.equal(await ctx.refresh(), true);
  const staged = ctx.card(affordable.name);
  assert.equal(staged.attachments.length, 2);
  const replacementId = staged.attachments.find(file => file.id !== old).id;
  assert.equal(ctx.server.calls.some(call => call.path === deletePath), false);

  // The next process confirms both attachments and persists cleanup before a failed DELETE.
  ctx.restart();
  ctx.server.state.after = undefined;
  ctx.server.state.before = async (method, path) => {
    if (method === "DELETE" && path === deletePath) return Response.json({code: "SERVICE_UNAVAILABLE"}, {status: 503});
  };
  assert.equal(await ctx.refresh(), true);
  assert.equal(ctx.card(affordable.name).attachments.length, 2);

  // A later DELETE succeeds remotely but the response is lost.
  ctx.server.state.before = undefined;
  ctx.server.state.after = (method, path) => {
    if (method === "DELETE" && path === deletePath) throw Error("Connection interrupted");
  };
  assert.equal(await ctx.refresh(), true);
  assert.equal(ctx.card(affordable.name).attachments.length, 1);

  ctx.restart();
  ctx.server.state.after = undefined;
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.card(affordable.name).id, original.id);
  assert.equal(ctx.card(affordable.name).attachments[0].id, replacementId);
  assert.equal(ctx.server.calls.filter(call => call.method === "PATCH" && call.path === patchPath && call.upload).length, 1);
});

test("only a confirmed deletion rotates card/index IDs, repairs links and repins the index", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  await ctx.refresh();
  const original = ctx.card(affordable.name);
  const originalIndex = ctx.index();
  ctx.server.state.before = async (method, path) => {
    if (method === "GET" && path === root + "/" + original.id) return Response.json({code: "SERVICE_UNAVAILABLE"}, {status: 503});
  };
  assert.equal(await ctx.refresh(), true);
  assert.equal(ctx.server.calls.filter(call => call.method === "POST").length, 2);
  ctx.server.state.before = undefined;
  ctx.server.messages.delete(original.id);
  ctx.server.state.history = false;
  assert.equal(await ctx.refresh(), true);
  assert.equal(ctx.server.calls.filter(call => call.method === "POST").length, 2);

  ctx.server.state.history = true;
  ctx.restart();
  assert.equal(await ctx.refresh(), false);
  const replacement = ctx.card(affordable.name);
  assert.notEqual(replacement.id, original.id);
  assert.equal(ctx.index().id, originalIndex.id);
  assert.match(ctx.index().embeds[0].description, new RegExp(`/101/${replacement.id}\\)`));
  assert.doesNotMatch(ctx.index().embeds[0].description, new RegExp(`/101/${original.id}\\)`));
  ctx.server.messages.delete(originalIndex.id);
  assert.equal(await ctx.refresh(), false);
  assert.notEqual(ctx.index().id, originalIndex.id);
  assert.equal(ctx.index().pinned, true);
  assert.equal(ctx.card(affordable.name).id, replacement.id);
});

test("ambiguous create recovers after restart by its marker without posting a duplicate", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  ctx.server.state.after = (method, _path, body) => {
    if (method === "POST" && body.embeds[0].title === affordable.name) throw Error("Response lost after creation");
  };
  assert.equal(await ctx.refresh(), true);
  const original = ctx.card(affordable.name);
  assert.match(ctx.index().embeds[0].description, /Card pending/);
  ctx.server.state.after = undefined;
  ctx.restart();
  ctx.at(start + 61_000);
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.card(affordable.name).id, original.id);
  assert.match(ctx.index().embeds[0].description, new RegExp(`/101/${original.id}\\)`));
  assert.equal(ctx.server.calls.filter(call => call.method === "POST").length, 2);
});

test("remove while refresh is creating a card durably retires it, retries deletion, and allows a new baseline", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  const old = ctx.store.chase.list()[0];
  const {promise: started, resolve: startPost} = Promise.withResolvers<void>();
  const {promise: proceed, resolve: finishPost} = Promise.withResolvers<void>();
  ctx.server.state.before = async (method, _path, body) => {
    if (method === "POST" && body.embeds[0].title === affordable.name) {
      startPost();
      await proceed;
    }
    if (method === "DELETE") return Response.json({code: "MISSING_PERMISSIONS"}, {status: 403});
  };
  const pass = ctx.refresh();
  assert.equal(ctx.refresh(), pass);
  await started;
  assert.match(ctx.run("!poe chase remove Affordable Rune", "212").content, /Stopped tracking/);
  finishPost();
  assert.equal(await pass, true);
  const retiredCard = ctx.card(affordable.name);
  assert.match(ctx.index().embeds[0].title, /0\/10/);
  assert.equal(ctx.store.chase.list().length, 0);
  assert.ok(ctx.analytics.history(old.itemKey, "7d", ctx.now()).coverage.count > 1);

  ctx.restart();
  ctx.server.state.before = undefined;
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, price: 0.05}]);
  ctx.run("!poe chase add Affordable Rune", "213");
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.server.messages.has(retiredCard.id), false);
  const current = ctx.card(affordable.name);
  assert.notEqual(current.id, retiredCard.id);
  assert.match(plain(current), /Baseline\s+20 Ex/);
});

test("rollover during the index create cleans only retired cards and reuses the pinned index", async t => {
  const ctx = setup(t);
  ctx.run("!poe chase add Affordable Rune");
  const {promise: started, resolve: startPost} = Promise.withResolvers<void>();
  const {promise: proceed, resolve: finishPost} = Promise.withResolvers<void>();
  ctx.server.state.before = async (method, _path, body) => {
    if (method === "POST" && body.embeds[0].title.startsWith("Chase Items")) {
      startPost();
      await proceed;
    }
  };
  const pass = ctx.refresh();
  await started;
  const old = ctx.card(affordable.name);
  ctx.at(start + HOUR);
  ctx.store.recordDiscovery(ctx.league, {id: "New League", name: "New League"}, null,
    poll("leagues", "discovery", ctx.now()));
  finishPost();
  assert.equal(await pass, true);
  const indexId = ctx.index().id;
  assert.ok(ctx.store.chase.projection(chaseIndexSlot));
  ctx.server.state.before = undefined;
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.index().id, indexId);
  assert.equal(ctx.index().pinned, true);
  assert.match(ctx.index().embeds[0].title, /0\/10/);
  assert.equal(ctx.server.messages.has(old.id), false);
});

test("rollover on an in-flight Chase index edit clears old cards, prices and pending selections", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  await ctx.refresh();
  const originalIndex = ctx.index().id;
  assert.match(ctx.run("!poe chase add Example Bow").embeds[0].description, /Two Sockets.*Three Sockets/s);
  ctx.at(start + HOUR);
  const {promise: started, resolve: startEdit} = Promise.withResolvers<void>();
  const {promise: proceed, resolve: finishEdit} = Promise.withResolvers<void>();
  ctx.server.state.before = async (method, path) => {
    if (method === "PATCH" && path === `${root}/${originalIndex}`) {
      startEdit();
      await proceed;
    }
  };
  const pass = ctx.refresh();
  await started;
  const next = ctx.store.recordDiscovery(ctx.league, {id: "New League", name: "New League"}, null,
    poll("leagues", "discovery", ctx.now()));
  ctx.chase.leagueChanged();
  assert.equal(ctx.analytics.item(JSON.stringify(["exchange", "Runes", "affordable-rune", null, null]), ctx.now()), null);
  assert.match(ctx.run("!poe select 1").content, /No matching pending/);
  sample(ctx.store, next, "Runes", "exchange", ctx.now(), [{...affordable, price: 7}]);
  const itemKey = JSON.stringify(["exchange", "Runes", "affordable-rune", null, null]);
  assert.equal(ctx.analytics.item(itemKey, ctx.now()).current.divine, 7);
  assert.equal(ctx.analytics.item(itemKey, ctx.now()).change24h, null);
  finishEdit();
  assert.equal(await pass, true);
  ctx.server.state.before = undefined;
  ctx.restart();
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.server.messages.size, 1);
  assert.equal(ctx.index().id, originalIndex);
  assert.ok(ctx.index().pinned);
  assert.equal(ctx.index().embeds[0].title, "Chase Items · 0/10");
  assert.match(ctx.index().embeds[0].footer.text, /New League/);
});

test("chase remove rejects an untracked exact Currency sourceId without removing a partial match", t => {
  const ctx = setup(t);
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Currency", "exchange", ctx.now(), [
    {id: "chaos", name: "Chaos Orb", price: 0.01, activity: 1000},
    {id: "perfect-chaos-orb", name: "Perfect Chaos Orb", price: 0.25, activity: 500},
  ]);
  assert.match(ctx.run("!poe chase add perfect chaos").content, /Now tracking.*Perfect Chaos Orb/);
  assert.equal(ctx.store.chase.list().length, 1);
  assert.match(ctx.run("!poe chase remove chaos").content, /No matching tracked item/);
  assert.equal(ctx.store.chase.list().length, 1);
  assert.match(ctx.run("!poe chase remove perfect chaos").content, /Stopped tracking.*Perfect Chaos Orb/);
  assert.equal(ctx.store.chase.list().length, 0);
});

test("Chase switches price, baseline, chart and P&L in both directions across 1 Div", async t => {
  const ctx = setup(t);
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Currency", "exchange", ctx.now(), [
    {id: "divine", name: "Divine Orb", price: 1, activity: 8000},
    {id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 0.75, activity: 900},
  ]);
  assert.match(ctx.run("!poe chase add Perfect Exalted Orb").content, /Now tracking.*Perfect Exalted Orb/);
  await ctx.refresh();
  const first = ctx.card("Perfect Exalted Orb");
  assert.match(plain(first), /Baseline\s+300 Ex/);

  ctx.at(start + 2 * HOUR);
  sample(ctx.store, ctx.league, "Currency", "exchange", ctx.now(), [
    {id: "divine", name: "Divine Orb", price: 1, activity: 8000},
    {id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 1, activity: 950},
  ], "divine", {exalted: 100});
  await ctx.refresh();

  const card = ctx.card("Perfect Exalted Orb");
  const cardPlain = plain(card);
  assert.equal(card.id, first.id);
  assert.match(cardPlain, /### 1 Div/);
  assert.match(cardPlain, /Baseline\s+0\.75 Div/);
  assert.match(cardPlain, /Since 01 Dec\s+\+33\.33%\s+\(\+0\.25 Div\)/);
  assert.match(ctx.index().embeds[0].description, /\*\*1 Div\*\*/);
  assert.match(ctx.run("!poe chase list").embeds[0].description, /\*\*1 Div\*\*/);
  const upload = () => ctx.server.calls.findLast(call => call.upload && call.path.endsWith(card.id));
  assert.match(upload()?.body.attachments[0].description, /Divine Orb price chart/);

  ctx.at(start + 3 * HOUR);
  sample(ctx.store, ctx.league, "Currency", "exchange", ctx.now(), [
    {id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 0.5, activity: 950},
  ], "divine", {exalted: 1000});
  await ctx.refresh();
  const back = ctx.card("Perfect Exalted Orb");
  assert.equal(back.id, first.id);
  assert.match(plain(back), /### 500 Ex/);
  assert.match(plain(back), /Baseline\s+300 Ex/);
  assert.match(plain(back), /Since 01 Dec\s+\+66\.67%\s+\(\+200 Ex\)/);
  assert.match(upload()?.body.attachments[0].description, /Exalted Orb price chart/);
});

test("Chase records an Ex-only baseline and recovers removal of the old chart on the first Div point", async t => {
  const ctx = setup(t, true);
  const rune = { ...affordable, id: "ex-rune", name: "Ex Rune" };
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...rune, price: 200}], "exalted", {});
  ctx.at(start + 2 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...rune, price: 210}], "exalted", {});
  ctx.run("!poe chase add Ex Rune");
  assert.equal(await ctx.refresh(), false);
  const first = ctx.card(rune.name);
  const old = first.attachments[0].id;
  assert.match(plain(first), /Baseline\s+210 Ex/);
  assert.equal(ctx.store.chase.list()[0].baselineDivine, null);

  ctx.at(start + 3 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...rune, price: 1.2}]);
  const deletePath = `${root}/${first.id}/attachments/${old}`;
  ctx.server.state.before = async (method, path) => {
    if (method === "DELETE" && path === deletePath) return Response.json({code: "SERVICE_UNAVAILABLE"}, {status: 503});
  };
  assert.equal(await ctx.refresh(), true);
  assert.equal(ctx.card(rune.name).attachments[0].id, old);

  ctx.restart();
  ctx.server.state.before = undefined;
  ctx.server.state.after = (method, path) => {
    if (method === "DELETE" && path === deletePath) throw Error("Connection interrupted");
  };
  assert.equal(await ctx.refresh(), true);
  assert.deepEqual(ctx.card(rune.name).attachments, []);

  ctx.restart();
  ctx.server.state.after = undefined;
  assert.equal(await ctx.refresh(), false);
  const current = ctx.card(rune.name);
  assert.equal(current.id, first.id);
  assert.match(plain(current), /### 1\.2 Div/);
  assert.match(plain(current), /Baseline\s+210 Ex/);
  assert.match(historyLine(current), /N\/A/);
  assert.deepEqual(current.attachments, []);

  ctx.at(start + 4 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...rune, price: 1.4}]);
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.card(rune.name).id, first.id);
  assert.equal(ctx.card(rune.name).attachments.length, 1);
});

test("Chase v9 upgrades in place and rebases once when the first fresh price is available", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  await ctx.refresh();
  const first = ctx.card(affordable.name);
  const [original] = ctx.store.chase.list();
  ctx.at(start + 24 * HOUR);
  ctx.restart(db => {
    restoreLegacyChaseEntries(db);
    db.exec("PRAGMA user_version = 9;");
  });
  assert.equal(ctx.store.status().schemaVersion, 10);
  assert.equal(await ctx.refresh(), false);
  const pending = ctx.card(affordable.name);
  assert.equal(pending.id, first.id);
  assert.match(plain(pending), /Baseline\s+N\/A/);
  assert.match(plain(pending), /Since\s+N\/A/);
  assert.equal(ctx.store.chase.list()[0].baselineAt, null);

  ctx.at(start + 25 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, price: 0.5}]);
  assert.equal(await ctx.refresh(), false);
  assert.deepEqual({...ctx.store.chase.list()[0]}, {
    ...original, baselineAt: ctx.now(), baselineDivine: 0.5, baselineExalted: 200,
  });
  const rebased = ctx.card(affordable.name);
  assert.equal(rebased.id, first.id);
  assert.match(plain(rebased), /Since 02 Dec\s+0%\s+\(0 Ex\)/);

  ctx.restart();
  ctx.at(start + 26 * HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [{...affordable, price: 2}]);
  assert.equal(await ctx.refresh(), false);
  assert.equal(ctx.card(affordable.name).id, first.id);
  assert.match(plain(ctx.card(affordable.name)), /Since 02 Dec\s+\+300%\s+\(\+1\.5 Div\)/);
  assert.equal(ctx.store.chase.list()[0].baselineDivine, 0.5);
});

test("Chase cards show (≈Chaos) for <1 Div and Divine Orb while keeping baselines, charts, and Chase index untouched", async t => {
  const ctx = setup(t);
  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Currency", "exchange", ctx.now(), [
    { id: "divine", name: "Divine Orb", price: 1, activity: 8000 },
    { id: "chaos", name: "Chaos Orb", price: 0.05, activity: 5000 },
    { id: "perfect-chaos-orb", name: "Perfect Chaos Orb", price: 0.5, activity: 1200 },
    { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", price: 2.5, activity: 900 },
  ], "divine", { divine: 1, exalted: 400, chaos: 20 });

  ctx.run("!poe chase add Divine Orb");
  ctx.run("!poe chase add Chaos Orb");
  ctx.run("!poe chase add Perfect Chaos Orb");
  ctx.run("!poe chase add Perfect Exalted Orb");
  await ctx.refresh();

  assert.match(plain(ctx.card("Divine Orb")), /### 400 Ex \(≈20 Chaos\)\n/);
  assert.match(plain(ctx.card("Divine Orb")), /Baseline\s+400 Ex/);
  assert.match(plain(ctx.card("Chaos Orb")), /### 20 Ex\n/);
  assert.match(plain(ctx.card("Perfect Chaos Orb")), /### 200 Ex \(≈10 Chaos\)\n/);
  assert.match(plain(ctx.card("Perfect Chaos Orb")), /Baseline\s+200 Ex/);
  assert.match(plain(ctx.card("Perfect Exalted Orb")), /### 2\.5 Div\n/);
  assert.match(plain(ctx.card("Perfect Exalted Orb")), /Baseline\s+2\.5 Div/);

  for (const description of [ctx.index().embeds[0].description, ctx.run("!poe chase list").embeds[0].description]) {
    assert.doesNotMatch(description, /≈/);
    assert.doesNotMatch(description, /Chaos\*\*/);
    assert.doesNotMatch(description, /in Chaos/);
    assert.match(description, /Divine Orb.*400 Ex/);
    assert.match(description, /Perfect Chaos Orb.*200 Ex/);
    assert.match(description, /Perfect Exalted Orb.*2\.5 Div/);
  }
});

test("legacy 0.4.1 Chase entries with baselineAt set and null prices rebase when fresh prices arrive", async t => {
  const ctx = setup(t, true);
  ctx.run("!poe chase add Affordable Rune");
  ctx.run("!poe chase add Unpriced Rune");
  await ctx.refresh();

  // Simulate legacy 0.4.1 SQLite state: Unpriced Rune stored baselineAt = start with both baseline prices NULL.
  const entries = ctx.store.chase.list();
  const affordableEntry = entries.find(e => e.itemKey.includes("affordable-rune"))!;
  const unpricedEntry = entries.find(e => e.itemKey.includes("priceless-rune"))!;
  ctx.restart(db => {
    db.prepare("UPDATE chase_entries SET baselineAt = ?, baselineDivine = NULL, baselineExalted = NULL WHERE id = ?")
      .run(start, unpricedEntry.id);
  });

  ctx.at(start + HOUR);
  sample(ctx.store, ctx.league, "Runes", "exchange", ctx.now(), [
    { ...affordable, price: 0.05 },
    { ...noPrice, price: 2 },
  ]);
  await ctx.refresh();

  const updated = ctx.store.chase.list();
  const rebased = updated.find(e => e.id === unpricedEntry.id)!;
  const preserved = updated.find(e => e.id === affordableEntry.id)!;
  assert.deepEqual(preserved, affordableEntry);
  assert.equal(rebased.baselineAt, ctx.now());
  assert.equal(rebased.baselineDivine, 2);
  assert.equal(rebased.baselineExalted, 800);
  assert.match(plain(ctx.card(noPrice.name)), /Baseline\s+2 Div/);
  assert.match(plain(ctx.card(noPrice.name)), /Since 01 Dec\s+0%\s+\(0 Div\)/);
});

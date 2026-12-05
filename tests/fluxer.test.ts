import assert from "node:assert/strict";
import { removeAlertTables } from "./fixtures/market-schema.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate, setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { main } from "../dist/cli.js";
import { helpCommand, runFluxer } from "../dist/fluxer/bot.js";
import { fluxerConfig } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerGateway } from "../dist/fluxer/gateway.js";
import { messageBody, messageLink, safeText, validateMessage } from "../dist/fluxer/message.js";
import { FluxerRest } from "../dist/fluxer/rest.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands } from "../dist/market-commands/commands.js";
import { MarketCollector, marketHour } from "../dist/market-data/collector.js";
import { runServices } from "../dist/market-data/command.js";
import { marketConfig } from "../dist/market-data/config.js";
import { PoeNinja } from "../dist/market-data/provider.js";
import { MarketStore } from "../dist/market-data/store.js";
import { seedMarketCommandExample } from "./fixtures/market-command-example.mjs";

const api = "https://fluxer.example/api";
const web = "https://fluxer.example";
const version = "2026.1130.3209";
const guild = "100";
const channel = "101";
const bot = "102";
const owner = "103";
const remoteId = "104";
const token = "test-bot-secret";
const now = Date.UTC(2026, 10, 30, 12);
const timestamp = new Date(now).toISOString();
const signal = new AbortController().signal;
const title = {embeds: [{title: "Reporter", footer: {text: "Market"}}]};
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function wire(id = remoteId, extra = {}) {
  return {id, channel_id: channel, guild_id: guild, author: {id: bot, bot: true}, type: 0,
    content: "", timestamp, pinned: false, mention_everyone: false, mentions: [], mention_roles: [], ...extra};
}

function response(body: unknown, status = 200, headers = {}) {
  return Response.json(body, {status, headers});
}

function rawBody(init?: RequestInit) {
  return JSON.parse(typeof init!.body === "string" ? init!.body : String((init!.body as FormData).get("payload_json")));
}

function sentWire(payload: Record<string, unknown>, id = remoteId, extra = {}) {
  return wire(id, {content: payload.content ?? "", embeds: payload.embeds, ...extra});
}

test("configuration validates the public base, channel IDs and token without printing them", async () => {
  const env = {FLUXER_API_URL: api + "/", FLUXER_BOT_TOKEN: token,
    FLUXER_GUILD_ID: guild, FLUXER_MARKET_CHANNEL_ID: channel, FLUXER_DAILY_CHANNEL_ID: "105"};
  assert.equal(fluxerConfig(env).apiURL, api);
  assert.equal(fluxerConfig(env).webURL, web);
  assert.throws(() => fluxerConfig({...env, FLUXER_API_URL: `https://user:${token}@fluxer.example/api`}),
    error => error instanceof Error && !error.message.includes(token));
  assert.throws(() => fluxerConfig({...env, FLUXER_MARKET_CHANNEL_ID: "1/2"}), /FLUXER_MARKET_CHANNEL_ID/);
  assert.throws(() => fluxerConfig({...env, FLUXER_BOT_TOKEN: "Bot " + token}), /raw bot token/);
  const saved = process.env;
  try {
    process.env = {...saved, ...env};
    const output: string[] = [];
    await main(["check"], line => output.push(line));
    assert.match(output.join(""), /configuration_valid/);
    assert.doesNotMatch(output.join(""), new RegExp(token));
  } finally {
    process.env = saved;
  }
});

test("native embed limits, safe labels, links and full attachment replacement", () => {
  assert.match(safeText("<@123> *@everyone*"), /\\<@\u200b123\\>/);
  assert.equal(messageLink(web, guild, channel, remoteId), `${web}/channels/100/101/104`);
  assert.throws(() => messageLink(web, guild, channel, "../8"), /IDs/);
  assert.throws(() => validateMessage({embeds: [{description: "a".repeat(4000)}, {description: "b".repeat(2001)}]}),
    /aggregate/);
  assert.throws(() => validateMessage({embeds: [{fields: Array.from({length: 26}, () => ({name: "a", value: "b"}))}]}),
    /fields/);
  assert.throws(() => validateMessage({embeds: [{image: {url: "attachment://wrong.png"}}]}), /media URL/);
  const edit = messageBody({embeds: [{description: "Chart", image: {url: "attachment://fresh.png"}}],
    files: [{filename: "fresh.png", bytes: png}]}, true) as FormData;
  assert.equal((edit.get("files[0]") as File).name, "fresh.png");
  const payload = JSON.parse(String(edit.get("payload_json")));
  assert.equal(payload.content, null);
  assert.deepEqual(payload.attachments, [{id: 0, filename: "fresh.png", content_type: "image/png"}]);
  assert.deepEqual(payload.allowed_mentions, {parse: [], users: [], roles: [], replied_user: false});
  assert.deepEqual(rawBody({body: messageBody(title, true)}).attachments, []);
});

test("route reset, global 429, retry_after and server delay are honored across requests", async () => {
  let clock = now;
  const sleeps: number[] = [];
  const route = `/channels/${channel}/messages`;
  const replies = [
    response([], 200, {"x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "1",
      "x-ratelimit-bucket": "1234567890abcdef"}),
    response({code: "RATE_LIMITED", retry_after: 1.5, global: true}, 429, {"retry-after": "2"}),
    response({code: "SERVICE_UNAVAILABLE"}, 503, {"retry-after": "2"}),
    response([]),
    response({code: "RATE_LIMITED", retry_after: 91, global: true}, 429),
  ];
  const rest = new FluxerRest(api, token, {now: () => clock,
    wait: async ms => {sleeps.push(ms); clock += ms;},
    fetch: async (_, init) => {
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bot " + token);
      assert.equal(init?.redirect, "error");
      return replies.shift()!;
    }});
  await rest.request("GET", route, signal, {channel});
  await rest.request("GET", route + "?limit=2", signal, {channel});
  assert.deepEqual(sleeps, [1000, 1500, 2000]);
  await assert.rejects(rest.request("GET", "/gateway/bot", signal), /429/);
  await assert.rejects(rest.request("GET", route, signal, {channel}), /429/);
  assert.deepEqual(sleeps, [1000, 1500, 2000]);
  assert.equal(replies.length, 0);
});

test("REST retries reads but never retries a timed out or server-error POST", async () => {
  let count = 0;
  const rest = new FluxerRest(api, token, {timeoutMs: 5, wait: async () => {},
    fetch: async (_, init) => {
      count++;
      if (init?.method === "POST") {
        if (count === 1) await setTimeout(100, undefined, {signal: init.signal!});
        return response({code: "SERVER_ERROR", message: token}, 500);
      }
      return count === 3 ? response({code: "SERVER_ERROR"}, 500) : response([]);
    }});
  await assert.rejects(rest.request("POST", "/messages", signal), /timeout/);
  assert.equal(count, 1);
  await assert.rejects(rest.request("POST", "/messages", signal), error =>
    error instanceof Error && error.message === "Fluxer HTTP 500 SERVER_ERROR");
  assert.equal(count, 2);
  await rest.request("GET", "/messages", signal);
  assert.equal(count, 4);
});

test("REST declines 401/403 without retry and supports cancellation", async () => {
  let count = 0;
  const rest = new FluxerRest(api, token, {fetch: async () =>
    ++count === 1 ? response({code: "UNAUTHORIZED", message: token}, 401)
      : response({code: "MISSING_PERMISSIONS"}, 403)});
  await assert.rejects(rest.request("GET", "/gateway/bot", signal), /401 UNAUTHORIZED/);
  await assert.rejects(rest.request("GET", "/gateway/bot", signal), /403 MISSING_PERMISSIONS/);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(rest.request("GET", "/gateway/bot", cancel.signal), {name: "AbortError"});
  assert.equal(count, 2);
});

test("delivery reserves once before POST, keeps the nonce across 429, and survives concurrent duplicates and restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-delivery-"));
  let store = new MarketStore(join(dir, "market.sqlite"));
  let messages: OwnedMessages;
  let posts = 0;
  let firstNonce: string | undefined;
  let clock = now;
  const rest = new FluxerRest(api, token, {now: () => clock, wait: async ms => {clock += ms;}, fetch: async (_, init) => {
    const payload = rawBody(init);
    assert.equal(messages.get("logical")?.state, "unknown");
    if (++posts === 1) {
      firstNonce = payload.nonce;
      await Promise.resolve();
      return response({code: "RATE_LIMITED", retry_after: 0.1}, 429);
    }
    assert.equal(payload.nonce, firstNonce);
    assert.match(payload.embeds[0].footer.text, /Reporter delivery/);
    return response(sentWire(payload));
  }});
  const open = () => new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => clock);
  try {
    messages = open();
    await Promise.all([messages.send("logical", title, now + 100_000, signal),
      messages.send("logical", title, now + 100_000, signal)]);
    assert.equal(posts, 2);
    store.close();
    store = new MarketStore(join(dir, "market.sqlite"));
    messages = open();
    assert.equal((await messages.send("logical", title, now + 100_000, signal)).message, remoteId);
    assert.equal(posts, 2);
    await assert.rejects(messages.send("logical", {content: "changed"}, now + 100_000, signal), /different payload/);
  } finally {
    store.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test("ambiguous delivery stays unknown until a bounded bot-owned history match", async () => {
  const store = new MarketStore(":memory:");
  let clock = now;
  let posts = 0;
  let payload: Record<string, unknown>;
  let history: unknown[] = [];
  const rest = new FluxerRest(api, token, {now: () => clock, fetch: async (_, init) => {
    if (init?.method === "POST") {
      posts++;
      payload = rawBody(init);
      throw Error(token);
    }
    return response(history);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => clock);
    await assert.rejects(owned.send("unknown", title, now + 300_000, signal), /network_error/);
    assert.equal((await owned.send("unknown", title, now + 300_000, signal)).state, "unknown");
    assert.equal(posts, 1);
    clock += 60_000;
    history = [sentWire(payload!, "901", {author: {id: owner}})];
    assert.equal(await owned.reconcile(signal), 0);
    assert.equal(owned.get("unknown")?.state, "unknown");
    clock += 60_000;
    history = [sentWire(payload!, "901", {author: {id: owner}}), sentWire(payload!, "902")];
    assert.equal(await owned.reconcile(signal), 1);
    assert.equal(owned.get("unknown")?.message, "902");
  } finally {
    store.close();
  }
});

test("same-nonce retry requires matching proven server version and stays inside the original eligibility window", async () => {
  const store = new MarketStore(":memory:");
  let clock = now;
  let serverVersion = version;
  const nonces: string[] = [];
  const rest = new FluxerRest(api, token, {now: () => clock, fetch: async (url, init) => {
    if (String(url).endsWith("/gateway/bot"))
      return response({url: "wss://fluxer.example/gateway"}, 200, {"x-fluxer-version": serverVersion});
    const payload = rawBody(init);
    nonces.push(payload.nonce);
    if (nonces.length === 2) return response(sentWire(payload));
    throw Error("Closes without response");
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel, version, () => clock);
    const send = (key: string, until = now + 600_000) => owned.send(key, title, until, signal);
    await assert.rejects(send("test"), /network_error/);
    serverVersion = "2026.1201.1";
    assert.equal((await send("test")).state, "unknown");
    assert.equal(nonces.length, 1);
    serverVersion = version;
    assert.equal((await send("test")).state, "sent");
    assert.equal(nonces[0], nonces[1]);
    await assert.rejects(send("expires", now + 200_000), /network_error/);
    await assert.rejects(send("old"), /network_error/);
    clock += 295_000;
    assert.equal((await send("expires")).state, "unknown");
    assert.equal((await send("old")).state, "unknown");
    assert.equal(nonces.length, 4);
  } finally {
    store.close();
  }
});

test("owned edit, pin, unpin and delete verify message identity and protect unrelated IDs", async () => {
  const store = new MarketStore(":memory:");
  let remote = wire();
  const operations: string[] = [];
  const rest = new FluxerRest(api, token, {now: () => now, fetch: async (url, init) => {
    const method = init!.method!;
    const route = new URL(String(url)).pathname;
    operations.push(method + " " + route);
    if (route.includes("/pins/")) {
      remote = {...remote, pinned: method === "PUT"};
      return new Response(null, {status: 204});
    }
    if (method === "POST" || method === "PATCH") {
      const payload = rawBody(init);
      assert.equal(payload.allowed_mentions.parse.length, 0);
      const [{filename}] = payload.attachments;
      const id = method === "POST" ? "801" : "802";
      const [embed] = payload.embeds;
      assert.equal(embed.image.url, "attachment://" + filename);
      remote = sentWire(payload, remoteId, {attachments: [], embeds: [{...embed, type: "rich", image: {
        url: `${web}/media/attachments/${channel}/${id}/${filename}`, content_type: "image/png",
      }}]});
    }
    return method === "DELETE" ? new Response(null, {status: 204}) : response(remote);
  }});
  const image = (filename: string) => ({embeds: [{title: "Chart", image: {url: "attachment://" + filename}}],
    files: [{filename, bytes: png}]});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => now);
    await assert.rejects(owned.delete("unrelated", signal), /ownership journal/);
    assert.equal(operations.length, 0);
    await owned.send("chart", image("first.png"), now + 1000, signal);
    const next = await owned.edit("chart", image("second.png"), signal);
    assert.equal(next.id, remoteId);
    assert.deepEqual(next.attachments, []);
    assert.match((next.embeds[0] as {image: {url: string}}).image.url, /\/802\/second\.png$/);
    await owned.pin("chart", true, signal);
    await owned.pin("chart", true, signal);
    await owned.pin("chart", false, signal);
    assert.deepEqual(operations.filter(op => op.includes("/pins/")).map(op => op.split(" ")[0]), ["PUT", "DELETE"]);
    assert.equal(await owned.delete("chart", signal), "deleted");
    assert.equal(await owned.delete("chart", signal), "deleted");
    assert.equal(operations.filter(op => op === "DELETE /api/v1/channels/101/messages/104").length, 1);
  } finally {
    store.close();
  }
});

test("404 is ambiguous without effective history rights; forbidden and other 404s never prove deletion", async () => {
  const store = new MarketStore(":memory:");
  let result = "UNKNOWN_MESSAGE";
  let status = 404;
  let allow = false;
  let messageGets = 0;
  const rest = new FluxerRest(api, token, {now: () => now, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST") return response(sentWire(rawBody(init)));
    if (path.endsWith(`/members/${bot}`)) return response({user: {id: bot}, roles: ["900"]});
    if (path.endsWith(`/guilds/${guild}`)) return response({id: guild, owner_id: owner, permissions: "66560"});
    if (path.endsWith(`/channels/${channel}`)) return response({id: channel, guild_id: guild, type: 0,
      permission_overwrites: [{id: "900", type: 0, allow: "65536", deny: "0"},
        {id: bot, type: 1, allow: "0", deny: allow ? "0" : "65536"}]});
    if (init?.method === "GET") messageGets++;
    return response({code: result}, status);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => now);
    await owned.send("card", title, now + 1000, signal);
    assert.deepEqual(await owned.presence("card", signal), {state: "unknown"});
    assert.equal(messageGets, 1);
    assert.equal(await owned.delete("card", signal), "unknown");
    result = "MISSING_PERMISSIONS";
    status = 403;
    await assert.rejects(owned.delete("card", signal), /403/);
    assert.equal(owned.get("card")?.state, "sent");
    result = "UNKNOWN_CHANNEL";
    status = 404;
    await assert.rejects(owned.presence("card", signal), /UNKNOWN_CHANNEL/);
    result = "UNKNOWN_MESSAGE";
    allow = true;
    assert.deepEqual(await owned.presence("card", signal), {state: "absent"});
    assert.equal(await owned.delete("card", signal), "deleted");
  } finally {
    store.close();
  }
});

test("schema v1 is readable and upgrades without rewriting market data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-schema-"));
  const path = join(dir, "market.sqlite");
  try {
    let store = new MarketStore(path);
    store.close();
    const old = new DatabaseSync(path);
    removeAlertTables(old);
    old.exec(`DROP INDEX chase_active_slot; DROP INDEX chase_retired_order;
      DROP TABLE chase_cleanup_cursor; DROP TABLE chase_projections; DROP TABLE chase_entries;
      DROP TABLE daily_run; DROP TABLE fluxer_delivery;
      DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 1;
      INSERT INTO current_league (singleton, id, name, generation, selectedAt) VALUES (1, 'Old', 'Old', 1, ${now});`);
    old.close();
    store = new MarketStore(path, true);
    assert.equal(store.currentLeague()?.id, "Old");
    assert.equal(store.status().schemaVersion, 1);
    store.close();
    store = new MarketStore(path);
    try {
      assert.equal(store.currentLeague()?.id, "Old");
      assert.equal(store.delivery.get(api, bot, "missing"), null);
    } finally { store.close(); }
    const db = new DatabaseSync(path, {readOnly: true});
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 10);
    db.close();
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

class MockSocket extends EventTarget {
  sent: {op: number; d: unknown}[] = [];
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() {}
  emit(payload: unknown) { this.dispatchEvent(new MessageEvent("message", {data: JSON.stringify(payload)})); }
  dispatch(seq: number, name: string, data: unknown) { this.emit({op: 0, t: name, s: seq, d: data}); }
  disconnect() { this.dispatchEvent(new CloseEvent("close", {code: 1006})); }
}
const hello = {op: 10, d: {heartbeat_interval: 41250}};
const ready = {version: 1, user: {id: bot, bot: true}, session_id: "gateway-session"};
const turn = () => setImmediate();

test("Gateway identifies, heartbeats last processed sequence, resumes, and re-identifies after Invalid Session", async () => {
  const sockets: MockSocket[] = [];
  const logs: Record<string, unknown>[] = [];
  const controller = new AbortController();
  const observed: unknown[] = [];
  const gateway = new FluxerGateway({gateway: async () => ({url: new URL("wss://fluxer.example/gateway"), version})}, {
    token, guild, ready() {}, message(data) { observed.push(data.id); }, log: entry => logs.push(entry),
    open() { const socket = new MockSocket(); sockets.push(socket); return socket; }, wait: async () => {},
  });
  const worker = gateway.run(controller.signal);
  try {
    await turn();
    const first = sockets[0]!;
    first.emit(hello);
    assert.equal(first.sent[0]?.op, 2);
    assert.equal((first.sent[0]?.d as {token: string} | undefined)?.token, token);
    assert.equal(Object.hasOwn(first.sent[0]?.d as object, "intents"), false);
    first.dispatch(1, "READY", ready);
    first.dispatch(2, "MESSAGE_CREATE", {id: "105"});
    await turn();
    first.emit({op: 1});
    assert.deepEqual(first.sent.at(-1), {op: 1, d: 2});
    first.emit({op: 11});
    first.disconnect();
    await turn();
    const second = sockets[1]!;
    second.emit(hello);
    assert.deepEqual(second.sent[0], {op: 6, d: {token, session_id: "gateway-session", seq: 2}});
    second.dispatch(2, "MESSAGE_CREATE", {id: "duplicate"});
    second.dispatch(3, "MESSAGE_CREATE", {id: "106"});
    second.dispatch(3, "RESUMED", {});
    await turn();
    assert.deepEqual(observed, ["105", "106"]);
    second.emit({op: 9, d: false});
    await turn();
    const third = sockets[2]!;
    third.emit(hello);
    assert.equal(third.sent[0]?.op, 2);
    third.emit({op: 0, t: "MESSAGE_CREATE", s: "invalid"});
    await turn();
    assert.ok(logs.some(entry => entry.status === "resumed"));
    assert.ok(logs.some(entry => entry.reason === "invalid_dispatch"));
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(token));
  } finally {
    controller.abort();
    await worker;
  }
});

test("help accepts only human messages in the configured guild channel", () => {
  const config = {guild, channel};
  const command = {id: "105", guild_id: guild, channel_id: channel, type: 0,
    author: {id: owner}, content: "!poe help"};
  assert.equal(helpCommand(command, config, bot), "105");
  for (const extras of [{channel_id: "107"}, {guild_id: "108"}, {author: {id: bot}},
    {author: {id: owner, bot: true}}, {webhook_id: "109"}, {content: "!poe help @everyone"}, {content: []}, {type: 6}])
    assert.equal(helpCommand({...command, ...extras}, config, bot), null);
});

test("market collection persists while Fluxer REST is unavailable", async () => {
  const store = new MarketStore(":memory:");
  const controller = new AbortController();
  const logs: Record<string, unknown>[] = [];
  const config = fluxerConfig({FLUXER_API_URL: api, FLUXER_BOT_TOKEN: token,
    FLUXER_GUILD_ID: guild, FLUXER_MARKET_CHANNEL_ID: channel});
  const markets = marketConfig({});
  const fixture = async (name: string) => JSON.parse(await readFile(
    new URL(`./fixtures/market-data/${name}.json`, import.meta.url), "utf8"));
  const [leagues, currency] = await Promise.all([fixture("leagues"), fixture("Currency")]);
  let rejectedFluxer: (() => void) | undefined;
  const outageStarted = new Promise<void>(resolve => { rejectedFluxer = resolve; });
  const rest = new FluxerRest(api, token, {wait: async () => {}, fetch: async () =>
    response({code: "SERVICE_UNAVAILABLE", message: token}, 503)});
  let providerNow = now;
  const collector = new MarketCollector(store, new PoeNinja(async raw => {
    const url = new URL(String(raw));
    return response(url.pathname.endsWith("/leagues") ? leagues : currency);
  }, () => providerNow, async delay => { providerNow += delay; }), new Map(),
  markets.sources.filter(source => source.type === "Currency"), () => providerNow, () => {});
  try {
    await runServices(controller, async () => {
      await outageStarted;
      await collector.collect(marketHour(now), controller.signal);
      assert.equal(store.currentLeague()?.id, "Forbidden Rites");
      assert.ok([...store.observationsAt(store.currentLeague()!, marketHour(now))].length > 0);
      controller.abort();
    }, () => runFluxer(config, store.delivery, entry => {logs.push(entry); rejectedFluxer?.();},
      controller.signal, rest));
    assert.ok(logs.some(entry => entry.status === "degraded" && String(entry.reason).includes("503")));
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(token));
  } finally {
    controller.abort();
    store.close();
  }
});

test("the bot scopes Market commands, journals multipart PNG responses and ignores replayed events", async () => {
  const config = fluxerConfig({FLUXER_API_URL: api, FLUXER_BOT_TOKEN: token,
    FLUXER_GUILD_ID: guild, FLUXER_MARKET_CHANNEL_ID: channel});
  const store = new MarketStore(":memory:");
  const controller = new AbortController();
  const marketSettings = marketConfig();
  seedMarketCommandExample(store, Date.now());
  const market = new MarketCommands(new MarketAnalytics(store, marketSettings),
    { ...marketSettings.daily, analytics: marketSettings.analytics }, {
      add() { assert.fail("unexpected Chase add"); },
      remove() { assert.fail("unexpected Chase remove"); },
      list() { assert.fail("unexpected Chase list"); },
      trackedKeys() { assert.fail("unexpected Chase lookup"); },
    });
  let postCount = 0;
  const welcomeId = "125";
  let welcomeMessage: ReturnType<typeof sentWire> | undefined;
  const deletedRequests: string[] = [];
  const results: string[] = [];
  const commandContents = new Map([
    ["106", "!poe help"], ["107", "!poe price Affordable Rune"], ["110", "!poe madeup"],
    ["112", "!poe rates"], ["113", "!poe chase nonsense"], ["118", "!poe price"],
  ]);
  const rest = new FluxerRest(api, token, {fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/gateway/bot"))
      return response({url: "wss://fluxer.example/gateway"}, 200, {"x-fluxer-version": version});
    if (init?.method === "GET" && path === `/api/v1/guilds/${guild}`)
      return response({id: guild, owner_id: "999", permissions: "74752"});
    if (init?.method === "GET" && path === `/api/v1/channels/${channel}`)
      return response({id: channel, guild_id: guild, type: 0, permission_overwrites: []});
    if (init?.method === "GET" && path === `/api/v1/guilds/${guild}/members/${bot}`)
      return response({user: {id: bot}, roles: []});
    if (init?.method === "GET" && path.startsWith(`/api/v1/channels/${channel}/messages/`)) {
      const id = path.split("/").at(-1)!;
      if (id === welcomeId) return response(welcomeMessage);
      const content = commandContents.get(id);
      assert.ok(content, `unexpected command lookup for ${id}`);
      return response({id, channel_id: channel, type: 0, author: {id: owner}, content});
    }
    if (init?.method === "DELETE" && path.startsWith(`/api/v1/channels/${channel}/messages/`)) {
      deletedRequests.push(path.split("/").at(-1)!);
      return new Response(null, {status: 204});
    }
    if (init?.method === "PUT" && path === `/api/v1/channels/${channel}/pins/${welcomeId}`) {
      assert.ok(welcomeMessage);
      welcomeMessage.pinned = true;
      return new Response(null, {status: 204});
    }
    assert.equal(init?.method, "POST");
    assert.equal(path, `/api/v1/channels/${channel}/messages`);
    const payload = rawBody(init);
    if (payload.embeds?.[0]?.title === "PoE2 Economy Reporter · Market") {
      assert.equal(welcomeMessage, undefined);
      assert.match(payload.embeds[0].description, /!poe chase add headhunter/);
      welcomeMessage = sentWire(payload, welcomeId);
      return response(welcomeMessage);
    }
    postCount++;
    if (postCount === 1) {
      assert.match(payload.embeds[0].description, /!poe help/);
      return response(sentWire(payload));
    }
    if (postCount === 2) {
      assert.equal(payload.embeds[0].title, "Affordable Rune");
      assert.equal(payload.embeds[0].image.url, "attachment://market-history.png");
      assert.deepEqual(payload.allowed_mentions.parse, []);
      assert.equal((init!.body as FormData).get("files[0]")?.type, "image/png");
      return response(sentWire(payload, "108"));
    }
    if (postCount === 3) {
      assert.match(payload.content, /Unknown Market command/);
      return response(sentWire(payload, "109"));
    }
    if (postCount === 4) {
      assert.match(payload.embeds[0].description, /!poe help/);
      return response(sentWire(payload, "115"));
    }
    if (postCount === 5) {
      assert.match(payload.content, /Usage:.*!poe chase add/);
      return response(sentWire(payload, "119"));
    }
    assert.match(payload.content, /Usage:.*!poe price/);
    return response(sentWire(payload, "120"));
  }});
  const originalSocket = globalThis.WebSocket;
  let socket: MockSocket | undefined;
  globalThis.WebSocket = class extends MockSocket {
    constructor() { super(); socket = this; }
  } as unknown as typeof WebSocket;
  const botWorker = runFluxer(config, store.delivery, () => {}, controller.signal, rest, {
    market, onHelp: (_, id) => results.push(id), commandCleanup: store.commandCleanup,
    leagueGeneration: () => store.currentLeague()?.generation ?? null,
    welcome: {chaseAvailable: true},
  });
  try {
    await turn();
    assert.ok(socket);
    socket.emit(hello);
    socket.dispatch(1, "READY", ready);
    const message = {id: "106", guild_id: guild, channel_id: channel, type: 0, author: {id: owner},
      content: "!poe help", timestamp: new Date().toISOString()};
    socket.dispatch(2, "MESSAGE_CREATE", {...message, author: {id: bot}});
    socket.dispatch(3, "MESSAGE_CREATE", message);
    socket.dispatch(4, "MESSAGE_CREATE", message);
    const price = {...message, id: "107", content: "!poe price Affordable Rune"};
    socket.dispatch(5, "MESSAGE_CREATE", {...price, channel_id: "109"});
    socket.dispatch(6, "MESSAGE_CREATE", price);
    socket.dispatch(7, "MESSAGE_CREATE", price);
    const unknown = {...message, id: "110", content: "!poe madeup"};
    socket.dispatch(8, "MESSAGE_CREATE", unknown);
    socket.dispatch(9, "MESSAGE_CREATE", {...unknown, channel_id: "109", id: "111"});
    socket.dispatch(10, "MESSAGE_CREATE", {...message, id: "112", content: "!poe"});
    socket.dispatch(11, "MESSAGE_CREATE", {...message, id: "113", content: "!poe chase nonsense"});
    socket.dispatch(12, "MESSAGE_CREATE", {...message, id: "116", content: "ordinary text"});
    socket.dispatch(13, "MESSAGE_CREATE", {...message, id: "117", content: "!poetry help"});
    socket.dispatch(14, "MESSAGE_CREATE", {...message, id: "118", content: "!poe price"});
    await turn();
    assert.equal(postCount, 6);
    assert.equal(welcomeMessage?.pinned, true);
    assert.deepEqual(results, [remoteId, remoteId]);
    assert.deepEqual(store.commandCleanup.status(), {inFlight: 0, complete: 0, deleted: 5, skipped: 1});
    assert.deepEqual(deletedRequests, ["106", "107", "110", "113", "118"]);
    const receipt = store.delivery.get(api, bot, `market/${channel}/107`);
    assert.equal(receipt?.message, "108");
    assert.equal(receipt?.channel, channel);
    assert.equal(receipt?.deliveredAt, now);
  } finally {
    controller.abort();
    await botWorker;
    globalThis.WebSocket = originalSocket;
    store.close();
  }
});

test("command cleanup waits for every multipart receipt, reconciles ambiguity after restart, and scopes its delete", async () => {
  const config = fluxerConfig({FLUXER_API_URL: api, FLUXER_BOT_TOKEN: token,
    FLUXER_GUILD_ID: guild, FLUXER_MARKET_CHANNEL_ID: channel});
  const store = new MarketStore(":memory:");
  const originalSocket = globalThis.WebSocket;
  const makeMessage = (id: string) => ({id, guild_id: guild, channel_id: channel, type: 0,
    author: {id: owner}, content: "!poe movers currency", timestamp: new Date().toISOString()});
  let secondPayload: Record<string, unknown> | undefined;
  let history: unknown[] = [];
  let posts = 0;
  let generation = 1;
  const deletions: string[] = [];
  let marketRuns = 0;
  const market = {run() { marketRuns++; return [{content: "first part"}, {content: "second part"}]; }} as unknown as MarketCommands;
  const controller = new AbortController();
  const controllers = [controller];
  const workers: Promise<void>[] = [];
  let socket: MockSocket;
  globalThis.WebSocket = class extends MockSocket {
    constructor() { super(); socket = this; }
  } as unknown as typeof WebSocket;
  const rest = new FluxerRest(api, token, {wait: async () => {}, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/gateway/bot"))
      return response({url: "wss://fluxer.example/gateway"}, 200, {"x-fluxer-version": version});
    if (init?.method === "GET" && path === `/api/v1/guilds/${guild}`)
      return response({id: guild, owner_id: "999", permissions: "74752"});
    if (init?.method === "GET" && path === `/api/v1/channels/${channel}`)
      return response({id: channel, guild_id: guild, type: 0, permission_overwrites: []});
    if (init?.method === "GET" && path === `/api/v1/guilds/${guild}/members/${bot}`)
      return response({user: {id: bot}, roles: []});
    if (init?.method === "GET" && path.startsWith(`/api/v1/channels/${channel}/messages/`)) {
      const {guild_id: _guildId, ...message} = makeMessage(path.split("/").at(-1)!);
      return response(message);
    }
    if (init?.method === "GET" && path === `/api/v1/channels/${channel}/messages`)
      return response(history);
    if (init?.method === "DELETE" && path.startsWith(`/api/v1/channels/${channel}/messages/`)) {
      deletions.push(path.split("/").at(-1)!);
      return new Response(null, {status: 204});
    }
    assert.equal(init?.method, "POST");
    const payload = rawBody(init);
    posts++;
    if (posts === 1) return response(sentWire(payload, "201"));
    if (posts === 3) {
      generation++;
      return response(sentWire(payload, "203"));
    }
    secondPayload = payload;
    throw new Error("network disconnected after POST attempt");
  }});
  const start = () => {
    const worker = runFluxer(config, store.delivery, () => {}, controller.signal, rest, {
      market, commandCleanup: store.commandCleanup, leagueGeneration: () => generation,
    });
    workers.push(worker);
    return worker;
  };
  try {
    const firstWorker = start();
    await turn();
    socket.emit(hello);
    socket.dispatch(1, "READY", ready);
    await turn();
    socket.dispatch(2, "MESSAGE_CREATE", makeMessage("301"));
    await setTimeout(30);
    assert.equal(marketRuns, 1);
    assert.equal(store.delivery.get(api, bot, `market/${channel}/301`)?.state, "sent");
    assert.equal(store.delivery.get(api, bot, `market/${channel}/301/2`)?.state, "unknown");
    assert.deepEqual(store.commandCleanup.status(), {inFlight: 1, complete: 0, deleted: 0, skipped: 0});
    assert.deepEqual(deletions, []);
    controller.abort();
    await firstWorker;

    const resumed = new AbortController();
    controllers.push(resumed);
    const secondWorker = runFluxer(config, store.delivery, () => {}, resumed.signal, rest, {
      market, commandCleanup: store.commandCleanup, leagueGeneration: () => generation,
    });
    workers.push(secondWorker);
    await turn();
    socket.emit(hello);
    socket.dispatch(1, "READY", ready);
    await turn();
    socket.dispatch(2, "MESSAGE_CREATE", makeMessage("301"));
    await turn();
    assert.equal(marketRuns, 1, "Gateway replay must not execute the command again");
    assert.deepEqual(deletions, [], "an unknown second part must preserve the command");
    assert.deepEqual(store.commandCleanup.status(), {inFlight: 1, complete: 0, deleted: 0, skipped: 0});
    assert.ok(secondPayload);

    history = [sentWire(secondPayload!, "202")];
    await new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => Date.now() + 60_001)
      .reconcile(new AbortController().signal);
    resumed.abort();
    await secondWorker;

    const recovered = new AbortController();
    controllers.push(recovered);
    // A restart after reconciliation reads the durable sent receipts and retries cleanup.
    const recoveredWorker = runFluxer(config, store.delivery, () => {}, recovered.signal, rest, {
      market, commandCleanup: store.commandCleanup, leagueGeneration: () => generation,
    });
    workers.push(recoveredWorker);
    await turn();
    socket.emit(hello);
    socket.dispatch(1, "READY", ready);
    await turn();
    assert.deepEqual(deletions, ["301"]);
    assert.deepEqual(store.commandCleanup.status(), {inFlight: 0, complete: 0, deleted: 1, skipped: 0});
    socket.dispatch(2, "MESSAGE_CREATE", makeMessage("302"));
    await turn();
    assert.equal(posts, 3, "A league change after part one prevents the next POST");
    assert.equal(store.delivery.get(api, bot, `market/${channel}/302`)?.state, "sent");
    assert.equal(store.delivery.get(api, bot, `market/${channel}/302/2`), null);
    assert.deepEqual(deletions, ["301"], "An incomplete response preserves the command");
    recovered.abort();
    await recoveredWorker;
  } finally {
    for (const active of controllers) active.abort();
    await Promise.allSettled(workers);
    globalThis.WebSocket = originalSocket;
    store.close();
  }
});

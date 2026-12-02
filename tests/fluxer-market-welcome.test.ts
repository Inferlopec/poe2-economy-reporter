import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MarketStore } from "../dist/market-data/store.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerRest } from "../dist/fluxer/rest.js";
import { MarketWelcome } from "../dist/fluxer/market-welcome.js";

const api = "https://fluxer.example/api";
const token = "test-token";
const guild = "100";
const channel = "101";
const bot = "102";
const originalId = "104";
const signal = new AbortController().signal;
const json = (body: unknown, status = 200) => Response.json(body, {status});

test("welcome publishes and pins once, edits in place after restart, and repairs unpin/deletion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "market-welcome-"));
  const filename = join(dir, "market.sqlite");
  let store = new MarketStore(filename);
  let remote: Record<string, unknown> | null = null;
  let posts = 0;
  let patches = 0;
  let pins = 0;
  let nextId = BigInt(originalId) - 1n;
  let deletedId: string | null = null;
  const rest = new FluxerRest(api, token, {fetch: async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === "/gateway/bot") return json({url: "wss://fluxer.example"});
    if (path === `/channels/${channel}` && init?.method === "GET")
      return json({id: channel, guild_id: guild, type: 0, permission_overwrites: []});
    if (path === `/channels/${channel}/messages` && init?.method === "POST") {
      posts++;
      const body = JSON.parse(String(init.body));
      remote = {id: String(++nextId), channel_id: channel, guild_id: guild,
        author: {id: bot, bot: true}, type: 0, timestamp: new Date().toISOString(), pinned: false,
        content: body.content ?? "", embeds: body.embeds ?? [], attachments: [],
        mentions: [], mention_roles: [], mention_everyone: false};
      return json(remote);
    }
    if (path.startsWith(`/channels/${channel}/messages/`) && init?.method === "GET") {
      if (!remote || path.endsWith(`/${deletedId}`)) return json({code: "UNKNOWN_MESSAGE"}, 404);
      return json(remote);
    }
    if (path.startsWith(`/channels/${channel}/messages/`) && init?.method === "PATCH") {
      patches++;
      const body = JSON.parse(String(init.body));
      remote = {...remote!, content: body.content ?? "", embeds: body.embeds ?? []};
      return json(remote);
    }
    if (path.startsWith(`/channels/${channel}/pins/`) && init?.method === "PUT") {
      pins++;
      remote = {...remote!, pinned: true};
      return new Response(null, {status: 204});
    }
    if (path === `/guilds/${guild}`) return json({id: guild, permissions: "66560"});
    if (path === `/guilds/${guild}/members/${bot}`) return json({user: {id: bot}, roles: []});
    if (path === `/channels/${channel}/messages` && url.searchParams.get("limit") === "50") return json([]);
    throw new Error(`unexpected mock route ${init?.method} ${path}`);
  }});
  const open = (chaseAvailable = true) => new MarketWelcome(
    new OwnedMessages(store.delivery, rest, bot, guild, channel), rest, chaseAvailable, () => {});
  const key = `market-welcome/${guild}/${channel}`;
  try {
    await open().reconcile(signal);
    assert.equal(posts, 1);
    assert.equal(pins, 1);
    assert.equal(remote && (remote as {pinned: boolean}).pinned, true);
    assert.equal(store.delivery.get(api, bot, key)?.retentionKind, null);
    assert.equal(store.delivery.get(api, bot, key)?.expiresAt, null);
    const later = Date.now() + 7 * 24 * 60 * 60_000;
    store.delivery.requestLeagueRollover(later);
    assert.deepEqual(store.delivery.retentionCandidates(api, bot, guild, channel, later, later), []);

    store.close();
    store = new MarketStore(filename);
    await open().reconcile(signal);
    assert.equal(posts, 1);
    assert.equal(patches, 0);
    assert.equal(pins, 1);

    await open(false).reconcile(signal);
    assert.equal(posts, 1);
    assert.equal(patches, 1);
    await open(false).reconcile(signal);
    assert.equal(patches, 1);

    remote = {...remote!, pinned: false};
    await open(false).reconcile(signal);
    assert.equal(pins, 2);

    deletedId = String((remote as {id: string}).id);
    await open(false).reconcile(signal);
    assert.equal(posts, 2);
    assert.equal(patches, 1);
    assert.equal(store.delivery.get(api, bot, key)?.state, "sent");
    assert.notEqual(store.delivery.get(api, bot, key)?.message, originalId);
    assert.equal(pins, 3);
    await open(false).reconcile(signal);
    assert.equal(posts, 2);
    assert.equal(pins, 3);
  } finally {
    store.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test("ambiguous welcome POST stays unknown until its journal marker is found, then pins without resending", async () => {
  const store = new MarketStore(":memory:");
  let posts = 0;
  let historyReads = 0;
  let pins = 0;
  let reveal = false;
  let accepted: Record<string, unknown> | undefined;
  let clock = Date.now();
  const rest = new FluxerRest(api, token, {
    now: () => clock, wait: async ms => { clock += ms; }, fetch: async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === `/channels/${channel}`) return json({id: channel, guild_id: guild, type: 0, permission_overwrites: []});
    if (path === `/channels/${channel}/messages` && init?.method === "POST") {
      posts++;
      const {embeds} = JSON.parse(String(init.body));
      accepted = {id: originalId, channel_id: channel, guild_id: guild, author: {id: bot, bot: true}, type: 0,
        timestamp: new Date(clock).toISOString(), pinned: false, content: "", embeds, attachments: [],
        mentions: [], mention_roles: [], mention_everyone: false};
      throw new TypeError("connection lost after POST");
    }
    if (path === `/channels/${channel}/messages` && url.searchParams.get("limit") === "50") {
      historyReads++;
      return json(reveal ? [accepted] : []);
    }
    if (path === `/channels/${channel}/messages/${originalId}`) return json(accepted);
    if (path === `/channels/${channel}/pins/${originalId}` && init?.method === "PUT") {
      pins++;
      return new Response(null, {status: 204});
    }
    throw new Error(`unexpected mock route ${init?.method} ${path}`);
  }});
  const welcome = () => new MarketWelcome(new OwnedMessages(store.delivery, rest, bot, guild, channel, null, () => clock),
    rest, false, () => {});
  const key = `market-welcome/${guild}/${channel}`;
  try {
    await welcome().reconcile(signal);
    assert.equal(store.delivery.get(api, bot, key)?.state, "unknown");
    clock += 60_000;
    await welcome().reconcile(signal);
    assert.equal(posts, 1);
    assert.equal(store.delivery.get(api, bot, key)?.state, "unknown");
    assert.equal(historyReads, 1);
    reveal = true;
    clock += 60_000;
    await welcome().reconcile(signal);
    assert.equal(posts, 1);
    assert.equal(pins, 1);
    assert.equal(store.delivery.get(api, bot, key)?.message, originalId);
  } finally { store.close(); }
});

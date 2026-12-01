import assert from "node:assert/strict";
import { test } from "node:test";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerRest, readMessage } from "../dist/fluxer/rest.js";
import { MarketStore } from "../dist/market-data/store.js";

const api = "https://fluxer.example/api";
const web = "https://fluxer.example";
const guild = "100";
const channel = "101";
const bot = "102";
const messageId = "104";
const signal = new AbortController().signal;
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const card = {embeds: [{title: "Chase", description: "Current status"}]};
const withChart = (filename: string) => ({embeds: [{title: "Chase", description: "Current status",
  image: {url: `attachment://${filename}`}}], files: [{filename, bytes: png}]});

function response(body: unknown, status = 200) { return Response.json(body, {status}); }

function remote(id: string, embeds: unknown[], content = "") {
  return {id, channel_id: channel, guild_id: guild, author: {id: bot, bot: true}, type: 0,
    content, timestamp: "2026-11-30T12:00:00.000Z", pinned: false, mention_everyone: false,
    mentions: [], mention_roles: [], embeds, attachments: []};
}

function payload(init: RequestInit) {
  const body = init.body;
  return JSON.parse(typeof body === "string" ? body : String((body as FormData).get("payload_json")));
}

test("status-only Chase edit preserves the authenticated inline PNG with the verified PATCH profile", async () => {
  const store = new MarketStore(":memory:");
  const attachmentId = "555";
  let current = remote(messageId, []);
  const calls: {method: string; body?: Record<string, any>}[] = [];
  const rest = new FluxerRest(api, "test-token", {fetch: async (url, init) => {
    const method = init!.method!;
    const path = new URL(String(url)).pathname;
    const body = init!.body === undefined ? undefined : payload(init!);
    calls.push({method, body});
    if (method === "POST") {
      const upload = (init!.body as FormData).get("files[0]") as File;
      assert.equal(upload.name, "initial.png");
      const [embed] = body!.embeds;
      current = remote(messageId, [{...embed, type: "rich", image: {
        url: `${web}/media/attachments/${channel}/${attachmentId}/initial.png`,
        content_type: "image/png", description: "Chase chart",
      }}], body!.content ?? "");
      return response(current);
    }
    if (method === "PATCH") {
      const [{image, title: changedTitle, footer}] = body!.embeds;
      assert.equal(changedTitle, "Chase status updated");
      assert.deepEqual(image, {url: `${web}/media/attachments/${channel}/${attachmentId}/initial.png`,
        description: "Chase chart"});
      assert.equal(Object.hasOwn(body!, "attachments"), false,
        "verified inline retention omits attachments instead of sending an explicit ID array");
      current = remote(messageId, [{title: changedTitle, type: "rich", image: {
        ...image, content_type: "image/png",
      }, footer}], body!.content ?? "");
      return response(current);
    }
    if (method === "GET") return response(current);
    throw Error(`Unexpected ${method} ${path}`);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel);
    await owned.send("chase/card/unique", withChart("initial.png"), Date.now() + 60_000, signal);
    const projection = await owned.presence("chase/card/unique", signal);
    assert.equal(projection.state, "present");
    const edited = await owned.edit("chase/card/unique", {embeds: [
      {title: "Chase status updated", description: "Same PNG"},
    ]}, signal, projection.message);
    assert.equal(edited.id, messageId);
    assert.equal((edited.embeds[0] as any).image.url,
      `${web}/media/attachments/${channel}/${attachmentId}/initial.png`);
    assert.equal(calls.filter(call => call.method === "PATCH").length, 1);
  } finally { store.close(); }
});

test("retained projection must match the owned message and contain an application inline PNG", async () => {
  const store = new MarketStore(":memory:");
  let current = remote(messageId, []);
  let patches = 0;
  const rest = new FluxerRest(api, "test-token", {fetch: async (_, init) => {
    if (init!.method === "POST") {
      const body = payload(init!);
      const [embed] = body.embeds;
      current = remote(messageId, [{...embed, type: "rich", image: {
        url: `${web}/media/attachments/${channel}/555/chart.png`, content_type: "image/png",
      }}], body.content ?? "");
    } else if (init!.method === "PATCH") patches++;
    return response(current);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel);
    await owned.send("chase/card/safe", withChart("chart.png"), Date.now() + 60_000, signal);
    const known = (await owned.presence("chase/card/safe", signal));
    assert.equal(known.state, "present");
    const outgoing = {embeds: [{title: "Updated"}]};
    const foreign = readMessage(remote("999", known.message.embeds), channel);
    await assert.rejects(owned.edit("chase/card/safe", outgoing, signal, foreign), /delivery_identity_mismatch/);
    const wrongAuthor = readMessage({...remote(messageId, known.message.embeds), author: {id: "999"}}, channel);
    await assert.rejects(owned.edit("chase/card/safe", outgoing, signal, wrongAuthor), /delivery_identity_mismatch/);
    const wrongMarker = readMessage(remote(messageId, [{title: "Different card"}]), channel);
    await assert.rejects(owned.edit("chase/card/safe", outgoing, signal, wrongMarker), /delivery_identity_mismatch/);
    const noApplicationImage = readMessage(remote(messageId, [{title: "No image",
      footer: (known.message.embeds[0] as any).footer}]), channel);
    await assert.rejects(owned.edit("chase/card/safe", outgoing, signal, noApplicationImage),
      /owned_message_has_no_application_inline_png/);
    assert.equal(patches, 0);
  } finally { store.close(); }
});

test("ordinary attachment replacement wire profile stays unchanged", async () => {
  const store = new MarketStore(":memory:");
  let current = remote(messageId, []);
  let patchPayload: Record<string, any> | undefined;
  const rest = new FluxerRest(api, "test-token", {fetch: async (_, init) => {
    if (init!.method === "POST") {
      const body = payload(init!);
      current = remote(messageId, body.embeds);
      return response(current);
    }
    if (init!.method === "PATCH") {
      patchPayload = payload(init!);
      const [embed] = patchPayload.embeds;
      current = remote(messageId, [{...embed, type: "rich", image: {
        url: `${web}/media/attachments/${channel}/556/replacement.png`, content_type: "image/png",
      }}]);
    }
    return response(current);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel);
    await owned.send("chase/card/replacement", withChart("initial.png"), Date.now() + 60_000, signal);
    await owned.edit("chase/card/replacement", withChart("replacement.png"), signal);
    assert.deepEqual(patchPayload!.attachments, [{id: 0, filename: "replacement.png",
      content_type: "image/png"}]);
  } finally { store.close(); }
});

test("discard removes only pending or confirmed deleted Chase delivery rows", async () => {
  const store = new MarketStore(":memory:");
  let failCreate = false;
  const rest = new FluxerRest(api, "test-token", {fetch: async (_, init) => {
    if (init!.method === "POST") {
      if (failCreate) throw Error("ambiguous create");
      const body = payload(init!);
      return response(remote(messageId, body.embeds, body.content ?? ""));
    }
    if (init!.method === "DELETE") return new Response(null, {status: 204});
    throw Error(`Unexpected ${init!.method}`);
  }});
  try {
    const owned = new OwnedMessages(store.delivery, rest, bot, guild, channel);
    assert.equal((await owned.send("chase/card/pending", card, Date.now() + 60_000, signal,
      () => false)).state, "pending");
    assert.equal(owned.discard("chase/card/pending"), true);
    assert.equal(owned.get("chase/card/pending"), null);
    assert.equal(owned.discard("chase/card/pending"), false);

    failCreate = true;
    await assert.rejects(owned.send("chase/card/ambiguous", card, Date.now() + 60_000, signal), /network_error/);
    assert.equal(owned.get("chase/card/ambiguous")?.state, "unknown");
    assert.equal(owned.discard("chase/card/ambiguous"), false);
    failCreate = false;

    await owned.send("chase/card/sent", card, Date.now() + 60_000, signal);
    assert.equal(owned.discard("chase/card/sent"), false);
    assert.equal(await owned.delete("chase/card/sent", signal), "deleted");
    assert.equal(owned.discard("chase/card/sent"), true);
    assert.equal(owned.get("chase/card/sent"), null);
    assert.equal(owned.discard("unknown"), false);
  } finally { store.close(); }
});

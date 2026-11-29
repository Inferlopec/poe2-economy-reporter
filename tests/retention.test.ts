import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { configure } from "../dist/config.js";
import { calendarDay, cleanup, remember, recoverReceipts, startRetention, validReceipt } from "../dist/retention.js";
import { cleanerClient, connectCleaner } from "../dist/retention-bot.js";
import { deliver, post } from "../dist/delivery.js";
import { emptyState } from "../dist/model.js";
import { stateSchema } from "../dist/validation.js";
const now = Date.UTC(2026, 0, 15, 9);
const server = "https://gryt.example";
const url = server + "/api/webhooks/id/token";
const config = configure({ retention: { enabled: true, days: 3 } }, {});
const receipt = (id, extra = {}) => ({ server, conversationId: "channel", messageId: id, sentAt: now - 3 * 86400000, ...extra });
async function temporary(fn) {
  const dir = await mkdtemp(join(tmpdir(), "poe-retention-"));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const entries = async dir => Promise.all((await readdir(join(dir,"retention-messages"))).map(async f => JSON.parse(await readFile(join(dir,"retention-messages", f), "utf8"))));
test("retention defaults, validation and old delivery state compatibility", () => {
  assert.deepEqual(configure({}, {}).retention, { enabled: false, days: 3 });
  for (const days of [0, -1, 1.2, Infinity, Number.MAX_SAFE_INTEGER, "3"])
    assert.throws(() => configure({retention: { days }}, {}));
  assert.throws(() => configure({retention: { enabled: "yes" }}, {}));
  assert.deepEqual(stateSchema(emptyState()), emptyState());
  assert.equal(validReceipt(receipt("x", {server: "https://host/secret"})), false);
});
test("once daily cleanup skips young and old-server messages and continues after absent entries", async () => temporary(async dir => {
  await Promise.all([
    remember(dir, receipt("absent")), remember(dir, receipt("expired")),
    remember(dir, receipt("young", {sentAt: now - 3 * 86400000 + 1})),
    remember(dir, receipt("old-server", {server: "https://old.example"})),
  ]);
  const deleted = [];
  const bot = {ready: () => true, stop: async () => {}, delete: async r => { deleted.push(r.messageId); return r.messageId === "absent" ? "absent" : "deleted"; }};
  await cleanup(dir, server, config, now, bot);
  assert.deepEqual(deleted.sort(), ["absent", "expired"]);
  const data = await entries(dir);
  assert.equal(data.find(r=>r.messageId === "absent").status, "absent");
  await cleanup(dir, server, config, now + 1, bot);
  assert.equal(deleted.length, 2);
  await cleanup(dir, server, config, now + 86400000, bot);
  assert.equal(deleted.at(-1), "young");
  assert.equal((await entries(dir)).find(r=>r.messageId === "old-server").status, "pending");
}));
test("waiting for approval does not consume today's pass; disabled cleanup does nothing", async () => temporary(async dir => {
  const bot = {ready: () => false, stop: async () => {}, delete: async () => {throw Error("unexpected")}};
  await cleanup(dir, server, config, now, bot);
  await cleanup(dir, server, configure({},{}), now, {...bot, ready:()=>true});
  assert.deepEqual(await readdir(dir), []);
  await remember(dir, receipt("x"));
  await cleanup(dir, server, config, now, {...bot, ready:()=>true, delete:async()=>"deleted"});
  assert.equal((await entries(dir))[0].status, "deleted");
}));
test("interrupted cleanup resumes the same day and skips persisted deletions", async () => temporary(async dir => {
  await remember(dir, receipt("first"));
  await remember(dir, receipt("second"));
  const attempted = [];
  const bot = { ready: () => true, stop: async () => {}, delete: async r => {
    attempted.push(r.messageId);
    if (attempted.length === 2) throw Error("rate limit or timeout");
    return "deleted";
  }};
  await assert.rejects(cleanup(dir, server, config, now, bot), /rate limit or timeout/);
  const [deleted, pending] = attempted;
  await remember(dir, receipt(deleted)); // Receipt recovery preserves terminal status.
  assert.equal((await entries(dir)).find(r => r.messageId === deleted).status, "deleted");
  assert.equal((await entries(dir)).find(r => r.messageId === pending).status, "pending");
  await cleanup(dir, server, config, now + 1000, bot);
  await cleanup(dir, server, config, now + 2000, bot);
  assert.deepEqual(attempted, [deleted, pending, pending]);
  assert.ok((await entries(dir)).every(r => r.status === "deleted"));
}));
test("today's legacy attempt marker leaves pending receipts eligible", async () => temporary(async dir => {
  await remember(dir, receipt("deleted"));
  const bot = { ready: () => true, stop: async () => {}, delete: async () => "deleted" };
  await cleanup(dir, server, config, now, bot);
  const file = (await readdir(dir)).find(name => name.startsWith("retention-day-"));
  const day = calendarDay(now, config.timezone);
  await writeFile(join(dir, file), JSON.stringify({ day }));
  await remember(dir, receipt("pending"));
  const calls = [];
  await cleanup(dir, server, config, now, {...bot, delete: async r => { calls.push(r.messageId); return "absent"; }});
  assert.deepEqual(calls, ["pending"]);
  assert.deepEqual(JSON.parse(await readFile(join(dir, file), "utf8")), { day, completed: true });
}));
test("corrupt receipt is preserved while other messages are cleaned", async () => temporary(async dir => {
  await remember(dir, receipt("bad"));
  const path = join(dir,"retention-messages",(await readdir(join(dir,"retention-messages")))[0]);
  await writeFile(path, "{broken");
  await remember(dir, receipt("good"));
  const calls = [];
  await cleanup(dir,server,config,now,{ready:()=>true,stop:async()=>{},delete:async r=>{calls.push(r.messageId);return "deleted";}});
  assert.deepEqual(calls,["good"]);
  assert.equal(await readFile(path,"utf8"),"{broken");
}));
test("automatic successful sends retain receipts; unknown and legacy responses cannot invent them", async () => {
  const part = {payload:{text:"report"}, status:"pending"};
  const saves = [];
  await deliver(part,url,async()=>{saves.push(structuredClone(part));},now,async()=>Response.json({message_id:"published",conversation_id:"channel"}));
  assert.equal(part.status,"sent");
  assert.equal(part.receipt.server,server);
  assert.equal(part.receipt.messageId,"published");
  assert.equal(saves[0].status,"sending");
  const unknown = await post(url,{text:"x"},async()=>Response.json({}, {status:500}));
  assert.equal(unknown.kind,"unknown");
  const legacy = await post(url,{text:"x"},async()=>Response.json({message_id:"old"}));
  assert.equal(legacy.kind,"sent");
  assert.equal(legacy.receipt,undefined);
});
class FakeBot extends EventEmitter {
  socket = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect() { this.connected = false; },
  });
  permissions = ["read_messages","manage_messages"];
  closed = false;
  behavior = () => {};
  async start() { return new Promise(()=>{}); }
  async stop() { this.closed = true; this.socket.disconnect(); }
  async delete(channel,id) { return this.behavior(channel,id); }
}
test("bot startup does not await approval and emission alone is not deletion acknowledgement", async () => {
  const bot = new FakeBot();
  const client = cleanerClient(bot);
  assert.equal(client.ready(),false);
  bot.emit("waiting","approval");
  bot.emit("ready",{});
  assert.equal(client.ready(),true);
  let done = false;
  const deletion = client.delete(receipt("x")).then(r=>{done=true;return r;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  bot.socket.emit("chat:deleted",{conversation_id:"other",message_id:"x"});
  assert.equal(done,false);
  bot.socket.emit("chat:deleted",{conversation_id:"channel",message_id:"x"});
  assert.equal(await deletion,"deleted");
  await client.stop();
});
test("exact missing message is terminal; other errors close session and never count as absent", async () => {
  for (const error of ["Message not found", "No such conversation", {error:"forbidden"}, {error:"rate_limited"}]) {
    const bot = new FakeBot();
    bot.behavior=()=>queueMicrotask(()=>bot.socket.emit("chat:error",error));
    const client = cleanerClient(bot); bot.emit("ready",{});
    if(error === "Message not found") assert.equal(await client.delete(receipt("x")),"absent");
    else {
      await assert.rejects(client.delete(receipt("x")));
      assert.equal(client.ready(), false);
      await assert.rejects(client.delete(receipt("next")));
    }
    await client.stop();
  }
});
test("disconnect invalidates old session before a late error can be attributed to another message", async () => {
  const bot = new FakeBot(), client = cleanerClient(bot); bot.emit("ready",{});
  const deletion=client.delete(receipt("x"));
  bot.emit("disconnected","network");
  await assert.rejects(deletion);
  bot.socket.emit("chat:error","Message not found");
  assert.equal(client.ready(),false);
  await assert.rejects(client.delete(receipt("next")));
  await client.stop();
});
test("disabled retention starts no identity, journal or connection", async () => temporary(async dir => {
  await startRetention(configure({},{}),url,dir,emptyState()).stop();
  assert.deepEqual(await readdir(dir),[]);
}));

test("hung SDK delete still times out and leaves no acknowledgement listeners", async () => {
  const bot = new FakeBot(), client = cleanerClient(bot, 5);
  bot.behavior = () => new Promise(() => {});
  bot.emit("ready", {});
  await assert.rejects(client.delete(receipt("x")), /timeout/);
  assert.equal(client.ready(), false);
  assert.equal(bot.socket.listenerCount("chat:deleted"), 0);
  assert.equal(bot.socket.listenerCount("chat:error"), 0);
  await assert.rejects(client.delete(receipt("next")));
  await client.stop();
});
test("silent startup expires, explicit approval can wait, and SDK start rejection is surfaced", async () => {
  const bot = new FakeBot();
  const client = cleanerClient(bot, 10, 0);
  assert.match(client.status().message, /join timed out/);
  await client.stop();

  const awaiting = new FakeBot();
  const approval = cleanerClient(awaiting, 10, 0);
  awaiting.emit("waiting");
  assert.equal(approval.status(), "approval");
  awaiting.emit("ready");
  awaiting.permissions = ["read_messages"];
  assert.equal(approval.status(), "permissions");
  awaiting.permissions.push("manage_messages");
  assert.equal(approval.status(), "ready");
  await approval.stop();

  const rejecting = new FakeBot();
  rejecting.start = async () => { throw Error("internal SDK details"); };
  const failed = cleanerClient(rejecting);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(failed.status().message, /SDK start failed/);
  await failed.stop();
});
async function waitFor(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await delay(5);
  }
  assert.fail("Retention did not reach the expected state");
}
test("idle disconnect replaces the SDK instance even if SDK stop hangs", async () => temporary(async dir => {
  const bots = [];
  const cleaner = startRetention(config, url, dir, emptyState(), {
    intervalMs: 10,
    connect: async (origin, dataDir) => {
      assert.equal(origin, server);
      assert.equal(dataDir, dir);
      const bot = new FakeBot();
      bots.push(bot);
      if (bots.length === 1) bot.stop = () => new Promise(() => {});
      const client = cleanerClient(bot, 5);
      bot.emit("ready");
      return client;
    },
  });
  try {
    await waitFor(async () => (await readdir(dir)).some(name => /^retention-day-.*\.json$/.test(name)));
    const first = bots[0];
    first.emit("disconnected", "transport close");
    // SDK 0.3.1 supplies channels after rejoining, with no second ready event.
    first.emit("channels", []);
    await waitFor(() => bots.length === 2);
    assert.equal(first.socket.connected, false);
    assert.equal(bots[1].socket.connected, true);
  } finally {
    await cleaner.stop();
  }
  assert.equal(bots[1].closed, true);
}));
test("scheduled cleanup resumes after losing an in-flight delete acknowledgement", async () => temporary(async dir => {
  await remember(dir, receipt("retry"));
  let connections = 0;
  let deletions = 0;
  const cleaner = startRetention(config, url, dir, emptyState(), {
    intervalMs: 10,
    connect: async () => {
      const bot = new FakeBot();
      const connection = ++connections;
      bot.behavior = () => {
        deletions++;
        if (connection === 1) bot.emit("disconnected", "transport close");
        else bot.socket.emit("chat:error", "Message not found");
      };
      const client = cleanerClient(bot);
      bot.emit("ready");
      return client;
    },
  });
  try {
    await waitFor(async () => (await readdir(dir)).some(name => /^retention-day-.*\.json$/.test(name)));
    assert.equal((await entries(dir))[0].status, "absent");
    assert.equal(connections, 2);
    assert.equal(deletions, 2);
  } finally {
    await cleaner.stop();
  }
}));
test("corrupt identity is preserved without connecting or generating a replacement", async () => temporary(async dir => {
  const path = join(dir, "gryt-retention-identity.json");
  await writeFile(path, "{broken");
  await assert.rejects(connectCleaner(server, dir));
  assert.equal(await readFile(path, "utf8"), "{broken");
}));
test("receipt recovery covers reports and alerts, preserves state, and ignores unknown/legacy parts", async () => temporary(async dir => {
  const state = emptyState();
  state.reports.push({day:"2026-01-15",league:"L",epoch:"e",expires:now,parts:[
    {status:"sent",messageId:"report",payload:{text:"report"},receipt:receipt("report")},
    {status:"sent",messageId:"legacy",payload:{text:"legacy"}},
    {status:"unknown",payload:{text:"unknown"},receipt:receipt("unknown")},
  ]});
  state.alerts.push({day:"2026-01-15",expires:now,signals:[],part:{status:"sent",messageId:"alert",payload:{text:"alert"},receipt:receipt("alert")}});
  const before = JSON.stringify(state);
  await recoverReceipts(dir,stateSchema(JSON.parse(before)));
  assert.deepEqual((await entries(dir)).map(r=>r.messageId).sort(),["alert","report"]);
  assert.equal(JSON.stringify(state),before);
}));
test("concurrent manual receipts are independent and contain no webhook token", async () => temporary(async dir => {
  await Promise.all(Array.from({length:20},(_,i)=>remember(dir,receipt(`manual-${i}`))));
  assert.equal((await entries(dir)).length,20);
  assert.ok(!(JSON.stringify(await entries(dir))).includes("token"));
}));

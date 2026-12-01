import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildChaseCard } from "../dist/chase/presentation.js";
import { fluxerConfig, object, snowflake } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { canReadHistory } from "../dist/fluxer/permissions.js";
import { FluxerError, FluxerRest, fluxerFailure } from "../dist/fluxer/rest.js";
import { DeliveryRetention } from "../dist/fluxer/retention.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands } from "../dist/market-commands/commands.js";
import { marketConfig } from "../dist/market-data/config.js";
import { MarketStore } from "../dist/market-data/store.js";
import { HOUR } from "../dist/model.js";
import { sample, seedMarketCommandExample } from "../tests/fixtures/market-command-example.mjs";

const chaseKey = "chase/card/attachment-retention-probe";
const replacements = 100;
const log = record => console.log(JSON.stringify({ at: new Date().toISOString(), ...record }));
const chaseFilename = step => `m9-chase-${String(step).padStart(3, "0")}.png`;
const marketFilename = "m9-market.png";

function renameChart(message, filename) {
  const [file] = message.files ?? [];
  const [embed, ...other] = message.embeds ?? [];
  assert.ok(message.files?.length === 1 && embed?.image?.url === `attachment://${file.filename}`);
  return { ...message, files: [{ ...file, filename }], embeds: [
    { ...embed, image: { ...embed.image, url: `attachment://${filename}` } }, ...other,
  ] };
}

async function attachment(message, outgoing, channel, signal, verifyBytes) {
  const [file] = outgoing.files;
  const image = object(object(message.embeds[0]).image);
  assert.equal(image.content_type, "image/png");
  const url = new URL(image.url);
  const [prefix, imageChannel, id, filename] = url.pathname.split("/").slice(-4);
  assert.ok(url.protocol === "https:" && !url.username && !url.password &&
    prefix === "attachments" && imageChannel === channel && snowflake(id) && filename === file.filename);
  assert.ok(message.attachments.every(entry => entry.id === id));
  if (verifyBytes) {
    const response = await fetch(url, { signal, redirect: "error" });
    assert.ok(response.ok && response.headers.get("content-type")?.split(";")[0] === "image/png");
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(file.bytes), "Unexpected latest chart bytes");
  }
  log({ event: "attachment", message: message.id, attachment: id,
    objectKey: `attachments/${channel}/${id}/${filename}`, bytes: file.bytes.length,
    sha256: createHash("sha256").update(file.bytes).digest("hex") });
  return id;
}

function probeCharts(settings, at, channel) {
  const store = new MarketStore(":memory:");
  try {
    const league = seedMarketCommandExample(store, at);
    const analytics = new MarketAnalytics(store, settings);
    const options = { ...settings.daily, analytics: settings.analytics };
    const itemKey = JSON.stringify(["exchange", "Runes", "affordable-rune", null, null]);
    const entry = { id: "attachment-probe", generation: league.generation, itemKey,
      addedAt: at, baseline: 0.02, quote: "divine" };
    const [market] = new MarketCommands(analytics, options)
      .run("history", "Affordable Rune", { user: "1", channel, now: at });
    const charts = [];
    for (let step = 0; step <= replacements; step++) {
      const now = at + step * HOUR;
      if (step) sample(store, league, "Runes", "exchange", now, [
        { id: "affordable-rune", name: "Affordable Rune", price: 0.02 + step / 1000, activity: 3 },
      ]);
      const item = analytics.item(itemKey, now);
      charts.push(renameChart(buildChaseCard(entry, item, item.range7d, now, options), chaseFilename(step)));
    }
    return { chase: charts, market: renameChart(market, marketFilename) };
  } finally { store.close(); }
}

async function main() {
  const [phase, dir, extra] = process.argv.slice(2);
  assert.ok(dir && !extra && ["seed", "replace", "delete"].includes(phase),
    "Usage: fluxer-attachment-retention.mjs seed|replace|delete <private-run-directory>");
  const config = fluxerConfig();
  const channel = process.env.FLUXER_M9_TEST_CHANNEL_ID;
  assert.ok(channel && channel === config.channel, "Use the same disposable channel for both M9 and Market");
  const signal = AbortSignal.timeout(30 * 60_000);
  const rest = new FluxerRest(config.apiURL, config.token);
  const [bot, { data }, { version }] = await Promise.all([
    rest.botId(signal), rest.request("GET", `/channels/${channel}`, signal, { channel }), rest.gateway(signal),
  ]);
  assert.equal(object(data).id, channel);
  assert.equal(object(data).guild_id, config.guild);
  assert.equal(object(data).type, 0);
  assert.ok(version && await canReadHistory(rest, config.guild, channel, bot, signal), "Version and history access required");
  const scope = { instance: config.apiURL, guild: config.guild, channel, bot, version };
  const statePath = join(dir, "run.json");
  if (phase === "seed") {
    const at = Date.now();
    try { await writeFile(statePath, JSON.stringify({ scope, at }), { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const state = JSON.parse(await readFile(statePath, "utf8"));
  assert.deepEqual(scope, state.scope, "Instance, version or destination changed");
  log({ event: "phase", phase, ...scope });

  const settings = marketConfig();
  const store = new MarketStore(join(dir, "probe.sqlite"), false, settings.retention);
  const owned = new OwnedMessages(store.delivery, rest, bot, config.guild, channel);
  const marketKey = `market/${channel}/${BigInt(state.at) << 22n}`;
  const present = async key => {
    const result = await owned.presence(key, signal);
    assert.equal(result.state, "present");
    return result.message;
  };
  try {
    if (phase === "delete") {
      const cleanupPath = join(dir, "cleanup.json");
      try {
        const market = owned.get(marketKey);
        const chase = owned.get(chaseKey);
        if (market?.message && market.deliveredAt !== null && chase?.message) {
          await writeFile(cleanupPath, JSON.stringify({
            market: market.message, chase: chase.message, due: market.deliveredAt + settings.retention.marketHours * HOUR,
          }), { flag: "wx", mode: 0o600 });
        }
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const cleanup = JSON.parse(await readFile(cleanupPath, "utf8"));
      assert.ok(snowflake(cleanup.market) && snowflake(cleanup.chase) && Number.isSafeInteger(cleanup.due));
      const market = owned.get(marketKey);
      if (market?.state === "sent") {
        const retryAt = market.retentionCheckedAt === null ? 0
          : market.retentionCheckedAt + settings.retention.cleanupIntervalMinutes * 60_000;
        const now = Math.max(Date.now(), cleanup.due, retryAt);
        const retention = new DeliveryRetention(store.delivery, rest, config.guild, settings.retention, log, () => now);
        const result = await retention.step(signal);
        assert.equal(result.deleted, 1, "Market TTL cleanup did not confirm deletion");
      }
      const absent = async message => {
        await assert.rejects(() => rest.request("GET", `/channels/${channel}/messages/${message}`, signal, { channel }),
          error => error instanceof FluxerError && error.status === 404 && error.code === "UNKNOWN_MESSAGE");
      };
      await absent(cleanup.market);
      log({ event: "deleted", route: "market_retention", message: cleanup.market });
      assert.equal(await owned.delete(chaseKey, signal), "deleted");
      await absent(cleanup.chase);
      log({ event: "deleted", route: "chase_message", message: cleanup.chase });
      return;
    }

    const charts = probeCharts(settings, state.at, channel);
    if (phase === "seed") {
      for (const [key, chart] of [[chaseKey, charts.chase[0]], [marketKey, charts.market]]) {
        if (owned.get(key)?.state === "unknown") await owned.reconcile(signal);
        const row = await owned.send(key, chart, Date.now() + HOUR, signal);
        assert.equal(row.state, "sent", "Wait a minute and rerun seed to reconcile an ambiguous send");
        await attachment(await present(key), chart, channel, signal, true);
      }
      return;
    }

    const initial = await present(chaseKey);
    const currentURL = new URL(object(object(initial.embeds[0]).image).url);
    const match = /\/m9-chase-(\d{3})\.png$/.exec(currentURL.pathname);
    const currentStep = Number(match?.[1]);
    assert.ok(Number.isInteger(currentStep) && currentStep <= replacements, "Unexpected current Chase attachment");
    const attachmentIds = new Set([await attachment(initial, charts.chase[currentStep], channel, signal, true)]);
    for (let step = currentStep + 1; step <= replacements; step++) {
      const chart = charts.chase[step];
      const remote = await owned.edit(chaseKey, chart, signal);
      assert.equal(remote.id, initial.id);
      const id = await attachment(remote, chart, channel, signal, step === replacements);
      assert.ok(!attachmentIds.has(id), "Fluxer reused an earlier attachment ID");
      attachmentIds.add(id);
    }
    const latest = await present(chaseKey);
    assert.equal(latest.id, initial.id);
    assert.equal(await attachment(latest, charts.chase[replacements], channel, signal, true), [...attachmentIds].at(-1));
  } finally { store.close(); }
}

try { await main(); }
catch (error) {
  console.error(JSON.stringify({ event: "failed", reason: fluxerFailure(error), detail: error.message }));
  process.exitCode = 1;
}

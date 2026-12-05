import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildChaseCard } from "../dist/chase/presentation.js";
import { ChaseService } from "../dist/chase/service.js";
import { chaseIndexSlot } from "../dist/chase/store.js";
import { chaseChannel, fluxerConfig, object, snowflake } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { messageLink } from "../dist/fluxer/message.js";
import { canReadHistory } from "../dist/fluxer/permissions.js";
import { FluxerRest, fluxerFailure } from "../dist/fluxer/rest.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands } from "../dist/market-commands/commands.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { MarketStore } from "../dist/market-data/store.js";
import { HOUR } from "../dist/shared.js";
import { poll, sample, seedMarketCommandExample } from "../tests/fixtures/market-command-example.mjs";

async function smoke() {
  const keep = process.argv[2] === "--keep";
  if (process.argv.length !== (keep ? 3 : 2)) throw Error("Usage: fluxer-chase-smoke.mjs [--keep]");
  const config = fluxerConfig();
  const channel = chaseChannel();
  assert.ok(channel && channel === process.env.FLUXER_TEST_CHANNEL_ID,
    "Set FLUXER_TEST_CHANNEL_ID and FLUXER_CHASE_CHANNEL_ID to the same disposable channel");

  const rest = new FluxerRest(config.apiURL, config.token);
  const signal = AbortSignal.timeout(90_000);
  const [bot, lookup] = await Promise.all([
    rest.botId(signal), rest.request("GET", `/channels/${channel}`, signal, {channel}),
  ]);
  assert.equal(object(lookup.data).guild_id, config.guild);
  assert.equal(object(lookup.data).type, 0);
  assert.ok(await canReadHistory(rest, config.guild, channel, bot, signal), "The bot needs history access");
  const dir = await mkdtemp(join(tmpdir(), "reporter-chase-smoke-"));
  const path = join(dir, "market.sqlite");
  const store = new MarketStore(path);
  const owned = new OwnedMessages(store.delivery, rest, bot, config.guild, channel);
  const keys = new Set();
  const sampleItem = {id: "affordable-rune", name: "Affordable Rune", price: 0.02, activity: 3};
  let now = Date.now() - 4 * HOUR;
  const link = id => messageLink(config.webURL, config.guild, channel, id);
  let preserve = false;
  try {
    const league = seedMarketCommandExample(store, now);
    const settings = marketConfig();
    const options = {...settings.daily, analytics: settings.analytics};
    const analytics = new MarketAnalytics(store, settings);
    const chase = new ChaseService(store, analytics, {...options, ...settings.chase},
      {instance: config.apiURL, guild: config.guild, channel, webURL: config.webURL},
      async () => owned, entry => console.log(JSON.stringify(entry)), () => now);
    const market = new MarketCommands(analytics, options, chase);
    const run = text => market.run("chase", text, {user: "1", channel: config.channel, now})[0];
    const step = async () => {
      chase.collected(marketHour(now));
      const needsRetry = await chase.refresh(signal);
      for (const slot of [chaseIndexSlot, ...store.chase.list().map(entry => entry.id)]) {
        const key = store.chase.projection(slot)?.key;
        if (key) keys.add(key);
      }
      assert.equal(needsRetry, false, "Chase projection should settle in this pass");
    };
    const present = async key => {
      const result = await owned.presence(key, signal);
      assert.equal(result.state, "present");
      assert.equal(result.message.mentions.length + result.message.mentionRoles.length, 0);
      assert.equal(result.message.mentionEveryone, false);
      return result.message;
    };
    const image = async (card, expected) => {
      assert.equal(card.embeds[0].image, undefined);
      assert.equal(card.attachments.length, 1);
      const [attachment] = card.attachments;
      assert.equal(attachment.contentType, "image/png");
      const { data } = await rest.request("GET", `/channels/${channel}/messages/${card.id}`, signal, {channel});
      assert.equal(data.author.id, bot);
      const raw = data.attachments.find(file => file.id === attachment.id);
      const url = new URL(raw.url);
      const [imageChannel, id, filename] = url.pathname.split("/").slice(-3);
      assert.ok(url.protocol === "https:" && imageChannel === channel && id === attachment.id &&
        snowflake(id) && filename === attachment.filename);
      const response = await fetch(url, {redirect: "error", signal});
      assert.ok(response.ok && response.headers.get("content-type")?.split(";")[0] === "image/png");
      assert.ok(Buffer.from(await response.arrayBuffer()).equals(expected.bytes));
      return id;
    };
    await step();
    const indexKey = store.chase.projection(chaseIndexSlot).key;
    const empty = await present(indexKey);
    assert.equal(empty.pinned, true);
    assert.equal(empty.embeds[0].title, "Chase Items · 0/10");
    assert.match(empty.embeds[0].description, /!poe chase add.*!poe chase remove.*!poe chase list/);

    assert.match(run("add Affordable Rune").content, /Now tracking/);
    await step();
    const [entry] = store.chase.list();
    const cardKey = store.chase.projection(entry.id).key;
    const first = await present(cardKey);
    const render = () => {
      const item = analytics.item(entry.itemKey, now);
      return buildChaseCard(entry, item, item.displayRange7d, now, options);
    };
    const firstId = await image(first, render().files[0]);
    const index = await present(indexKey);
    assert.equal(index.id, empty.id);
    assert.ok(index.pinned && index.embeds[0].description.includes(`[Affordable Rune](${link(first.id)})`));
    assert.match(index.embeds[0].description, /\*\*8 Ex\*\* · /);
    const indexList = run("list");
    assert.equal(indexList.embeds[0].url, link(index.id));
    assert.match(run("add Affordable Rune").content, /Already tracking/);

    now += HOUR;
    sample(store, league, "Runes", "exchange", now, [{...sampleItem, activity: 4}]);
    await step();
    const second = await present(cardKey);
    assert.equal(second.id, first.id);
    const expected = render();
    const updatedId = await image(second, expected.files[0]);
    assert.notEqual(updatedId, firstId);
    const embed = second.embeds[0];
    assert.equal(embed.type, "rich");
    assert.equal(embed.title, expected.embeds[0].title);
    assert.equal(embed.description, expected.embeds[0].description);
    assert.deepEqual((embed.fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})),
      (expected.embeds[0].fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})));

    now += HOUR;
    store.recordOverview(league, poll("Runes", "exchange", now, "unavailable"));
    await step();
    const degraded = await present(cardKey);
    assert.equal(degraded.id, first.id);
    assert.equal(await image(degraded, expected.files[0]), updatedId);
    assert.match(degraded.embeds[0].description, /Source unavailable/);
    assert.match((await present(indexKey)).embeds[0].description, /Source unavailable/);

    now += HOUR;
    sample(store, league, "Runes", "exchange", now, [{...sampleItem, price: 0.025}]);
    await step();
    const resumed = await present(cardKey);
    assert.equal(resumed.id, first.id);
    const png = render().files[0];
    const resumedId = await image(resumed, png);
    assert.notEqual(resumedId, updatedId);
    assert.match(resumed.embeds[0].description, /Tracking active/);

    const crossing = {id: "quote-switch-core", name: "Quote Switch Core", price: 200};
    sample(store, league, "SoulCores", "exchange", now - HOUR, [crossing], "exalted", {});
    sample(store, league, "SoulCores", "exchange", now, [{...crossing, price: 210}], "exalted", {});
    assert.match(run(`add ${crossing.name}`).content, /Now tracking/);
    await step();
    const crossingEntry = store.chase.list().find(row => row.itemKey.includes(crossing.id));
    const crossingKey = store.chase.projection(crossingEntry.id).key;
    const beforeSwitch = await present(crossingKey);
    assert.match(beforeSwitch.embeds[0].description, /### 210 Ex/);
    assert.equal(beforeSwitch.attachments.length, 1);
    now += HOUR;
    sample(store, league, "SoulCores", "exchange", now, [{...crossing, price: 1.2}]);
    await step();
    const afterSwitch = await present(crossingKey);
    assert.equal(afterSwitch.id, beforeSwitch.id);
    assert.match(afterSwitch.embeds[0].description, /### 1\.2 Div/);
    assert.match(afterSwitch.embeds[0].description, /7d history: N\/A/);
    assert.equal(afterSwitch.attachments.length, 0);
    assert.match(run(`remove ${crossing.name}`).content, /Stopped tracking/);
    await step();

    const result = { check: "chase_round_trip", version: lookup.version, index: link(index.id), card: link(resumed.id),
      message: resumed.id, attachments: [firstId, updatedId, resumedId],
      removedOnSwitch: beforeSwitch.attachments[0].id, fields: resumed.embeds[0].fields?.length ?? 0,
      bytes: png.bytes.byteLength, kept: keep };
    if (keep) {
      const chartPath = join(dir, png.filename);
      await writeFile(chartPath, png.bytes);
      result.png = chartPath;
      preserve = true;
    } else {
      assert.match(run("remove Affordable Rune").content, /Stopped tracking/);
      await step();
      assert.equal(owned.get(cardKey), null);
      assert.equal((await present(indexKey)).embeds[0].title, "Chase Items · 0/10");
    }
    console.log(JSON.stringify(result));
  } finally {
    if (!preserve) {
      for (const key of keys) {
        try {
          const row = owned.get(key);
          if (row?.state === "unknown" ||
            (row?.state === "sent" && await owned.delete(key, AbortSignal.timeout(20_000)) !== "deleted")) preserve = true;
        } catch { preserve = true; }
      }
    }
    store.close();
    if (preserve) console.log(JSON.stringify({check: "chase_probe_journal", path, kept: keep}));
    else await rm(dir, {recursive: true, force: true});
  }
}

smoke().catch(error => {
  console.error(JSON.stringify({check: "chase_smoke", status: "failed",
    reason: error?.code === "ERR_ASSERTION" ? error.message : fluxerFailure(error)}));
  process.exitCode = 1;
});

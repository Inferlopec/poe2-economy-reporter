import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fluxerConfig, object, snowflake } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { messageLink } from "../dist/fluxer/message.js";
import { canReadHistory } from "../dist/fluxer/permissions.js";
import { FluxerRest, fluxerFailure, readMessage } from "../dist/fluxer/rest.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands } from "../dist/market-commands/commands.js";
import { marketConfig } from "../dist/market-data/config.js";
import { MarketStore } from "../dist/market-data/store.js";
import { seedMarketCommandExample } from "../tests/fixtures/market-command-example.mjs";

async function smoke() {
  const mode = process.argv[2];
  if (process.argv.length > 3 || (mode !== undefined && mode !== "--keep" && mode !== "--render-only"))
    throw Error("Usage: fluxer-market-smoke.mjs [--keep|--render-only]");
  const config = mode === "--render-only" ? null : fluxerConfig();
  const channel = process.env.FLUXER_TEST_CHANNEL_ID;
  if (config && (!snowflake(channel) || channel !== config.channel))
    throw Error("Set FLUXER_TEST_CHANNEL_ID and FLUXER_MARKET_CHANNEL_ID to the same disposable channel");

  const now = Date.now();
  const dir = await mkdtemp(join(tmpdir(), "reporter-market-smoke-"));
  const path = join(dir, "market.sqlite");
  const store = new MarketStore(path);
  const key = "market/smoke/item-chart";
  let preserve = false;
  let owned;
  try {
    seedMarketCommandExample(store, now);
    const settings = marketConfig();
    const commands = new MarketCommands(new MarketAnalytics(store, settings),
      { ...settings.daily, analytics: settings.analytics });
    const [sample] = commands.run("history", "Affordable Rune 7d", { user: "1", channel: channel ?? "2", now });
    const [file] = sample.files;
    const [expected] = sample.embeds;
    const png = join(dir, file.filename);
    await writeFile(png, file.bytes);
    if (!config) {
      preserve = true;
      console.log(JSON.stringify({check: "market_chart_render", png, bytes: file.bytes.byteLength}));
      return;
    }

    const rest = new FluxerRest(config.apiURL, config.token);
    const signal = AbortSignal.timeout(60_000);
    const scope = {channel};
    const [bot, gateway, lookup] = await Promise.all([
      rest.botId(signal), rest.gateway(signal), rest.request("GET", `/channels/${channel}`, signal, scope),
    ]);
    assert.ok(object(lookup.data).guild_id === config.guild && object(lookup.data).type === 0,
      "The configured test channel must belong to the configured community and be text-enabled");
    assert.ok(await canReadHistory(rest, config.guild, channel, bot, signal), "The bot needs history access");
    owned = new OwnedMessages(store.delivery, rest, bot, config.guild, channel);
    const row = await owned.send(key, sample, now + 60_000, signal);
    assert.equal(row.state, "sent");
    const result = await rest.request("GET", `/channels/${channel}/messages/${row.message}`, signal, scope);
    const remote = readMessage(result.data, channel);
    const actual = object(remote.embeds[0]);
    assert.equal(remote.embeds.length, 1);
    assert.equal(remote.mentions.length + remote.mentionRoles.length, 0);
    assert.equal(remote.mentionEveryone, false);
    assert.equal(actual.type, "rich");
    assert.equal(actual.title, expected.title);
    assert.equal(actual.description, expected.description);
    assert.deepEqual((actual.fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})),
      (expected.fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})));
    const imageURL = new URL(object(actual.image).url);
    const [imageChannel, imageId, filename] = imageURL.pathname.split("/").slice(-3);
    assert.ok(imageURL.protocol === "https:" && !imageURL.username && !imageURL.password &&
      imageChannel === channel && snowflake(imageId) && filename === file.filename, "Unexpected embedded PNG URL");
    const media = await fetch(imageURL, {redirect: "error", signal});
    assert.ok(media.ok && media.headers.get("content-type")?.split(";")[0] === "image/png", "PNG was not served");
    assert.ok(Buffer.from(await media.arrayBuffer()).equals(file.bytes), "Served PNG differs from the original");
    preserve = mode === "--keep";
    console.log(JSON.stringify({check: "market_png_round_trip", version: gateway.version, statusCode: result.status,
      bytes: file.bytes.byteLength, png: preserve ? png : undefined,
      link: messageLink(config.webURL, config.guild, channel, remote.id)}));
  } finally {
    if (owned && !preserve) {
      try {
        const state = owned.get(key)?.state;
        preserve = state === "unknown" ||
          (state === "sent" && await owned.delete(key, AbortSignal.timeout(30_000)) !== "deleted");
      } catch {
        preserve = true;
      }
    }
    store.close();
    if (preserve && owned) console.log(JSON.stringify({check: "market_probe_journal", path, kept: mode === "--keep"}));
    if (!preserve) await rm(dir, {recursive: true, force: true});
  }
}

smoke().catch(error => {
  console.error(JSON.stringify({check: "market_smoke", status: "failed", reason: fluxerFailure(error)}));
  process.exitCode = 1;
});

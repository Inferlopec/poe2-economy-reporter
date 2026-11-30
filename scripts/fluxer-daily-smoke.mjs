import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDailyReport } from "../dist/daily/report.js";
import { fluxerConfig, object, snowflake } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { messageLink, messageLimits } from "../dist/fluxer/message.js";
import { canReadHistory } from "../dist/fluxer/permissions.js";
import { FluxerRest, fluxerFailure, readMessage } from "../dist/fluxer/rest.js";
import { marketConfig } from "../dist/market-data/config.js";
import { MarketStore } from "../dist/market-data/store.js";
import { dailyExample } from "../tests/fixtures/daily-example.ts";

async function smoke() {
  const config = fluxerConfig();
  const channel = process.env.FLUXER_TEST_CHANNEL_ID;
  if (!snowflake(channel) || channel !== config.channel)
    throw Error("Set FLUXER_TEST_CHANNEL_ID and FLUXER_MARKET_CHANNEL_ID to the same disposable channel");
  const keep = process.argv[2] === "--keep";
  if (process.argv.length !== (keep ? 3 : 2)) throw Error("Usage: fluxer-daily-smoke.mjs [--keep]");
  const rest = new FluxerRest(config.apiURL, config.token);
  const scope = {channel};
  const signal = AbortSignal.timeout(90_000);
  const [bot, gateway, lookup] = await Promise.all([
    rest.botId(signal), rest.gateway(signal), rest.request("GET", `/channels/${channel}`, signal, scope),
  ]);
  assert.equal(object(lookup.data).guild_id === config.guild && object(lookup.data).type === 0, true,
    "The configured test channel must belong to the configured community and be text-enabled");
  assert.equal(await canReadHistory(rest, config.guild, channel, bot, signal), true,
    "The bot needs history access in the test channel");

  const now = Date.now();
  const parts = buildDailyReport(dailyExample(now), now, marketConfig().daily);
  assert.deepEqual(parts.map(({embeds}) => embeds.length), [2, 3, 2]);
  const dir = await mkdtemp(join(tmpdir(), "reporter-daily-smoke-"));
  const path = join(dir, "market.sqlite");
  const store = new MarketStore(path);
  const owned = new OwnedMessages(store.delivery, rest, bot, config.guild, channel);
  const run = `smoke/daily/${randomUUID()}`;
  const keys = [];
  const nonces = new Map();
  let completed = false;
  try {
    for (const [index, part] of parts.entries()) {
      const key = `${run}/${index + 1}`;
      keys.push(key);
      const row = await owned.send(key, part, now + 90_000, signal);
      assert.equal(row.state, "sent");
      const loaded = await rest.request("GET", `/channels/${channel}/messages/${row.message}`, signal, scope);
      const remote = readMessage(loaded.data, channel);
      nonces.set(remote.id, row.nonce);
      assert.equal(remote.embeds.length, part.embeds.length);
      assert.equal(remote.mentions.length + remote.mentionRoles.length, 0);
      assert.equal(remote.mentionEveryone, false);
      let embedCharacters = 0;
      for (const [position, expected] of part.embeds.entries()) {
        const actual = object(remote.embeds[position]);
        assert.equal(actual.type, "rich");
        for (const field of ["title", "description", "color"])
          assert.equal(actual[field] ?? undefined, expected[field]);
        assert.deepEqual((actual.fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})),
          (expected.fields ?? []).map(({name, value, inline}) => ({name, value, inline: Boolean(inline)})));
        const footer = object(actual.footer).text ?? "";
        const parts = [expected.footer?.text, position === 0 ? `Reporter delivery ${row.nonce}` : ""];
        assert.equal(footer, parts.filter(Boolean).join(" · "));
        embedCharacters += (expected.title?.length ?? 0) + (expected.description?.length ?? 0) + footer.length +
          (expected.fields ?? []).reduce((total, {name, value}) => total + name.length + value.length, 0);
      }
      assert.equal(remote.content, part.content ?? "");
      assert.ok(embedCharacters <= messageLimits.embedTextTotal);
      console.log(JSON.stringify({check: "daily_embed_round_trip", version: gateway.version, part: index + 1,
        statusCode: loaded.status, embeds: remote.embeds.length, embedCharacters,
        nonceInGet: object(loaded.data).nonce === row.nonce,
        link: messageLink(config.webURL, config.guild, channel, remote.id)}));
    }
    const history = await rest.request("GET", `/channels/${channel}/messages?limit=10`, signal, scope);
    const recovered = history.data.map(object).filter(({id}) => nonces.has(id));
    assert.equal(recovered.length, nonces.size);
    console.log(JSON.stringify({check: "daily_history_nonce", accessible: recovered.length,
      matchingNonce: recovered.filter(({id, nonce}) => nonces.get(id) === nonce).length}));
    completed = true;
  } finally {
    let preserve = keep && completed;
    if (!preserve) {
      const cleanup = AbortSignal.timeout(45_000);
      for (const key of keys) {
        try {
          const state = owned.get(key)?.state;
          if (state === "sent" && await owned.delete(key, cleanup) !== "deleted") preserve = true;
          if (state === "unknown") preserve = true;
        } catch { preserve = true; }
      }
    }
    store.close();
    if (preserve) console.log(JSON.stringify({check: "daily_probe_journal", path, keep}));
    else await rm(dir, {recursive: true, force: true});
  }
}

smoke().catch(error => {
  console.error(JSON.stringify({check: "daily_smoke", status: "failed",
    reason: error instanceof Error ? error.message : fluxerFailure(error)}));
  process.exitCode = 1;
});

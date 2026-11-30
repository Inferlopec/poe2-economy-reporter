import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fluxerConfig, object, snowflake } from "../dist/fluxer/config.js";
import { runFluxer } from "../dist/fluxer/bot.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { messageBody, messageLink, messageLimits, withMarker } from "../dist/fluxer/message.js";
import { canReadHistory } from "../dist/fluxer/permissions.js";
import { FluxerError, FluxerRest, fluxerFailure, readMessage } from "../dist/fluxer/rest.js";
import { MarketStore } from "../dist/market-data/store.js";

const pngs = [
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGOQajtEU8QwasGoBaMWjFowasFQsAAAU7/EH/Y0FpAAAAAASUVORK5CYII=",
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGN4ssCcpohh1IJRC0YtGLVg1IKhYAEArYF2LnlqUjQAAAAASUVORK5CYII=",
];
const log = entry => console.log(JSON.stringify(entry));
const requireCheck = (value, reason) => {
  if (!value) throw new FluxerError(null, reason);
};

function inlinePng(message, filename) {
  const embed = object(message.embeds[0]);
  const image = object(embed.image);
  if (message.embeds.length !== 1 || embed.type !== "rich" || image.content_type !== "image/png" ||
      typeof image.url !== "string") return null;
  let url;
  try { url = new URL(image.url); }
  catch { return null; }
  const [channel, id, name] = url.pathname.split("/").slice(-3);
  return url.protocol === "https:" && channel === message.channel && snowflake(id) && name === filename
    ? {id, url} : null;
}

async function verifyPngBytes(image, bytes, signal) {
  const response = await fetch(image.url, {redirect: "error", signal});
  requireCheck(response.ok && response.headers.get("content-type")?.split(";")[0] === "image/png",
    "embedded_png_not_served");
  const body = Buffer.from(await response.arrayBuffer());
  requireCheck(body.equals(bytes), "embedded_png_bytes_mismatch");
}

async function smoke() {
  let config;
  try { config = fluxerConfig(); }
  catch (error) { throw new FluxerError(null, error.message); }
  const dryRun = process.argv[2] === "--check";
  const restOnly = process.argv[2] === "--rest-only";
  if (process.argv.length !== (dryRun || restOnly ? 3 : 2))
    throw new FluxerError(null, "invalid_smoke_arguments");
  if (!snowflake(process.env.FLUXER_TEST_CHANNEL_ID) || process.env.FLUXER_TEST_CHANNEL_ID !== config.channel)
    throw new FluxerError(null, "FLUXER_TEST_CHANNEL_ID_must_match_FLUXER_MARKET_CHANNEL_ID");
  if (dryRun) return log({check: "configuration", status: "passed", guild: config.guild, channel: config.channel});

  const rest = new FluxerRest(config.apiURL, config.token, {fetch: async (url, init) => {
    const response = await fetch(url, init);
    const fields = ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset-after", "retry-after"];
    const rateLimit = Object.fromEntries(fields.flatMap(name => {
      const value = response.headers.get(name);
      return value && /^\d+(?:\.\d+)?$/.test(value) ? [[name, value]] : [];
    }));
    if (Object.keys(rateLimit).length)
      log({check: "rate_limit_headers", method: init.method, statusCode: response.status, rateLimit});
    return response;
  }});
  const signal = AbortSignal.timeout(90_000);
  const [bot, gateway, channel] = await Promise.all([
    rest.botId(signal), rest.gateway(signal),
    rest.request("GET", `/channels/${config.channel}`, signal, {channel: config.channel}),
  ]);
  requireCheck(object(channel.data).guild_id === config.guild && object(channel.data).type === 0, "unexpected_test_channel");
  requireCheck(await canReadHistory(rest, config.guild, config.channel, bot, signal), "read_message_history_missing");
  log({check: "rest_auth_channel_and_history_permission", status: "passed", version: gateway.version, bot,
    guild: config.guild, channel: config.channel, statusCode: channel.status});

  const dir = await mkdtemp(join(tmpdir(), "reporter-fluxer-smoke-"));
  const path = join(dir, "market.sqlite");
  const store = new MarketStore(path);
  let preserveJournal = false;
  const owned = new OwnedMessages(store.delivery, rest, bot, config.guild, config.channel);
  const key = `smoke/${randomUUID()}`;
  const scope = {channel: config.channel};
  const route = `/channels/${config.channel}/messages`;
  const link = id => messageLink(config.webURL, config.guild, config.channel, id);
  const chart = (index) => {
    const filename = `m3-probe-${index}.png`;
    const fields = [{name: "Sample", value: "M3", inline: true}, {name: "State", value: "Testing", inline: true}];
    const heading = "M3 Fluxer attachment probe";
    return {content: `@everyone @here <@${bot}>`, files: [{filename, bytes: Buffer.from(pngs[index], "base64")}],
      embeds: [{title: heading, description: index === 0 ? "Initial PNG." : "PNG replaced.", color: 0x559ae2,
        fields, image: {url: "attachment://" + filename}}]};
  };
  let worker;
  const controller = new AbortController();
  const interrupted = () => controller.abort();
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    const probeSignal = AbortSignal.any([signal, controller.signal]);
    const original = chart(0);
    const row = await owned.send(key, original, Date.now() + 60_000, probeSignal);
    requireCheck(row.state === "sent" && snowflake(row.message), "probe_send_unconfirmed");
    const initial = await owned.presence(key, probeSignal);
    requireCheck(initial.state === "present", "probe_history_lookup_failed");
    const first = initial.message;
    const initialPng = inlinePng(first, original.files[0].filename);
    requireCheck(initialPng && first.attachments.length === 0, "initial_inline_png_missing");
    await verifyPngBytes(initialPng, original.files[0].bytes, probeSignal);
    requireCheck(!first.mentionEveryone && !first.mentions.length && !first.mentionRoles.length, "mentions_not_suppressed");
    log({check: "send_read_mentions_native_embed", status: "passed", message: row.message,
      attachment: initialPng.id, link: link(row.message)});

    // An intentional, same-channel duplicate checks the installed server's nonce contract.
    const duplicate = await rest.request("POST", route, probeSignal, {...scope,
      body: messageBody(withMarker(original, `Reporter delivery ${row.nonce}`), false, row.nonce)});
    const repeated = readMessage(duplicate.data, config.channel);
    if (repeated.id !== row.message && repeated.author === bot) {
      await rest.request("DELETE", `${route}/${repeated.id}`, probeSignal, scope);
      throw new FluxerError(null, "duplicate_nonce_created_an_extra_message");
    }
    requireCheck(repeated.id === row.message && repeated.author === bot, "nonce_identity_mismatch");
    log({check: "same_channel_nonce", status: "passed", message: repeated.id, statusCode: duplicate.status,
      version: duplicate.version});

    const edited = chart(1);
    const replacement = await owned.edit(key, edited, probeSignal);
    const confirmed = await owned.presence(key, probeSignal);
    requireCheck(confirmed.state === "present" && confirmed.message.id === row.message &&
      replacement.id === row.message && confirmed.message.attachments.length === 0, "png_replacement_mismatch");
    const nextPng = inlinePng(confirmed.message, edited.files[0].filename);
    requireCheck(nextPng && nextPng.id !== initialPng.id, "png_replacement_mismatch");
    await verifyPngBytes(nextPng, edited.files[0].bytes, probeSignal);
    log({check: "patch_replaces_png_preserves_message", status: "passed", message: row.message,
      oldAttachment: initialPng.id, attachment: nextPng.id, link: link(row.message)});

    await owned.pin(key, true, probeSignal);
    const pinned = await owned.presence(key, probeSignal);
    requireCheck(pinned.state === "present" && pinned.message.pinned, "pin_not_reflected");
    await owned.pin(key, false, probeSignal);
    const unpinned = await owned.presence(key, probeSignal);
    requireCheck(unpinned.state === "present" && !unpinned.message.pinned, "unpin_not_reflected");
    log({check: "pin_unpin", status: "passed", message: row.message});

    // Probe the aggregate text boundary on the same owned message to avoid an extra send.
    const tag = `Reporter delivery ${row.nonce}`;
    const firstLength = messageLimits.description;
    const restLength = messageLimits.embedTextTotal - firstLength - tag.length;
    for (const extra of [0, 1]) {
      const embeds = [{description: "a".repeat(firstLength), footer: {text: tag}},
        {description: "b".repeat(restLength + extra)}];
      const total = firstLength + restLength + tag.length + extra;
      try {
        const result = await rest.request("PATCH", `${route}/${row.message}`, probeSignal, {...scope,
          body: JSON.stringify({embeds, allowed_mentions: {parse: []}})});
        const applied = readMessage(result.data, config.channel);
        requireCheck(applied.id === row.message && applied.author === bot, "unexpected_embed_probe_message");
        log({check: "aggregate_embed_text", total, statusCode: result.status, result: "accepted",
          returnedEmbeds: applied.embeds.length});
      } catch (error) {
        if (!(error instanceof FluxerError) || error.status !== 400) throw error;
        log({check: "aggregate_embed_text", total, statusCode: error.status, apiCode: error.code, result: "rejected"});
      }
    }

    requireCheck(await owned.delete(key, probeSignal) === "deleted", "probe_delete_unconfirmed");
    try {
      await rest.request("GET", `${route}/${row.message}`, probeSignal, scope);
      throw new FluxerError(null, "deleted_message_still_visible");
    } catch (error) {
      if (!(error instanceof FluxerError) || error.status !== 404 || error.code !== "UNKNOWN_MESSAGE") throw error;
    }
    log({check: "delete", status: "passed", message: row.message, getStatusCode: 404, apiCode: "UNKNOWN_MESSAGE"});

    if (restOnly) return;

    let received;
    const help = new Promise(resolveHelp => { received = resolveHelp; });
    const gatewayLog = entry => {
      log(entry);
      if (entry.component === "fluxer_gateway" && entry.status === "ready")
        log({check: "awaiting_help", channel: config.channel, command: "!poe help", waitSeconds: 120});
    };
    const helpSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    worker = runFluxer(config, store.delivery, gatewayLog, helpSignal, rest, {onHelp: (_, id) => received(id)});
    const helpID = await Promise.race([help, worker.then(() => null)]);
    requireCheck(helpID, "human_help_command_not_observed");
    log({check: "gateway_help", status: "passed", message: helpID, link: link(helpID)});
  } finally {
    controller.abort();
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    await worker;
    try {
      if (owned.get(key)?.state === "sent") {
        await owned.pin(key, false, AbortSignal.timeout(10_000)).catch(() => {});
        const deleted = await owned.delete(key, AbortSignal.timeout(15_000)).catch(() => "unknown");
        if (deleted !== "deleted") {
          preserveJournal = true;
          log({check: "cleanup", status: "incomplete", message: owned.get(key)?.message, journal: path});
        }
      } else if (owned.get(key)?.state === "unknown") {
        preserveJournal = true;
        log({check: "cleanup", status: "unknown", journal: path, key});
      }
    } finally {
      store.close();
      if (!preserveJournal) await rm(dir, {recursive: true, force: true});
    }
  }
}

smoke().catch(error => {
  console.error(error instanceof FluxerError ? fluxerFailure(error) : "Fluxer smoke failed (check configuration, build and SQLite access)");
  process.exitCode = 1;
});

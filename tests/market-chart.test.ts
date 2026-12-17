import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { renderMarketChart } from "../dist/market-commands/chart.js";
import type { PriceHistory, PricePoint } from "../src/market-analytics/prices.ts";

const hour = 3_600_000;
function history(
  atHours: number[], prices: number[], from = 0, to = 24, quote: PriceHistory["quote"] = "divine",
): PriceHistory {
  const points = atHours.map((at, index) => ({
    at: at * hour, price: prices[index]!, quote, timeBasis: "source" as const,
    observation: { hour: at, key: "item", leagueId: "league", leagueGeneration: 1 },
  })) as PricePoint[];
  const gaps: PriceHistory["gaps"] = [];
  let next = from;
  for (const point of points) {
    if (point.observation.hour > next) gaps.push({ fromHour: next, toHour: point.observation.hour - 1 });
    next = point.observation.hour + 1;
  }
  if (next <= to) gaps.push({ fromHour: next, toHour: to });
  return {
    quote, fromHour: from, toHour: to, points, gaps,
    coverage: points.length ? { firstAt: points[0]!.at, lastAt: points.at(-1)!.at, count: points.length } : null,
    min: prices.length ? Math.min(...prices) : null, max: prices.length ? Math.max(...prices) : null,
  };
}

function decoded(attachment: NonNullable<ReturnType<typeof renderMarketChart>>, height = 240) {
  const bytes = Buffer.from(attachment.bytes);
  assert.deepEqual([...bytes.subarray(0, 8)], [137,80,78,71,13,10,26,10]);
  assert.equal(bytes.readUInt32BE(16), 800);
  assert.equal(bytes.readUInt32BE(20), height);
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const name = bytes.toString("ascii", offset + 4, offset + 8);
    if (name === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  return inflateSync(Buffer.concat(chunks));
}

test("renderer omits missing and one-point history", () => {
  assert.equal(renderMarketChart(history([], []), "Europe/Riga", 0x55aadd), null);
  assert.equal(renderMarketChart(history([2], [4]), "Europe/Riga", 0x55aadd), null);
});

test("renderer labels the real partial coverage and emits compact 800x240 PNG with top-right attribution", () => {
  const image = renderMarketChart(history([10, 11, 12], [2, 4, 3], 0, 168), "Europe/Riga", 0x55aadd);
  assert.ok(image);
  assert.match(image.description!, /available 01 Jan 1970, 13:00 .* to 01 Jan 1970, 15:00 /);
  assert.ok(image.bytes.byteLength < 100_000);
  const raster = decoded(image, 240);
  assert.equal(raster.byteLength, (800 * 3 + 1) * 240);
  assert.match(image.description!, /Market data: poe\.ninja/);
  // Attribution is drawn in the top-right legend row (y=36..55, x=500..714), clear of bottom-right ALT badge.
  const attributionDrawn = Array.from({length: 20}, (_, i) => i + 36).some(y => {
    const start = y * (800 * 3 + 1) + 1 + 500 * 3;
    return raster.subarray(start, start + 214 * 3).some(value => value > 40);
  });
  assert.equal(attributionDrawn, true, "the source label is drawn into the top-right legend row");
  // Bottom-right corner remains clear background for Fluxer's ALT badge.
  for (let y = 212; y < 240; y++) {
    for (let x = 730; x < 800; x++) {
      const offset = y * (800 * 3 + 1) + 1 + x * 3;
      assert.deepEqual([...raster.subarray(offset, offset + 3)], [18, 22, 30]);
    }
  }
});

test("24h X-axis labels use timezone-local clock times that fit five distinct ticks", () => {
  const image = renderMarketChart(history([0, 6, 12, 18, 24], [2, 3, 2.5, 4, 3]), "Europe/Riga", 0x55aadd)!;
  const raster = decoded(image, 240);
  const stride = 800 * 3 + 1;
  const textColumns: number[] = [];
  for (let x = 0; x < 800; x++) {
    let hasText = false;
    for (let y = 219; y < 237 && !hasText; y++) {
      const offset = y * stride + 1 + x * 3;
      hasText = raster[offset]! > 100 && raster[offset + 1]! > 110 && raster[offset + 2]! > 120;
    }
    if (hasText) textColumns.push(x);
  }
  const labels: { start: number; end: number }[] = [];
  for (const x of textColumns) {
    const previous = labels.at(-1);
    if (previous && x - previous.end <= 2) previous.end = x;
    else labels.push({ start: x, end: x });
  }
  // Merge character gaps inside a label while keeping the five ~150px-spaced ticks separate.
  const groups: { start: number; end: number }[] = [];
  for (const label of labels) {
    const previous = groups.at(-1);
    if (previous && label.start - previous.end < 45) previous.end = label.end;
    else groups.push(label);
  }
  assert.equal(groups.length, 5, "all five distinct ticks remain visible");
  assert.ok(groups.slice(1).every((label, index) => label.start - groups[index]!.end > 40),
    "measured label bounds leave a visible gap between neighboring ticks");
});

test("Chase chart prints the item name, optional baseline, and header P&L into the compact 800x240 PNG", () => {
  const series = history([10, 11, 12], [2, 4, 3]);
  const plain = renderMarketChart(series, "Europe/Riga", 0x55aadd)!;
  const divine = renderMarketChart(series, "Europe/Riga", 0x55aadd, "Divine Orb", {
    baseline: 2.5,
    headerPrice: "3 Div",
    headerDelta: { text: "+20%", positive: true },
  })!;
  const mirror = renderMarketChart(series, "Europe/Riga", 0x55aadd, "Mirror of Kalandra")!;
  const header = (800 * 3 + 1) * 34;
  const divinePixels = decoded(divine, 240);
  const mirrorPixels = decoded(mirror, 240);

  assert.match(divine.description!, /^Divine Orb —/);
  assert.match(mirror.description!, /^Mirror of Kalandra —/);
  assert.notDeepEqual(divinePixels.subarray(0, header), mirrorPixels.subarray(0, header));
  assert.notDeepEqual(divinePixels, decoded(plain, 240));
  // Baseline teal pixels [94, 196, 182] appear in the Chase baseline chart.
  let basePixels = 0;
  for (let y = 36; y < 210; y++) for (let x = 76; x < 795; x++) {
    const offset = y * (800 * 3 + 1) + 1 + x * 3;
    if (rasterMatch(divinePixels, offset, [94, 196, 182], 25)) basePixels++;
  }
  assert.ok(basePixels > 40, "baseline legend, dashed line, and pill are rendered");
});

function rasterMatch(raster: Buffer, offset: number, rgb: readonly [number, number, number], tolerance: number) {
  return Math.abs(raster[offset]! - rgb[0]) <= tolerance &&
    Math.abs(raster[offset + 1]! - rgb[1]) <= tolerance &&
    Math.abs(raster[offset + 2]! - rgb[2]) <= tolerance;
}

test("renderer keeps long history bounded and preserves its extreme/latest colors", () => {
  const hours = Array.from({ length: 20_000 }, (_, i) => i);
  const prices = hours.map((i) => i === 9_876 ? 1_000 : 10 + Math.sin(i / 50));
  const image = renderMarketChart(history(hours, prices, 0, hours.at(-1)!), "Europe/Riga", 0x55aadd);
  assert.ok(image);
  assert.ok(image.bytes.byteLength < 100_000);
  const raster = decoded(image, 240);
  let accentPixels = 0;
  for (let y = 0; y < 240; y++) for (let x = 0; x < 800; x++) {
    const offset = y * (800 * 3 + 1) + 1 + x * 3;
    if (raster[offset] === 0x55 && raster[offset + 1] === 0xaa && raster[offset + 2] === 0xdd) accentPixels++;
  }
  assert.ok(accentPixels > 400, "downsampling preserves a continuous stroke through the original segment");
});

test("the price axis stays finite for the largest valid prices", () => {
  const image = renderMarketChart(history([1, 2, 3], [1e-250, 1e308, Number.MAX_VALUE]), "UTC", 0x000000);
  assert.ok(image);
  assert.equal(decoded(image, 240).byteLength, (800 * 3 + 1) * 240);
});

test("gapped observations are separated instead of drawing a bridge", () => {
  const image = renderMarketChart(history([0, 1, 10, 11], [3, 3, 3, 3], 0, 11), "UTC", 0x55aadd);
  assert.ok(image);
  const raster = decoded(image, 240);
  let bridgePixels = 0;
  for (let y = 60; y < 208; y++) for (let x = 220; x < 560; x++) {
    const offset = y * (800 * 3 + 1) + 1 + x * 3;
    if (raster[offset] === 0x55 && raster[offset + 1] === 0xaa && raster[offset + 2] === 0xdd) bridgePixels++;
  }
  assert.equal(bridgePixels, 0);
  const gap = 120 * (800 * 3 + 1) + 1 + 360 * 3;
  assert.deepEqual([...raster.subarray(gap, gap + 9)], [47, 43, 42, 47, 43, 42, 47, 43, 42]);
  assert.match(image.description!, /Gaps are shown without connecting prices/);
});

test("cache-adjusted evidence times leave chart geometry and real gaps unchanged", () => {
  const series = history([2, 3, 5, 6, 7], [5, 6, 10, 7, 8], 2, 7);
  const shifted = {
    ...series,
    points: series.points.map((point, index) => ({
      ...point, at: point.at - (index % 2 ? 1.1 * hour : 0), timeBasis: "cache_age" as const,
    })),
  };
  const original = renderMarketChart(series, "UTC", 0x55aadd)!;
  const cached = renderMarketChart(shifted, "UTC", 0x55aadd)!;
  assert.deepEqual(cached.bytes, original.bytes);
});

test("renderer supports Chaos Orb charts", () => {
  const image = renderMarketChart(history([1, 2, 3], [8, 9.5, 10], 1, 3, "chaos"), "Europe/Riga", 0x55aadd);
  assert.ok(image);
  assert.match(image.description!, /^Chaos Orb price chart/);
  const raster = decoded(image, 240);
  assert.equal(raster.byteLength, (800 * 3 + 1) * 240);
});

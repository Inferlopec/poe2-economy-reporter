import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { renderMarketChart } from "../dist/market-commands/chart.js";
import type { PriceHistory, PricePoint } from "../src/market-analytics/prices.ts";

const hour = 3_600_000;
function history(atHours: number[], prices: number[], from = 0, to = 24): PriceHistory {
  const points = atHours.map((at, index) => ({
    at: at * hour, price: prices[index]!, quote: "divine" as const, timeBasis: "source" as const,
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
    quote: "divine", fromHour: from, toHour: to, points, gaps,
    coverage: points.length ? { firstAt: points[0]!.at, lastAt: points.at(-1)!.at, count: points.length } : null,
    min: prices.length ? Math.min(...prices) : null, max: prices.length ? Math.max(...prices) : null,
  };
}

function decoded(attachment: NonNullable<ReturnType<typeof renderMarketChart>>, height = 300) {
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

test("renderer labels the real partial coverage and emits bounded 800x300 PNG", () => {
  const image = renderMarketChart(history([10, 11, 12], [2, 4, 3], 0, 168), "Europe/Riga", 0x55aadd);
  assert.ok(image);
  assert.match(image.description!, /available 01 Jan 1970, 13:00 .* to 01 Jan 1970, 15:00 /);
  assert.ok(image.bytes.byteLength < 100_000);
  const raster = decoded(image);
  assert.equal(raster.byteLength, (800 * 3 + 1) * 300);
  assert.match(image.description!, /Market data: poe\.ninja/);
  const attributionDrawn = Array.from({length: 17}, (_, i) => i + 270).some(y => {
    const start = y * (800 * 3 + 1) + 1 + 600 * 3;
    return raster.subarray(start, start + 140 * 3).some(value => value > 30);
  });
  assert.equal(attributionDrawn, true, "the source label is drawn into the PNG footer");
  for (let y = 242; y < 300; y++) {
    for (let x = 740; x < 800; x++) {
      const offset = y * (800 * 3 + 1) + 1 + x * 3;
      assert.deepEqual([...raster.subarray(offset, offset + 3)], [18, 22, 30]);
    }
  }
});

test("Chase chart prints the item name above the plot and includes it in alternative text", () => {
  const series = history([10, 11, 12], [2, 4, 3]);
  const plain = renderMarketChart(series, "Europe/Riga", 0x55aadd)!;
  const divine = renderMarketChart(series, "Europe/Riga", 0x55aadd, "Divine Orb")!;
  const mirror = renderMarketChart(series, "Europe/Riga", 0x55aadd, "Mirror of Kalandra")!;
  const header = (800 * 3 + 1) * 52;
  const divinePixels = decoded(divine, 352);
  const mirrorPixels = decoded(mirror, 352);

  assert.match(divine.description!, /^Divine Orb —/);
  assert.match(mirror.description!, /^Mirror of Kalandra —/);
  assert.notDeepEqual(divinePixels.subarray(0, header), mirrorPixels.subarray(0, header));
  assert.deepEqual(divinePixels.subarray(header), decoded(plain));
  assert.deepEqual(mirrorPixels.subarray(header), decoded(plain));
});

test("renderer keeps long history bounded and preserves its extreme/latest colors", () => {
  const hours = Array.from({ length: 20_000 }, (_, i) => i);
  const prices = hours.map((i) => i === 9_876 ? 1_000 : 10 + Math.sin(i / 50));
  const image = renderMarketChart(history(hours, prices, 0, hours.at(-1)!), "Europe/Riga", 0x55aadd);
  assert.ok(image);
  assert.ok(image.bytes.byteLength < 100_000);
  const raster = decoded(image);
  let accentPixels = 0;
  for (let y = 0; y < 300; y++) for (let x = 0; x < 800; x++) {
    const offset = y * (800 * 3 + 1) + 1 + x * 3;
    if (raster[offset] === 0x55 && raster[offset + 1] === 0xaa && raster[offset + 2] === 0xdd) accentPixels++;
  }
  assert.ok(accentPixels > 500, "downsampling preserves a continuous stroke through the original segment");
});

test("the price axis stays finite for the largest valid prices", () => {
  const image = renderMarketChart(history([1, 2, 3], [1e-250, 1e308, Number.MAX_VALUE]), "UTC", 0x000000);
  assert.ok(image);
  assert.equal(decoded(image).byteLength, (800 * 3 + 1) * 300);
});

test("gapped observations are separated instead of drawing a bridge", () => {
  const image = renderMarketChart(history([0, 1, 10, 11], [3, 3, 3, 3], 0, 11), "UTC", 0x55aadd);
  assert.ok(image);
  const raster = decoded(image);
  let bridgePixels = 0;
  for (let y = 45; y < 246; y++) for (let x = 200; x < 600; x++) {
    const offset = y * (800 * 3 + 1) + 1 + x * 3;
    if (raster[offset] === 0x55 && raster[offset + 1] === 0xaa && raster[offset + 2] === 0xdd) bridgePixels++;
  }
  assert.equal(bridgePixels, 0);
  const gap = 120 * (800 * 3 + 1) + 1 + 360 * 3;
  assert.deepEqual([...raster.subarray(gap, gap + 9)], [47, 43, 42, 47, 43, 42, 47, 43, 42]);
  assert.match(image.description!, /Gaps are shown without connecting prices/);
});

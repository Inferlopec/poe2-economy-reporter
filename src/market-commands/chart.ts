import { marketDataAttribution } from "../market-data/attribution.js";
import { deflateSync } from "node:zlib";
import { HOUR } from "../shared.js";
import { marketHour } from "../market-data/model.js";
import { formatTime } from "../market-analytics/display.js";
import type { PriceHistory } from "../market-analytics/prices.js";
import type { PngAttachment } from "../fluxer/message.js";
import { chartGlyphs } from "./chart-font.js";

const WIDTH = 800, HEIGHT = 300;
// Leave space beside the last date for Fluxer's bottom-right attachment badge.
const plotBounds = { left: 132, top: 51, right: WIDTH - 60, bottom: 229 };
const MAX_RENDER_POINTS = 160;
const colors = {
  background: [18, 22, 30], panel: [25, 31, 41], grid: [54, 64, 78],
  text: [224, 231, 240], muted: [177, 190, 207], gap: [47, 43, 42],
} as const;

type RGB = readonly [number, number, number];
type PlotPoint = { at: number; price: number; segment: number };

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const name = Buffer.from(type, "ascii");
  const body = Buffer.concat([name, Buffer.from(data)]);
  const header = Buffer.alloc(4); header.writeUInt32BE(data.byteLength);
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(body));
  return Buffer.concat([header, body, tail]);
}

const glyphFor = (character: string) => chartGlyphs.get(character) ?? chartGlyphs.get("?")!;

function fitTitle(title: string, width: number): string {
  const characters = [...title];
  const advance = (character: string) => glyphFor(character).advance;
  if (characters.reduce((sum, character) => sum + advance(character), 0) <= width) return title;
  width -= 3 * advance(".");
  let end = 0;
  while (end < characters.length && width >= advance(characters[end]!)) width -= advance(characters[end++]!);
  return characters.slice(0, end).join("").trimEnd() + "...";
}

class Raster {
  readonly pixels: Buffer;
  constructor(private readonly height: number) {
    this.pixels = Buffer.alloc(WIDTH * height * 3);
    this.fillRect(0, 0, WIDTH, height, colors.background);
  }
  pixel(x: number, y: number, color: RGB) {
    if (x < 0 || y < 0 || x >= WIDTH || y >= this.height) return;
    const offset = (y * WIDTH + x) * 3;
    this.pixels[offset] = color[0]; this.pixels[offset + 1] = color[1]; this.pixels[offset + 2] = color[2];
  }
  fillRect(x: number, y: number, width: number, height: number, color: RGB) {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(WIDTH, x + width), y1 = Math.min(this.height, y + height);
    for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) this.pixel(col, row, color);
  }
  line(x0: number, y0: number, x1: number, y1: number, color: RGB, thickness = 1) {
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let error = dx + dy;
    while (true) {
      this.fillRect(x0 - Math.floor(thickness / 2), y0 - Math.floor(thickness / 2), thickness, thickness, color);
      if (x0 === x1 && y0 === y1) break;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x0 += sx; }
      if (twice <= dx) { error += dx; y0 += sy; }
    }
  }
  text(value: string, x: number, baseline: number, color: RGB, align: "left" | "center" | "right" = "left", scale = 1) {
    const glyphs = [...value].map(glyphFor);
    const width = glyphs.reduce((sum, glyph) => sum + glyph.advance, 0) * scale;
    let cursor = x - (align === "right" ? width : align === "center" ? Math.round(width / 2) : 0);

    for (const glyph of glyphs) {
      for (let row = 0; row < glyph.rows * scale; row++) {
        const y = baseline - glyph.top * scale + row;
        for (let column = 0; column < glyph.width * scale; column++) {
          const px = cursor + glyph.left * scale + column;
          const alpha = glyph.alpha[Math.floor(row / scale) * glyph.width + Math.floor(column / scale)]!;
          if (alpha === 0 || px < 0 || px >= WIDTH || y < 0 || y >= this.height) continue;
          const offset = (y * WIDTH + px) * 3;
          for (let channel = 0; channel < 3; channel++) {
            const background = this.pixels[offset + channel]!;
            this.pixels[offset + channel] = Math.round(background + (color[channel]! - background) * alpha / 255);
          }
        }
      }
      cursor += glyph.advance * scale;
    }
  }
  png(): Buffer {
    const scanlines = Buffer.alloc((WIDTH * 3 + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      const target = y * (WIDTH * 3 + 1); scanlines[target] = 0;
      this.pixels.copy(scanlines, target + 1, y * WIDTH * 3, (y + 1) * WIDTH * 3);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(WIDTH, 0); ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
    return Buffer.concat([
      Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(scanlines, { level: 6 })), chunk("IEND", Buffer.alloc(0)),
    ]);
  }
}

function aggregate(points: PlotPoint[], maxPoints: number): PlotPoint[] {
  if (points.length <= maxPoints) return points;
  // Keep the first and latest samples and both extrema of each deterministic time-order bucket.
  const interiorLength = points.length - 2;
  const bucketCount = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const selected = new Set<number>([0, points.length - 1]);
  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = 1 + Math.floor(bucket * interiorLength / bucketCount);
    const end = 1 + Math.floor((bucket + 1) * interiorLength / bucketCount);
    if (start >= end) continue;
    let min = start, max = start;
    for (let i = start + 1; i < end; i++) {
      if (points[i]!.price < points[min]!.price) min = i;
      if (points[i]!.price > points[max]!.price) max = i;
    }
    selected.add(min); selected.add(max);
  }
  return [...selected].sort((a, b) => a - b).map((index) => points[index]!);
}

function compactPrice(price: number): string {
  if (price >= 1e12 || (price > 0 && price < 0.001)) return price.toExponential(2);
  if (price >= 1e9) return `${(price / 1e9).toPrecision(3)}B`;
  if (price >= 1e6) return `${(price / 1e6).toPrecision(3)}M`;
  if (price >= 1e3) return `${(price / 1e3).toPrecision(3)}K`;
  return Number(price.toPrecision(4)).toString();
}

/** Render observed and confirmed unchanged prices, leaving missing coverage unconnected. */
export function renderMarketChart(history: PriceHistory, timezone: string, color: number, title?: string): PngAttachment | null {
  const valid = history.points.filter((point) => point.quote === history.quote &&
    Number.isFinite(point.at) && point.at >= 0 && point.at <= 8.64e15 &&
    Number.isFinite(point.price) && point.price > 0)
    .sort((a, b) => a.at - b.at || a.observation.hour - b.observation.hour);
  if (valid.length < 2) return null;
  if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw Error("Invalid chart accent color");
  const firstAt = valid[0]!.at, lastAt = valid[valid.length - 1]!.at;
  if (lastAt <= firstAt) return null;
  const tickDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, month: "short", day: "numeric",
    ...(lastAt - firstAt <= 48 * HOUR ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  });
  let min = Infinity, max = -Infinity;
  for (const point of valid) { min = Math.min(min, point.price); max = Math.max(max, point.price); }
  // Scale before padding so the full supported numeric range maps to finite pixel coordinates.
  const low = min / max;
  const pad = Math.max(0.000001, low === 1 ? 0.08 : (1 - low) * 0.12);
  const yMin = Math.max(0, low - pad);
  const yMax = Math.min(1 + pad, Number.MAX_VALUE / max);
  const header = title ? 52 : 0;
  const PLOT = { ...plotBounds, top: plotBounds.top + header, bottom: plotBounds.bottom + header };
  const plotWidth = PLOT.right - PLOT.left, plotHeight = PLOT.bottom - PLOT.top;
  const x = (at: number) => PLOT.left + Math.round((at - firstAt) / (lastAt - firstAt) * plotWidth);
  const y = (price: number) => PLOT.bottom - Math.round((price / max - yMin) / (yMax - yMin) * plotHeight);
  const raster = new Raster(HEIGHT + header);
  raster.fillRect(PLOT.left, PLOT.top, plotWidth, plotHeight, colors.panel);
  const rgb: RGB = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
  const luminance = (rgb: RGB) => rgb.reduce((sum, component, index) => {
    const srgb = component / 255;
    return sum + [0.2126, 0.7152, 0.0722][index]! *
      (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
  }, 0);
  const accent: RGB = (luminance(rgb) + 0.05) / (luminance(colors.panel) + 0.05) >= 3
    ? rgb : [Math.max(112, rgb[0]), Math.max(112, rgb[1]), Math.max(112, rgb[2])];
  const unit = history.quote === "divine" ? "Div" : "Ex";
  if (title) {
    const scale = 2;
    raster.fillRect(27, 16, 5, 33, accent);
    raster.text(fitTitle(title, (WIDTH - 70) / scale), 45, 46, colors.text, "left", scale);
  }
  raster.fillRect(PLOT.left, 21 + header, 10, 10, accent);
  raster.text(`Price (${unit})`, PLOT.left + 20, 33 + header, colors.text);

  // Merge missing hours at pixel resolution so even a heavily gapped series draws in bounded time.
  const gapEdges = new Float64Array(plotWidth + 2);
  for (const gap of history.gaps) {
    const start = Math.max(firstAt, gap.fromHour * HOUR), end = Math.min(lastAt, (gap.toHour + 1) * HOUR);
    if (end <= start) continue;
    const left = x(start) - PLOT.left, right = x(end) - PLOT.left;
    gapEdges[left]!++;
    gapEdges[right + 1]!--;
  }
  let gapDepth = 0;
  for (let column = 0; column <= plotWidth; column++) {
    gapDepth += gapEdges[column]!;
    if (gapDepth > 0)
      raster.line(PLOT.left + column, PLOT.top, PLOT.left + column, PLOT.bottom, colors.gap);
  }

  for (let tick = 0; tick <= 4; tick++) {
    const py = PLOT.bottom - Math.round(tick * plotHeight / 4);
    const value = Math.min(Number.MAX_VALUE, (yMin + (yMax - yMin) * tick / 4) * max);
    raster.line(PLOT.left, py, PLOT.right, py, colors.grid);
    raster.text(compactPrice(value), PLOT.left - 13, py + 7, colors.muted, "right");
  }
  const labels = [
    { at: firstAt, align: "left" },
    { at: firstAt + (lastAt - firstAt) / 2, align: "center" },
    { at: lastAt, align: "right" },
  ] as const;
  for (const { at, align } of labels) {
    const px = x(at);
    raster.line(px, PLOT.bottom, px, PLOT.bottom + 5, colors.muted);
    raster.text(tickDate.format(at), px, 259 + header, colors.muted, align);
  }
  if (gapEdges.some(edge => edge > 0)) {
    raster.fillRect(PLOT.left, 273 + header, 17, 15, colors.grid);
    raster.fillRect(PLOT.left + 1, 274 + header, 15, 13, colors.gap);
    raster.text("Gap in data", PLOT.left + 25, 287 + header, colors.muted);
  }
  raster.text(marketDataAttribution, PLOT.right, 287 + header, colors.muted, "right");
  let segment = 0;
  let previousHour = marketHour(firstAt);
  const points = valid.map(({ at, price }) => {
    const hour = marketHour(at);
    if (hour > previousHour + 1) segment++;
    previousHour = hour;
    return { at, price, segment };
  });
  let previous: PlotPoint | undefined;
  for (const point of aggregate(points, MAX_RENDER_POINTS)) {
    const px = x(point.at), py = y(point.price);
    if (previous?.segment === point.segment) {
      raster.line(x(previous.at), y(previous.price), px, py, accent, 3);
    } else {
      raster.fillRect(px - 1, py - 1, 3, 3, accent);
    }
    previous = point;
  }
  const latest = valid[valid.length - 1]!;
  raster.fillRect(x(latest.at) - 5, y(latest.price) - 5, 11, 11, colors.background);
  raster.fillRect(x(latest.at) - 3, y(latest.price) - 3, 7, 7, [255, 255, 255]);
  const coverage = `${formatTime(firstAt, timezone)} to ${formatTime(lastAt, timezone)}`;
  const validations = valid.filter(({ timeBasis }) => timeBasis === "revalidated").length;
  const evidence = `${valid.length - validations} observations` +
    (validations ? ` and ${validations} unchanged checks` : "");
  return {
    filename: "market-history.png",
    bytes: raster.png(),
    description: `${title ? `${title} — ` : ""}${history.quote === "divine" ? "Divine Orb" : "Exalted Orb"} price chart, ${evidence}, available ${coverage}. Gaps are shown without connecting prices. ${marketDataAttribution}.`,
  };
}

import { marketDataAttribution } from "../market-data/attribution.js";
import { deflateSync } from "node:zlib";
import { HOUR } from "../shared.js";
import { formatAmount, formatTime, quoteUnit } from "../market-analytics/display.js";
import { historyPointHour } from "../market-analytics/prices.js";
import type { PriceHistory } from "../market-analytics/prices.js";
import type { PngAttachment } from "../fluxer/message.js";
import { chartGlyphs } from "./chart-font.js";

export interface MarketChartOptions {
  baseline?: number | null;
  headerPrice?: string;
  headerDelta?: { text: string; positive: boolean } | null;
}

const WIDTH = 800;
const HEIGHT = 240;
const PLOT_TOP = 60;
const PLOT_BOTTOM = 208;
const PLOT_RIGHT = WIDTH - 86;
const MAX_RENDER_POINTS = 160;

const colors = {
  background: [18, 22, 30],
  panel: [25, 31, 41],
  grid: [48, 57, 70],
  gridV: [37, 44, 56],
  text: [230, 236, 245],
  muted: [164, 178, 196],
  gap: [47, 43, 42],
  base: [94, 196, 182],
  baseBg: [34, 58, 62],
  rise: [74, 222, 128],
  fall: [248, 113, 113],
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

function asciiLabel(value: string): string {
  return value.replace(/[—–]/g, "-").replace(/…/g, "...").replace(/×/g, "x");
}

function measureText(value: string): number {
  let width = 0;
  for (const character of asciiLabel(value)) width += glyphFor(character).advance;
  return width;
}

function fitTitle(title: string, width: number): string {
  const clean = asciiLabel(title);
  if (measureText(clean) <= width) return clean;
  let remaining = width - measureText("...");
  const characters = [...clean];
  let end = 0;
  while (end < characters.length && remaining >= glyphFor(characters[end]!).advance) {
    remaining -= glyphFor(characters[end++]!).advance;
  }
  return characters.slice(0, end).join("").trimEnd() + "...";
}

class Raster {
  readonly pixels: Buffer;
  constructor(private readonly height: number) {
    this.pixels = Buffer.alloc(WIDTH * height * 3);
    this.fillRect(0, 0, WIDTH, height, colors.background);
  }

  blendPixel(x: number, y: number, color: RGB, alpha: number) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (alpha <= 0 || ix < 0 || iy < 0 || ix >= WIDTH || iy >= this.height) return;
    const a = Math.min(alpha, 1);
    const offset = (iy * WIDTH + ix) * 3;
    for (let channel = 0; channel < 3; channel++) {
      const background = this.pixels[offset + channel]!;
      this.pixels[offset + channel] = Math.round(background + (color[channel]! - background) * a);
    }
  }

  fillRect(x: number, y: number, width: number, height: number, color: RGB, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(WIDTH, Math.ceil(x + width));
    const y1 = Math.min(this.height, Math.ceil(y + height));
    for (let row = y0; row < y1; row++) {
      for (let col = x0; col < x1; col++) this.blendPixel(col, row, color, alpha);
    }
  }

  fillPill(x: number, y: number, width: number, height: number, color: RGB) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const iw = Math.round(width);
    const ih = Math.round(height);
    this.fillRect(ix + 1, iy, iw - 2, ih, color);
    this.fillRect(ix, iy + 1, 1, ih - 2, color);
    this.fillRect(ix + iw - 1, iy + 1, 1, ih - 2, color);
  }

  dashedHLine(
    x0: number, x1: number, y: number, color: RGB, dash = 5, gap = 4, alpha = 0.75,
    skip?: (px: number) => boolean,
  ) {
    const period = dash + gap;
    const py = Math.round(y);
    const start = Math.round(x0);
    const end = Math.round(x1);
    for (let px = start; px <= end; px++) {
      if (skip?.(px)) continue;
      if ((px - start) % period < dash) this.blendPixel(px, py, color, alpha);
    }
  }

  aaLine(x0: number, y0: number, x1: number, y1: number, color: RGB, radius = 1.5) {
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - radius - 1));
    const maxX = Math.min(WIDTH - 1, Math.ceil(Math.max(x0, x1) + radius + 1));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - radius - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + radius + 1));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
        const dist = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
        const coverage = Math.max(0, Math.min(1, radius + 0.5 - dist));
        if (coverage > 0) this.blendPixel(px, py, color, coverage);
      }
    }
  }

  aaDot(cx: number, cy: number, radius: number, color: RGB, alpha = 1) {
    const rCeil = Math.ceil(radius + 1);
    for (let py = Math.floor(cy - rCeil); py <= Math.ceil(cy + rCeil); py++) {
      for (let px = Math.floor(cx - rCeil); px <= Math.ceil(cx + rCeil); px++) {
        const dist = Math.hypot(px - cx, py - cy);
        const coverage = Math.max(0, Math.min(1, radius + 0.5 - dist));
        if (coverage > 0) this.blendPixel(px, py, color, coverage * alpha);
      }
    }
  }

  areaFillPolyline(
    pts: readonly { x: number; y: number }[], plotLeft: number, plotRight: number,
    plotTop: number, plotBottom: number, color: RGB, topAlpha: number,
  ) {
    if (topAlpha <= 0 || pts.length < 2) return;
    const colTop = new Map<number, number>();
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const xStart = Math.max(plotLeft, Math.round(Math.min(a.x, b.x)));
      const xEnd = Math.min(plotRight, Math.round(Math.max(a.x, b.x)));
      for (let px = xStart; px <= xEnd; px++) {
        const t = b.x === a.x ? 0 : Math.max(0, Math.min(1, (px - a.x) / (b.x - a.x)));
        const y = a.y + t * (b.y - a.y);
        const prev = colTop.get(px);
        if (prev === undefined || y < prev) colTop.set(px, y);
      }
    }
    const totalH = Math.max(1, plotBottom - plotTop);
    for (const [px, rawTopY] of colTop.entries()) {
      const topY = Math.max(plotTop, Math.min(plotBottom, rawTopY));
      const yStart = Math.ceil(topY);
      for (let py = yStart; py < plotBottom; py++) {
        const rel = 1 - (py - topY) / totalH;
        const alpha = topAlpha * Math.max(0, rel * rel);
        if (alpha > 0.004) this.blendPixel(px, py, color, alpha);
      }
    }
  }

  text(value: string, x: number, baseline: number, color: RGB, align: "left" | "center" | "right" = "left") {
    const clean = asciiLabel(value);
    const glyphs = [...clean].map(glyphFor);
    const width = glyphs.reduce((sum, glyph) => sum + glyph.advance, 0);
    let cursor = Math.round(x - (align === "right" ? width : align === "center" ? width / 2 : 0));
    const baseY = Math.round(baseline);
    for (const glyph of glyphs) {
      for (let row = 0; row < glyph.rows; row++) {
        const py = baseY - glyph.top + row;
        for (let column = 0; column < glyph.width; column++) {
          const px = cursor + glyph.left + column;
          const alpha = glyph.alpha[row * glyph.width + column]!;
          if (alpha > 0) this.blendPixel(px, py, color, alpha / 255);
        }
      }
      cursor += glyph.advance;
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
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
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
  if (price >= 1e9) return `${Number((price / 1e9).toPrecision(3))}B`;
  if (price >= 1e6) return `${Number((price / 1e6).toPrecision(3))}M`;
  if (price >= 1e3) return `${Number((price / 1e3).toPrecision(3))}K`;
  if (price >= 100) return `${Math.round(price)}`;
  if (price >= 10) return Number(price.toFixed(1)).toString();
  return Number(price.toPrecision(3)).toString();
}

function computeScale(min: number, max: number) {
  // Use normalized [0, 1] scale when numbers are extreme or flat to keep tick math finite.
  if (max > 1e15 || max <= 0 || min === max) {
    const low = max > 0 ? min / max : 0;
    const pad = Math.max(0.000001, low === 1 ? 0.08 : (1 - low) * 0.12);
    const yMin = Math.max(0, low - pad);
    const yMax = Math.min(1 + pad, Number.MAX_VALUE / Math.max(1, max));
    const ticks = Array.from({ length: 4 }, (_, i) => {
      const norm = yMin + (yMax - yMin) * i / 3;
      return { norm, label: compactPrice(Math.min(Number.MAX_VALUE, norm * max)) };
    });
    return {
      normOf: (price: number) => (price / max - yMin) / Math.max(1e-12, yMax - yMin),
      ticks: ticks.map(({ norm, label }) => ({
        pos: (norm - yMin) / Math.max(1e-12, yMax - yMin),
        label,
      })),
    };
  }
  const pad = Math.max(1e-9, (max - min) * 0.1);
  const rawMin = Math.max(0, min - pad);
  const rawMax = max + pad;
  const span = Math.max(1e-9, rawMax - rawMin);
  const roughStep = span / 3;
  const mag = 10 ** Math.floor(Math.log10(roughStep));
  const normStep = roughStep / mag;
  const mult = normStep <= 1 ? 1 : normStep <= 2 ? 2 : normStep <= 2.5 ? 2.5 : normStep <= 5 ? 5 : 10;
  const step = mult * mag;
  const yMin = Math.floor(rawMin / step) * step;
  const yMax = Math.ceil(rawMax / step) * step;
  const ticks: { pos: number; label: string }[] = [];
  for (let v = yMin; v <= yMax + step * 1e-6 && ticks.length < 8; v += step) {
    const rounded = Number(v.toPrecision(10));
    ticks.push({ pos: (rounded - yMin) / Math.max(1e-12, yMax - yMin), label: compactPrice(rounded) });
  }
  return {
    normOf: (price: number) => (price - yMin) / Math.max(1e-12, yMax - yMin),
    ticks,
  };
}

/** Render observed and confirmed unchanged prices in a compact 800x240 V3 chart, leaving gaps unconnected. */
export function renderMarketChart(
  history: PriceHistory, timezone: string, color: number, title?: string, options: MarketChartOptions = {},
): PngAttachment | null {
  const valid = history.points.filter((point) => point.quote === history.quote &&
    Number.isFinite(point.at) && point.at >= 0 && point.at <= 8.64e15 &&
    Number.isFinite(point.price) && point.price > 0)
    .map(point => ({ at: point.at, hour: historyPointHour(point), price: point.price, timeBasis: point.timeBasis }))
    .filter(({ hour }) => Number.isSafeInteger(hour) && hour >= 0 && hour * HOUR <= 8.64e15)
    .sort((a, b) => a.hour - b.hour || a.at - b.at);
  if (valid.length < 2) return null;
  if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw Error("Invalid chart accent color");
  const firstHour = valid[0]!.hour;
  const firstAt = firstHour * HOUR, lastAt = valid[valid.length - 1]!.hour * HOUR;
  if (lastAt <= firstAt) return null;

  const tickDate = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    ...(lastAt - firstAt <= 48 * HOUR
      ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }
      : { month: "short", day: "numeric" }),
  });

  let dataMin = Infinity, dataMax = -Infinity;
  let firstObservedAt = Infinity, lastObservedAt = -Infinity;
  let minPt = valid[0]!, maxPt = valid[0]!;
  for (const point of valid) {
    firstObservedAt = Math.min(firstObservedAt, point.at);
    lastObservedAt = Math.max(lastObservedAt, point.at);
    if (point.price < dataMin) { dataMin = point.price; minPt = point; }
    if (point.price > dataMax) { dataMax = point.price; maxPt = point; }
  }

  const baseline = typeof options.baseline === "number" && Number.isFinite(options.baseline) && options.baseline > 0
    ? options.baseline : null;
  const boundMin = baseline !== null ? Math.min(dataMin, baseline) : dataMin;
  const boundMax = baseline !== null ? Math.max(dataMax, baseline) : dataMax;

  const scale = computeScale(boundMin, boundMax);
  const maxYLabelWidth = Math.max(...scale.ticks.map(({ label }) => measureText(label)));
  const plotLeft = Math.max(76, Math.min(132, maxYLabelWidth + 18));
  const plotRight = PLOT_RIGHT;
  const plotTop = PLOT_TOP;
  const plotBottom = PLOT_BOTTOM;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const xOf = (at: number) => plotLeft + (at - firstAt) / (lastAt - firstAt) * plotWidth;
  const yOf = (price: number) => plotBottom - Math.max(0, Math.min(1, scale.normOf(price))) * plotHeight;

  const raster = new Raster(HEIGHT);
  raster.fillRect(plotLeft, plotTop, plotWidth, plotHeight, colors.panel);

  const rgb: RGB = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
  const luminance = (value: RGB) => value.reduce((sum, component, index) => {
    const srgb = component / 255;
    return sum + [0.2126, 0.7152, 0.0722][index]! *
      (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
  }, 0);
  const accent: RGB = (luminance(rgb) + 0.05) / (luminance(colors.panel) + 0.05) >= 3
    ? rgb : [Math.max(112, rgb[0]), Math.max(112, rgb[1]), Math.max(112, rgb[2])];
  const unit = quoteUnit(history.quote);
  const latest = valid[valid.length - 1]!;

  // Compact top header bar
  raster.fillRect(18, 10, 4, 21, accent);
  const headerPrice = options.headerPrice ?? formatAmount(latest.price, history.quote);
  const headerDelta = options.headerDelta ?? null;
  const rightStr = headerDelta ? `${headerPrice}  ${headerDelta.text}` : headerPrice;
  const rightW = measureText(rightStr);
  const heading = title ?? `Price (${unit})`;
  raster.text(fitTitle(heading, WIDTH - 64 - rightW), 30, 27, colors.text, "left");
  if (headerDelta) {
    const deltaW = measureText(headerDelta.text);
    const deltaColor = headerDelta.positive ? colors.rise : colors.fall;
    raster.text(headerDelta.text, WIDTH - 18, 27, deltaColor, "right");
    raster.text(headerPrice, WIDTH - 18 - deltaW - 12, 27, colors.text, "right");
  } else {
    raster.text(headerPrice, WIDTH - 18, 27, colors.text, "right");
  }

  // Merge missing hours at pixel resolution so even a heavily gapped series draws in bounded time.
  const gapEdges = new Float64Array(plotWidth + 2);
  for (const gap of history.gaps) {
    const start = Math.max(firstAt, (gap.fromHour - 0.5) * HOUR);
    const end = Math.min(lastAt, (gap.toHour + 0.5) * HOUR);
    if (end <= start) continue;
    const left = Math.max(0, Math.round(xOf(start)) - plotLeft);
    const right = Math.min(plotWidth, Math.round(xOf(end)) - plotLeft);
    if (right < left) continue;
    gapEdges[left]!++;
    gapEdges[right + 1]!--;
  }
  const gapMask = new Uint8Array(plotWidth + 1);
  let gapDepth = 0;
  let hasGaps = false;
  for (let column = 0; column <= plotWidth; column++) {
    gapDepth += gapEdges[column]!;
    if (gapDepth > 0) {
      gapMask[column] = 1;
      hasGaps = true;
    }
  }
  const isGapX = (px: number) => {
    const col = px - plotLeft;
    return col >= 0 && col <= plotWidth && gapMask[col] === 1;
  };

  // Compact legend row (with attribution in top-right, away from Fluxer's bottom-right ALT badge)
  let legX = plotLeft;
  raster.fillRect(legX, 40, 10, 10, accent);
  raster.text(unit, legX + 16, 51, colors.text, "left");
  legX += 16 + measureText(unit) + 20;
  if (baseline !== null) {
    raster.dashedHLine(legX, legX + 16, 45, colors.base, 4, 3, 0.95);
    raster.text("Base", legX + 22, 51, colors.base, "left");
    legX += 22 + measureText("Base") + 20;
  }
  if (hasGaps) {
    raster.fillRect(legX, 39, 13, 12, colors.grid);
    raster.fillRect(legX + 1, 40, 11, 10, colors.gap);
    raster.text("Gap", legX + 19, 51, colors.muted, "left");
  }
  raster.text(marketDataAttribution, plotRight, 51, colors.muted, "right");

  // Vertical X grid lines + 5 date ticks
  const tickCount = 5;
  for (let i = 0; i < tickCount; i++) {
    const at = firstAt + (lastAt - firstAt) * i / (tickCount - 1);
    const px = Math.round(xOf(at));
    if (i > 0 && i < tickCount - 1) raster.fillRect(px, plotTop, 1, plotHeight, colors.gridV);
    raster.fillRect(px, plotBottom, 1, 4, colors.muted);
    const align = i === 0 ? "left" : i === tickCount - 1 ? "right" : "center";
    raster.text(tickDate.format(at), px, 231, colors.muted, align);
  }

  // Horizontal Y grid lines + nice ticks
  for (const { pos, label } of scale.ticks) {
    const py = Math.round(plotBottom - pos * plotHeight);
    if (py < plotTop - 2 || py > plotBottom + 2) continue;
    raster.fillRect(plotLeft, py, plotWidth, 1, colors.grid);
    raster.text(label, plotLeft - 8, py + 6, colors.muted, "right");
  }

  // Paint solid gap columns on top of grid so gaps remain visually distinct and unbroken.
  for (let column = 0; column <= plotWidth; column++) {
    if (gapMask[column] === 1) {
      raster.fillRect(plotLeft + column, plotTop, 1, plotHeight, colors.gap);
    }
  }

  // Segment points by contiguous hours (never bridge across gaps).
  let segment = 0;
  let previousHour = firstHour;
  const rawPoints = valid.map(({ hour, price }) => {
    if (hour > previousHour + 1) segment++;
    previousHour = hour;
    return { at: hour * HOUR, price, segment };
  });
  const sampled = aggregate(rawPoints, MAX_RENDER_POINTS);
  const polylines: { x: number; y: number }[][] = [];
  let currentLine: { x: number; y: number }[] = [];
  let currentSeg = -1;
  for (const point of sampled) {
    if (point.segment !== currentSeg) {
      if (currentLine.length) polylines.push(currentLine);
      currentLine = [];
      currentSeg = point.segment;
    }
    currentLine.push({ x: xOf(point.at), y: yOf(point.price) });
  }
  if (currentLine.length) polylines.push(currentLine);

  // Subtle 10% area fill strictly within connected segments (never across gaps)
  for (const line of polylines) {
    raster.areaFillPolyline(line, plotLeft, plotRight, plotTop, plotBottom, accent, 0.1);
  }

  // Dashed baseline guide (skipping gaps)
  let baseY: number | null = null;
  if (baseline !== null) {
    baseY = Math.round(yOf(baseline));
    raster.dashedHLine(plotLeft, plotRight, baseY, colors.base, 6, 4, 0.85, isGapX);
  }

  // Smooth anti-aliased price curve
  for (const line of polylines) {
    if (line.length === 1) {
      raster.aaDot(line[0]!.x, line[0]!.y, 1.8, accent);
    } else {
      for (let i = 1; i < line.length; i++) {
        raster.aaLine(line[i - 1]!.x, line[i - 1]!.y, line[i]!.x, line[i]!.y, accent, 1.5);
      }
    }
  }

  // Latest price subtle horizontal guide (skipping gaps) + marker dot
  const nowX = xOf(latest.hour * HOUR);
  const nowY = Math.round(yOf(latest.price));
  raster.dashedHLine(plotLeft, plotRight, nowY, accent, 3, 4, 0.45, isGapX);
  raster.aaDot(nowX, nowY, 5.0, colors.background);
  raster.aaDot(nowX, nowY, 3.4, [255, 255, 255]);

  // Right-gutter pills (overlap-guarded)
  const pillX = plotRight + 6;
  const pillW = 74;
  const pillH = 22;
  let nowPillY = Math.max(plotTop + 11, Math.min(plotBottom - 11, nowY));
  if (baseY !== null && baseline !== null) {
    let basePillY = Math.max(plotTop + 11, Math.min(plotBottom - 11, baseY));
    if (Math.abs(nowPillY - basePillY) < 25) {
      if (nowPillY <= basePillY) {
        nowPillY = Math.max(plotTop + 11, basePillY - 25);
        basePillY = Math.min(plotBottom - 11, nowPillY + 25);
      } else {
        basePillY = Math.max(plotTop + 11, nowPillY - 25);
        nowPillY = Math.min(plotBottom - 11, basePillY + 25);
      }
    }
    raster.fillPill(pillX, basePillY - 11, pillW, pillH, colors.baseBg);
    raster.text(compactPrice(baseline), pillX + pillW / 2, basePillY + 6, colors.base, "center");
  }
  raster.fillPill(pillX, nowPillY - 11, pillW, pillH, accent);
  raster.text(compactPrice(latest.price), pillX + pillW / 2, nowPillY + 6, colors.background, "center");

  // High / Low markers when series is not flat
  if (dataMax > dataMin) {
    const hx = xOf(maxPt.hour * HOUR);
    const hy = yOf(maxPt.price);
    raster.aaDot(hx, hy, 4.0, colors.background);
    raster.aaDot(hx, hy, 2.7, colors.rise);
    const hiAlign = hx > plotRight - 80 ? "right" : hx < plotLeft + 80 ? "left" : "center";
    const hiTextY = hy - 8 >= plotTop + 18 ? hy - 8 : hy + 21;
    raster.text(`H ${compactPrice(maxPt.price)}`, hx, hiTextY, colors.rise, hiAlign);

    const lx = xOf(minPt.hour * HOUR);
    const ly = yOf(minPt.price);
    raster.aaDot(lx, ly, 4.0, colors.background);
    raster.aaDot(lx, ly, 2.7, colors.fall);
    const loAlign = lx > plotRight - 80 ? "right" : lx < plotLeft + 80 ? "left" : "center";
    const loTextY = ly + 21 <= plotBottom - 4 ? ly + 21 : ly - 8;
    raster.text(`L ${compactPrice(minPt.price)}`, lx, loTextY, colors.fall, loAlign);
  }

  const coverage = `${formatTime(firstObservedAt, timezone)} to ${formatTime(lastObservedAt, timezone)}`;
  const validations = valid.filter(({ timeBasis }) => timeBasis === "revalidated").length;
  const evidence = `${valid.length - validations} observations` +
    (validations ? ` and ${validations} unchanged checks` : "");
  return {
    filename: "market-history.png",
    bytes: raster.png(),
    description: `${title ? `${title} — ` : ""}${history.quote === "chaos" ? "Chaos Orb" : history.quote === "divine" ? "Divine Orb" : "Exalted Orb"} price chart, ${evidence}, available ${coverage}. Gaps are shown without connecting prices. ${marketDataAttribution}.`,
  };
}

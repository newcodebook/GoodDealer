// Draws GoodDealer's 12 family share images (1200x630) and square logo (512x512) with Node built-ins only.
//
//   node scripts/generate-marketing-og-images.mjs           write apps/marketing-web/public/og/*.png
//   node scripts/generate-marketing-og-images.mjs --check   fail if any committed PNG is out of date
//
// Colors come from packages/ui/src/tokens/colors.css and the Coin Seal from mark.svg.
// Text outlines live in scripts/marketing-og-glyphs.json so output is pixel-identical across OSes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const root = resolve(import.meta.dirname, "..");
const publicDirectory = resolve(root, "apps/marketing-web/public");
const outputDirectory = resolve(publicDirectory, "og");
const ogWidth = 1200;
const ogHeight = 630;
const logoSize = 512;
const samples = 4;

export const OG_FAMILIES = Object.freeze(["home", "products", "platforms", "pricing", "security", "guides"]);
export const OG_LOCALES = Object.freeze(["en", "zh"]);

const tokens = readFileSync(resolve(root, "packages/ui/src/tokens/colors.css"), "utf8");
const markSvg = readFileSync(resolve(root, "packages/ui/src/assets/logo/mark.svg"), "utf8");
const faviconSvg = readFileSync(resolve(root, "packages/ui/src/assets/logo/favicon.svg"));
const glyphDocument = JSON.parse(readFileSync(resolve(root, "scripts/marketing-og-glyphs.json"), "utf8"));

const parseHex = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
function token(name) {
  const value = tokens.match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})\\b`, "u"))?.[1];
  if (!value) throw new Error(`Token ${name} is missing from colors.css`);
  return parseHex(value);
}

/** Flattens an SVG path (M L H V A C Z, absolute) into closed polygons. */
function flatten(path, { x: offsetX = 0, y: offsetY = 0, scale = 1 } = {}) {
  const polygons = [];
  let polygon = [];
  let x = 0;
  let y = 0;
  const push = (nextX, nextY) => {
    x = nextX;
    y = nextY;
    polygon.push([offsetX + x * scale, offsetY + y * scale]);
  };
  for (const [, command, rest] of path.matchAll(/([MLHVACZ])([^MLHVACZ]*)/gu)) {
    const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/gu) ?? []).map(Number);
    if (command === "M" || command === "Z") {
      if (polygon.length > 2) polygons.push(polygon);
      polygon = [];
      if (command === "M") push(n[0], n[1]);
    } else if (command === "L") push(n[0], n[1]);
    else if (command === "H") push(n[0], y);
    else if (command === "V") push(x, n[0]);
    else if (command === "C") {
      const [x0, y0] = [x, y];
      for (let step = 1; step <= 14; step += 1) {
        const u = step / 14;
        const v = 1 - u;
        const at = (a, b, c, d) => v ** 3 * a + 3 * v * v * u * b + 3 * v * u * u * c + u ** 3 * d;
        push(at(x0, n[0], n[2], n[4]), at(y0, n[1], n[3], n[5]));
      }
    } else if (command === "A") {
      if (n.length !== 7 || !n.every(Number.isFinite)) {
        throw new Error(`Invalid SVG arc parameters: ${rest.trim()}`);
      }
      const [rx, ry, , largeArc, sweep, endX, endY] = n;
      if (Math.abs(rx - ry) >= 0.001) {
        throw new Error(`SVG arc must be circular (rx=${rx}, ry=${ry})`);
      }
      if (largeArc !== 0 && largeArc !== 1) {
        throw new Error(`SVG arc large-arc-flag must be 0 or 1 (got ${largeArc})`);
      }
      if (sweep !== 0 && sweep !== 1) {
        throw new Error(`SVG arc sweep-flag must be 0 or 1 (got ${sweep})`);
      }
      const chord = Math.hypot(endX - x, endY - y);
      if (Math.abs(chord - 2 * rx) >= 0.01) {
        throw new Error(`SVG arc must be a semicircle (chord=${chord}, diameter=${2 * rx})`);
      }
      const radius = rx;
      const centerX = (x + endX) / 2;
      const centerY = (y + endY) / 2;
      const start = Math.atan2(y - centerY, x - centerX);
      for (let step = 1; step <= 96; step += 1) {
        const angle = start + (sweep ? 1 : -1) * Math.PI * (step / 96);
        push(centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle));
      }
    } else {
      throw new Error(`Unsupported SVG path command: ${command}`);
    }
  }
  if (polygon.length > 2) polygons.push(polygon);
  return polygons;
}

const rectangle = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];

function fill(pixels, width, height, polygons, paint, { alpha = 1, evenOdd = false } = {}) {
  const edges = polygons
    .flatMap((points) => points.map((from, index) => [from, points[(index + 1) % points.length]]))
    .filter(([from, to]) => from[1] !== to[1]);
  if (edges.length === 0) return;
  const top = Math.max(0, Math.floor(Math.min(...edges.flat().map((point) => point[1]))));
  const bottom = Math.min(height, Math.ceil(Math.max(...edges.flat().map((point) => point[1]))));
  const coverage = new Float64Array(width + 1);
  for (let row = top; row < bottom; row += 1) {
    coverage.fill(0);
    for (let sample = 0; sample < samples; sample += 1) {
      const scan = row + (sample + 0.5) / samples;
      const crossings = [];
      for (const [[x0, y0], [x1, y1]] of edges) {
        if (scan < Math.min(y0, y1) || scan >= Math.max(y0, y1)) continue;
        crossings.push([x0 + ((scan - y0) / (y1 - y0)) * (x1 - x0), y1 > y0 ? 1 : -1]);
      }
      crossings.sort((a, b) => a[0] - b[0]);
      let winding = 0;
      for (let index = 0; index < crossings.length - 1; index += 1) {
        winding += evenOdd ? 1 : crossings[index][1];
        if (evenOdd ? winding % 2 === 0 : winding === 0) continue;
        const from = Math.max(0, crossings[index][0]);
        const to = Math.min(width, crossings[index + 1][0]);
        for (let column = Math.floor(from); column < to; column += 1) {
          coverage[column] += (Math.min(to, column + 1) - Math.max(from, column)) / samples;
        }
      }
    }
    for (let column = 0; column < width; column += 1) {
      const amount = Math.min(1, coverage[column]) * (typeof alpha === "number" ? alpha : alpha(column, row));
      if (amount <= 0) continue;
      const color = paint(column, row);
      const at = (row * width + column) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        pixels[at + channel] += (color[channel] - pixels[at + channel]) * amount;
      }
    }
  }
}

const mix = (a, b, amount) => a.map((channel, index) => channel + (b[index] - channel) * amount);

function sandGradient(svg, left, top, size) {
  const stops = [...svg.matchAll(/offset="([\d.]+)" stop-color="(#[0-9A-Fa-f]{6})"/gu)]
    .map(([, offset, color]) => [Number(offset), parseHex(color)]);
  const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => Number(svg.match(new RegExp(`${name}="([\\d.]+)"`, "u"))[1]));
  const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  return (x, y) => {
    const position = (((x - left) / size - x1) * (x2 - x1) + ((y - top) / size - y1) * (y2 - y1)) / length;
    const next = stops.findIndex(([offset]) => offset >= position);
    if (next === 0) return stops[0][1];
    if (next === -1) return stops.at(-1)[1];
    const [from, to] = [stops[next - 1], stops[next]];
    return mix(from[1], to[1], (position - from[0]) / (to[0] - from[0]));
  };
}

function drawCoinSeal(pixels, width, height, left, top, size) {
  const ink = token("--gd-ink");
  const flat = (color) => () => color;
  const markPath = markSvg.match(/<path[^>]*\sd="([^"]+)"/u)[1];
  const box = { x: left, y: top, scale: size / 120 };
  fill(pixels, width, height, [flatten(markPath, box)[0]], flat(ink));
  fill(
    pixels,
    width,
    height,
    flatten(markPath, box),
    sandGradient(markSvg, left + size * (14 / 120), top + size * (14 / 120), size * (92 / 120)),
    { evenOdd: true },
  );
}

export function drawShareImage(family, locale) {
  const ink = token("--gd-ink");
  const line = token("--gd-line-strong");
  const gold = token("--gd-gold");
  const blue = token("--gd-blue");
  const text = token("--gd-text");
  const muted = token("--gd-text-muted");
  const pixels = new Float64Array(ogWidth * ogHeight * 3);
  for (let at = 0; at < pixels.length; at += 1) pixels[at] = ink[at % 3];
  const flat = (color) => () => color;

  // Drafting grid fading out towards headline side; subtle accent line differentiates families.
  const fade = (x) => Math.max(0, Math.min(0.75, (x - 560) / 640));
  for (let x = 48; x < ogWidth; x += 48) fill(pixels, ogWidth, ogHeight, rectangle(x, 0, 1, ogHeight), flat(line), { alpha: fade });
  for (let y = 27; y < ogHeight; y += 48) fill(pixels, ogWidth, ogHeight, rectangle(560, y, ogWidth - 560, 1), flat(line), { alpha: fade });
  const accent = family === "security" || family === "platforms" ? blue : gold;
  fill(pixels, ogWidth, ogHeight, rectangle(0, 0, ogWidth, 4), flat(accent));

  drawCoinSeal(pixels, ogWidth, ogHeight, 796, 131, 368);

  const lines = glyphDocument.families?.[family]?.[locale];
  if (!lines) throw new Error(`Missing glyph outlines for ${family}/${locale}`);
  const [first, second, lead, domain] = lines;
  if (!(typeof lead.width === "number" && Number.isFinite(lead.width) && lead.width < 700)) {
    throw new Error(`OG lead line width for ${family}/${locale} must be < 700px (got ${lead.width})`);
  }
  const baselines = locale === "en" ? [262, 338, 412] : [254, 348, 422];
  fill(pixels, ogWidth, ogHeight, flatten(first.path, { x: 72, y: baselines[0] }), flat(text));
  fill(pixels, ogWidth, ogHeight, flatten(second.path, { x: 72, y: baselines[1] }), flat(text));
  fill(pixels, ogWidth, ogHeight, flatten(lead.path, { x: 74, y: baselines[2] }), flat(muted));
  fill(pixels, ogWidth, ogHeight, rectangle(74, 533, 11, 11), flat(gold));
  fill(pixels, ogWidth, ogHeight, flatten(domain.path, { x: 99, y: 547 }), flat(gold));

  return Uint8Array.from(pixels, Math.round);
}

export function drawSquareLogo() {
  const ink = token("--gd-ink");
  const line = token("--gd-line-strong");
  const pixels = new Float64Array(logoSize * logoSize * 3);
  for (let at = 0; at < pixels.length; at += 1) pixels[at] = ink[at % 3];
  const flat = (color) => () => color;
  for (let x = 64; x < logoSize; x += 64) fill(pixels, logoSize, logoSize, rectangle(x, 0, 1, logoSize), flat(line), { alpha: 0.35 });
  for (let y = 64; y < logoSize; y += 64) fill(pixels, logoSize, logoSize, rectangle(0, y, logoSize, 1), flat(line), { alpha: 0.35 });
  drawCoinSeal(pixels, logoSize, logoSize, 64, 64, 384);
  return Uint8Array.from(pixels, Math.round);
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const frame = Buffer.alloc(body.length + 8);
  frame.writeUInt32BE(data.length, 0);
  body.copy(frame, 4);
  frame.writeUInt32BE(crc32(body), body.length + 4);
  return frame;
}

export function encodePng(pixels, width, height) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (stride + 1)] = 2;
    for (let at = 0; at < stride; at += 1) {
      const above = row === 0 ? 0 : pixels[(row - 1) * stride + at];
      raw[row * (stride + 1) + 1 + at] = pixels[row * stride + at] - above;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Walks PNG chunks properly (handles arbitrary metadata chunks and multi-IDAT streams). */
export function scanlines(png) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (png.length < 8 || !png.subarray(0, 8).equals(signature)) {
    throw new Error("Invalid PNG signature");
  }
  const idat = [];
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > png.length) throw new Error("Truncated PNG chunk");
    if (type === "IDAT") idat.push(png.subarray(dataStart, dataEnd));
    offset = dataEnd + 4;
    if (type === "IEND") break;
  }
  if (idat.length === 0) throw new Error("PNG contains no IDAT chunks");
  return inflateSync(Buffer.concat(idat));
}

export function drawAppIcon(size) {
  const ink = token("--gd-ink");
  const pixels = new Float64Array(size * size * 3);
  for (let at = 0; at < pixels.length; at += 1) pixels[at] = ink[at % 3];
  const pad = Math.round(size * 0.125);
  drawCoinSeal(pixels, size, size, pad, pad, size - pad * 2);
  return Uint8Array.from(pixels, Math.round);
}

export function encodeIco(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  let offset = headerSize;
  const payloads = [];
  for (let index = 0; index < count; index += 1) {
    const { size, png } = entries[index];
    const base = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, base);
    header.writeUInt8(size >= 256 ? 0 : size, base + 1);
    header.writeUInt8(0, base + 2);
    header.writeUInt8(0, base + 3);
    header.writeUInt16LE(1, base + 4);
    header.writeUInt16LE(24, base + 6);
    header.writeUInt32LE(png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    payloads.push(png);
    offset += png.length;
  }
  return Buffer.concat([header, ...payloads]);
}

function icoPngScanlines(ico) {
  if (!Buffer.isBuffer(ico) || ico.length < 6 || ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
    throw new Error("Invalid ICO header");
  }
  const count = ico.readUInt16LE(4);
  if (count < 1 || ico.length < 6 + count * 16) throw new Error("Truncated ICO directory");
  const list = [];
  for (let index = 0; index < count; index += 1) {
    const base = 6 + index * 16;
    const size = ico.readUInt32LE(base + 8);
    const offset = ico.readUInt32LE(base + 12);
    if (offset + size > ico.length) throw new Error("Truncated ICO image payload");
    list.push(scanlines(ico.subarray(offset, offset + size)));
  }
  return list;
}

function outputs() {
  const list = [];
  for (const family of OG_FAMILIES) {
    for (const locale of OG_LOCALES) {
      list.push({
        path: resolve(outputDirectory, `og-${family}-${locale}.png`),
        kind: "png",
        draw: () => encodePng(drawShareImage(family, locale), ogWidth, ogHeight),
      });
    }
  }
  list.push({
    path: resolve(outputDirectory, "logo-512.png"),
    kind: "png",
    draw: () => encodePng(drawSquareLogo(), logoSize, logoSize),
  });
  const icon32 = () => encodePng(drawAppIcon(32), 32, 32);
  const icon48 = () => encodePng(drawAppIcon(48), 48, 48);
  list.push(
    {
      path: resolve(publicDirectory, "favicon-48.png"),
      kind: "png",
      draw: icon48,
    },
    {
      path: resolve(publicDirectory, "favicon-192.png"),
      kind: "png",
      draw: () => encodePng(drawAppIcon(192), 192, 192),
    },
    {
      path: resolve(publicDirectory, "apple-touch-icon.png"),
      kind: "png",
      draw: () => encodePng(drawAppIcon(180), 180, 180),
    },
    {
      path: resolve(publicDirectory, "favicon.ico"),
      kind: "ico",
      draw: () => encodeIco([
        { size: 32, png: icon32() },
        { size: 48, png: icon48() },
      ]),
    },
    {
      path: resolve(publicDirectory, "favicon.svg"),
      kind: "raw",
      draw: () => faviconSvg,
    },
  );
  return list;
}

if (process.argv[1] === import.meta.filename) {
  const check = process.argv.includes("--check");
  for (const item of outputs()) {
    const data = item.draw();
    if (check) {
      const current = readFileSync(item.path);
      let matches = false;
      if (item.kind === "png") {
        matches = scanlines(current).equals(scanlines(data));
      } else if (item.kind === "ico") {
        const a = icoPngScanlines(current);
        const b = icoPngScanlines(data);
        matches = a.length === b.length && a.every((buf, idx) => buf.equals(b[idx]));
      } else {
        matches = current.equals(data);
      }
      if (!matches) {
        console.error(`${item.path} is out of date. Run: node scripts/generate-marketing-og-images.mjs`);
        process.exitCode = 1;
      }
      continue;
    }
    mkdirSync(dirname(item.path), { recursive: true });
    writeFileSync(item.path, data);
    console.log(`${item.path} ${data.length} bytes`);
  }
}

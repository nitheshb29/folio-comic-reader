import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

/**
 * Optional port adapter: set FOLIO_PORT_ADAPTER=/abs/path/to/adapter.mjs to run
 * the regression suite directly against the Expo React Native port's modules.
 * Missing exports fall back to the web reference oracle and record which symbol
 * ran against the reference vs the live port.
 */
let loadedAdapter = null;
if (process.env.FOLIO_PORT_ADAPTER) {
  loadedAdapter = await import(pathToFileURL(process.env.FOLIO_PORT_ADAPTER).href);
}

export function resolvePortSymbol(name, fallback) {
  if (loadedAdapter && typeof loadedAdapter[name] === "function") {
    return { fn: loadedAdapter[name], source: "port" };
  }
  if (loadedAdapter && loadedAdapter[name] !== undefined) {
    return { fn: loadedAdapter[name], source: "port" };
  }
  return { fn: fallback, source: "reference" };
}

// --- src/format-shared.ts ---

export const LIMITS = {
  maxPages: 5_000,
  maxArchiveEntries: 10_000,
  maxCbzFileBytes: 2 * 1024 * 1024 * 1024,
  maxCbrFileBytes: 256 * 1024 * 1024,
  maxPdfFileBytes: 1 * 1024 * 1024 * 1024,
  maxPageBlobBytes: 50 * 1024 * 1024,
  maxCbrCacheBytes: 24 * 1024 * 1024,
  maxPdfCanvasSide: 4_096,
  maxPdfCanvasPixels: 12_000_000,
  pdfRangeChunkSize: 256 * 1024,
};

export class ComicFormatError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = "ComicFormatError";
    this.code = code;
  }
}

const IMAGE_MIME_BY_EXT = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
]);

const IGNORED_BASENAMES = new Set([
  "thumbs.db",
  "desktop.ini",
  ".ds_store",
  ".nomedia",
]);

const AVIF_BRANDS = new Set([
  "avif",
  "avis",
  "mif1",
  "msf1",
  "miaf",
  "heic",
  "heix",
]);

export function normalizeArchivePath(path) {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export function getExtension(path) {
  const slash = path.lastIndexOf("/");
  const base = slash === -1 ? path : path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot).toLowerCase();
}

export function isComicImagePath(rawPath) {
  const path = normalizeArchivePath(rawPath);
  if (!path || path.endsWith("/")) return false;
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "__MACOSX") return false;
  }
  const base = segments[segments.length - 1] ?? "";
  const lowerBase = base.toLowerCase();
  if (
    !base ||
    base.startsWith(".") ||
    base.startsWith("._") ||
    IGNORED_BASENAMES.has(lowerBase)
  ) {
    return false;
  }
  return IMAGE_MIME_BY_EXT.has(getExtension(base));
}

function isDigit(code) {
  return code >= 48 && code <= 57;
}

function compareNaturalSegment(a, b) {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  let ia = 0;
  let ib = 0;
  while (ia < la.length && ib < lb.length) {
    const ca = la.charCodeAt(ia);
    const cb = lb.charCodeAt(ib);
    if (isDigit(ca) && isDigit(cb)) {
      let ea = ia;
      while (ea < la.length && isDigit(la.charCodeAt(ea))) ea++;
      let eb = ib;
      while (eb < lb.length && isDigit(lb.charCodeAt(eb))) eb++;
      let za = ia;
      while (za < ea - 1 && la.charCodeAt(za) === 48) za++;
      let zb = ib;
      while (zb < eb - 1 && lb.charCodeAt(zb) === 48) zb++;
      const sigLenA = ea - za;
      const sigLenB = eb - zb;
      if (sigLenA !== sigLenB) return sigLenA - sigLenB;
      for (let offset = 0; offset < sigLenA; offset++) {
        const diff = la.charCodeAt(za + offset) - lb.charCodeAt(zb + offset);
        if (diff !== 0) return diff;
      }
      const fullLenDiff = ea - ia - (eb - ib);
      if (fullLenDiff !== 0) return fullLenDiff;
      ia = ea;
      ib = eb;
      continue;
    }
    if (ca !== cb) return ca - cb;
    ia++;
    ib++;
  }
  if (ia !== la.length || ib !== lb.length) return la.length - lb.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareNaturalPaths(rawA, rawB) {
  const segsA = normalizeArchivePath(rawA).split("/");
  const segsB = normalizeArchivePath(rawB).split("/");
  const len = Math.min(segsA.length, segsB.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareNaturalSegment(segsA[i] ?? "", segsB[i] ?? "");
    if (cmp !== 0) return cmp;
  }
  if (segsA.length !== segsB.length) return segsA.length - segsB.length;
  return rawA < rawB ? -1 : rawA > rawB ? 1 : 0;
}

export function detectComicFormatBytes(bytes, fileName = "") {
  if (bytes.length <= 0) {
    throw new ComicFormatError("empty-file", "The selected file is empty.");
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 1024));
  for (let i = 0; i <= head.length - 5; i++) {
    if (
      head[i] === 0x25 &&
      head[i + 1] === 0x50 &&
      head[i + 2] === 0x44 &&
      head[i + 3] === 0x46 &&
      head[i + 4] === 0x2d
    ) {
      return "pdf";
    }
  }
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b) {
    if (
      (head[2] === 0x03 && head[3] === 0x04) ||
      (head[2] === 0x05 && head[3] === 0x06)
    ) {
      return "cbz";
    }
    if (head[2] === 0x07 && head[3] === 0x08) {
      throw new ComicFormatError(
        "multipart-unsupported",
        "Split or multipart CBZ archives are not supported.",
      );
    }
  }
  if (
    head.length >= 7 &&
    head[0] === 0x52 &&
    head[1] === 0x61 &&
    head[2] === 0x72 &&
    head[3] === 0x21 &&
    head[4] === 0x1a &&
    head[5] === 0x07 &&
    (head[6] === 0x00 ||
      (head.length >= 8 && head[6] === 0x01 && head[7] === 0x00))
  ) {
    return "cbr";
  }
  const ext = getExtension(fileName);
  if (ext === ".cbz" || ext === ".zip") {
    throw new ComicFormatError(
      "corrupt-file",
      "File does not start with a valid ZIP/CBZ header.",
    );
  }
  if (ext === ".cbr" || ext === ".rar") {
    throw new ComicFormatError(
      "corrupt-file",
      "File does not start with a valid RAR/CBR header.",
    );
  }
  if (ext === ".pdf") {
    throw new ComicFormatError(
      "corrupt-file",
      "File does not start with a valid PDF header.",
    );
  }
  throw new ComicFormatError(
    "unsupported-format",
    "Unsupported comic format. Use a standalone unencrypted CBZ, CBR, or PDF file.",
  );
}

function asciiAt(bytes, offset, length) {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i] ?? 0);
  return out;
}

export function sniffImageMime(bytes, path) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 6 && asciiAt(bytes, 0, 4) === "GIF8") {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === "RIFF" &&
    asciiAt(bytes, 8, 4) === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === "ftyp") {
    if (AVIF_BRANDS.has(asciiAt(bytes, 8, 4))) return "image/avif";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  return IMAGE_MIME_BY_EXT.get(getExtension(path)) ?? null;
}

export class ByteBoundedBlobCache {
  constructor(maxBytes) {
    this.maxBytes = maxBytes;
    this.entries = new Map();
    this.totalBytes = 0;
  }
  get(key) {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }
  set(key, value) {
    if (value.size <= 0 || value.size > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.totalBytes -= existing.size;
      this.entries.delete(key);
    }
    while (this.totalBytes + value.size > this.maxBytes && this.entries.size > 0) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      if (evicted !== undefined) this.totalBytes -= evicted.size;
    }
    this.entries.set(key, value);
    this.totalBytes += value.size;
  }
  clear() {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

// --- Minimal ZIP/CBZ reader for fixture verification ---

export function openCbzBuffer(bytes, fileName = "comic.cbz") {
  const format = detectComicFormatBytes(bytes, fileName);
  if (format !== "cbz") {
    throw new ComicFormatError("unsupported-format", `Expected CBZ, got ${format}`);
  }
  if (bytes.length > LIMITS.maxCbzFileBytes) {
    throw new ComicFormatError("file-too-large", "CBZ exceeds max size");
  }
  const buf = Buffer.from(bytes);
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ComicFormatError("corrupt-file", "Missing ZIP EOCD record");
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const pages = [];
  let cursor = cdOffset;
  let seen = 0;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ComicFormatError("corrupt-file", "Corrupt ZIP central directory");
    }
    seen++;
    if (seen > LIMITS.maxArchiveEntries) {
      throw new ComicFormatError("too-many-entries", "Too many archive entries");
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const diskStart = buf.readUInt16LE(cursor + 34);
    const extAttrs = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (diskStart > 0) {
      throw new ComicFormatError("multipart-unsupported", "Multipart CBZ unsupported");
    }
    const isDirectory = name.endsWith("/") || (extAttrs & 0x10) !== 0;
    if (isDirectory || !isComicImagePath(name)) continue;
    if ((flags & 0x0001) !== 0) {
      throw new ComicFormatError("encrypted", "Encrypted CBZ unsupported");
    }
    if (uncompSize <= 0) continue;
    if (uncompSize > LIMITS.maxPageBlobBytes) {
      throw new ComicFormatError("page-too-large", "Page exceeds max size");
    }

    pages.push({ name, method, compSize, uncompSize, localOffset });
    if (pages.length > LIMITS.maxPages) {
      throw new ComicFormatError("too-many-pages", "Too many pages");
    }
  }
  if (pages.length === 0) {
    throw new ComicFormatError("no-pages", "CBZ archive contains no supported comic pages.");
  }
  pages.sort((a, b) => compareNaturalPaths(a.name, b.name));

  return {
    count: pages.length,
    pages: pages.map((p) => p.name),
    extractPage(index) {
      if (!Number.isInteger(index) || index < 0 || index >= pages.length) {
        throw new ComicFormatError("invalid-page-index", `Invalid page index ${index}`);
      }
      const p = pages[index];
      if (buf.readUInt32LE(p.localOffset) !== 0x04034b50) {
        throw new ComicFormatError("corrupt-file", "Invalid local file header");
      }
      const lNameLen = buf.readUInt16LE(p.localOffset + 26);
      const lExtraLen = buf.readUInt16LE(p.localOffset + 28);
      const dataStart = p.localOffset + 30 + lNameLen + lExtraLen;
      const compressed = buf.subarray(dataStart, dataStart + p.compSize);
      const raw = p.method === 0 ? compressed : p.method === 8 ? inflateRawSync(compressed) : null;
      if (!raw) {
        throw new ComicFormatError("corrupt-file", `Unsupported compression method ${p.method}`);
      }
      const mime = sniffImageMime(raw.subarray(0, 16), p.name);
      if (!mime) {
        throw new ComicFormatError("invalid-image", `Invalid image ${p.name}`);
      }
      return { name: p.name, mime, bytes: raw };
    },
  };
}

// --- src/storage.ts ---

const SUPPORTED_FORMATS = new Set(["CBZ", "CBR", "PDF"]);

export function parseFileMeta(fileName) {
  const dot = fileName.lastIndexOf(".");
  const format = dot > 0 ? fileName.slice(dot + 1).toUpperCase() : "";
  if (!SUPPORTED_FORMATS.has(format)) {
    throw new Error("Unsupported comic format. Choose a CBZ, CBR, or PDF file.");
  }
  const stem = fileName.slice(0, dot);
  const title =
    stem.replace(/_+/g, " ").replace(/\s+/g, " ").trim() ||
    fileName.trim() ||
    "Untitled";
  return { title, format };
}

export function clampIndex(index, count) {
  const max = Math.max(0, Math.trunc(count) - 1);
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), max));
}

// --- src/panel-detector.ts ---

export const PANEL_SAMPLE_SIDE = 768;

export function orderPanels(layout, rtl) {
  if (!layout) return [];
  if (!("children" in layout)) return [layout];
  const children =
    rtl && layout.axis === "columns"
      ? [...layout.children].reverse()
      : layout.children;
  return children.flatMap((child) => orderPanels(child, rtl));
}

export function detectPanels({ data, width, height }) {
  if (Math.min(width, height) < 40) return null;

  function tone(offset) {
    const alpha = data[offset + 3] / 255;
    const white = (1 - alpha) * 255;
    const r = data[offset] * alpha + white;
    const g = data[offset + 1] * alpha + white;
    const b = data[offset + 2] * alpha + white;
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    if (min >= 224 && max - min < 32) return 1;
    if (max <= 25) return -1;
    return 0;
  }

  let dark = 0;
  const stride = width + 1;
  const pixels = new Uint32Array(stride * (height + 1));
  for (let x = 0; x < width; x++) {
    dark +=
      Number(tone(x * 4) === -1) +
      Number(tone(((height - 1) * width + x) * 4) === -1);
  }
  for (let y = 1; y < height - 1; y++) {
    dark +=
      Number(tone(y * width * 4) === -1) +
      Number(tone((y * width + width - 1) * 4) === -1);
  }
  const paper = dark > width + height - 2 ? -1 : 1;

  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += Number(tone((y * width + x) * 4) !== paper);
      pixels[(y + 1) * stride + x + 1] = pixels[y * stride + x + 1] + row;
    }
  }

  function ink(left, top, right, bottom) {
    return (
      pixels[bottom * stride + right] -
      pixels[top * stride + right] -
      pixels[bottom * stride + left] +
      pixels[top * stride + left]
    );
  }

  function gutterCuts(box, horizontal, interrupted = false) {
    const start = horizontal ? box.top : box.left;
    const end = horizontal ? box.bottom : box.right;
    const pageLength = horizontal ? height : width;
    const crossLength = horizontal ? box.right - box.left : box.bottom - box.top;
    const minPanel = Math.round(pageLength * (horizontal ? 0.085 : 0.105));
    const reach = Math.max(6, Math.round(pageLength * 0.022));
    const inkLimit = interrupted ? 0.16 : 0.012;
    const projection = new Float32Array(end - start);
    for (let i = start; i < end; i++) {
      projection[i - start] =
        (horizontal
          ? ink(box.left, i, box.right, i + 1)
          : ink(i, box.top, i + 1, box.bottom)) / crossLength;
    }
    function hasArt(from, to) {
      for (let i = from; i < to; i++) if (projection[i] >= 0.26) return true;
      return false;
    }
    const cuts = [];
    let previous = 0;
    for (let i = 0; i < projection.length; ) {
      if (projection[i] > inkLimit) {
        i++;
        continue;
      }
      const gap = i;
      while (i < projection.length && projection[i] <= inkLimit) i++;
      const mid = (gap + i) >> 1;
      if (mid - previous < minPanel || projection.length - mid < minPanel) continue;
      const narrow =
        !interrupted &&
        projection[gap] <= 0.008 &&
        projection[gap - 1] <= 0.33 &&
        projection[i] <= 0.33;
      if (i - gap < 2 && !narrow) continue;
      if (
        !hasArt(Math.max(0, gap - reach), gap) ||
        !hasArt(i, Math.min(projection.length, i + reach))
      )
        continue;
      cuts.push(start + mid);
      previous = mid;
    }
    return cuts;
  }

  function framed(box) {
    let { left, top, right, bottom } = box;
    while (top < bottom && !ink(left, top, right, top + 1)) top++;
    if (top === bottom) return false;
    while (!ink(left, bottom - 1, right, bottom)) bottom--;
    while (!ink(left, top, left + 1, bottom)) left++;
    while (!ink(right - 1, top, right, bottom)) right--;
    const w = right - left;
    const h = bottom - top;
    if (w < width * 0.12 || h < height * 0.09) return false;
    const depth = Math.min(8, Math.max(2, Math.round(Math.min(w, h) * 0.04)));
    let topEdge = 0,
      bottomEdge = 0,
      leftEdge = 0,
      rightEdge = 0;
    for (let i = 0; i < depth; i++) {
      topEdge = Math.max(topEdge, ink(left, top + i, right, top + i + 1));
      bottomEdge = Math.max(bottomEdge, ink(left, bottom - i - 1, right, bottom - i));
      leftEdge = Math.max(leftEdge, ink(left + i, top, left + i + 1, bottom));
      rightEdge = Math.max(rightEdge, ink(right - i - 1, top, right - i, bottom));
    }
    const sides = [topEdge / w, bottomEdge / w, leftEdge / h, rightEdge / h];
    return sides.filter((fraction) => fraction >= 0.56).length >= 3;
  }

  let count = 0;
  function split(box, depth) {
    const { left, top, right, bottom } = box;
    const rows = gutterCuts(box, true);
    const columns = rows.length ? [] : gutterCuts(box, false);
    if (rows.length || columns.length) {
      if (depth >= 5) return null;
      const horizontal = rows.length > 0;
      const boundaries = horizontal ? [top, ...rows, bottom] : [left, ...columns, right];
      const children = [];
      for (let i = 1; i < boundaries.length; i++) {
        const start = boundaries[i - 1];
        const end = boundaries[i];
        const child = split(
          horizontal
            ? { ...box, top: start, bottom: end }
            : { ...box, left: start, right: end },
          depth + 1,
        );
        if (!child) return null;
        children.push(child);
      }
      return { axis: horizontal ? "rows" : "columns", children };
    }
    if (
      ++count > 12 ||
      !framed(box) ||
      gutterCuts(box, true, true).length ||
      gutterCuts(box, false, true).length
    ) {
      return null;
    }
    const overlap = Math.max(width, height) * 0.004;
    return {
      left: Math.max(0, left - overlap) / width,
      top: Math.max(0, top - overlap) / height,
      right: Math.min(width, right + overlap) / width,
      bottom: Math.min(height, bottom + overlap) / height,
    };
  }

  const layout = split({ left: 0, top: 0, right: width, bottom: height }, 0);
  return count > 1 ? layout : null;
}

// --- src/panel-yolo-layout.ts ---

export const YOLO_SIZE = 640;

function area(box) {
  return (box.right - box.left) * (box.bottom - box.top);
}
function intersection(a, b) {
  return (
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  );
}
function union(a, b) {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}
const clamp01 = (n) => Math.max(0, Math.min(1, n));

function suppressOverlaps(detections) {
  const kept = [];
  for (const detection of detections.sort((a, b) => b.score - a.score)) {
    const box = detection.box;
    if (
      kept.some(({ box: other }) => {
        const shared = intersection(box, other);
        return shared / (area(box) + area(other) - shared) > 0.5;
      })
    )
      continue;
    kept.push(detection);
  }
  return kept.map(({ box }) => box);
}

function arrange(groups) {
  if (groups.length === 1) return groups[0].layout;
  for (const axis of ["rows", "columns"]) {
    const start = axis === "rows" ? "top" : "left";
    const end = axis === "rows" ? "bottom" : "right";
    const sorted = [...groups].sort((a, b) => a.box[start] - b.box[start]);
    const sections = [[sorted[0]]];
    let edge = sorted[0].box;
    for (const group of sorted.slice(1)) {
      const box = group.box;
      const sharedWidth = Math.min(edge.right, box.right) - Math.max(edge.left, box.left);
      const aligned =
        axis === "rows" &&
        sharedWidth >= 0.68 * Math.min(edge.right - edge.left, box.right - box.left);
      const overlap = aligned
        ? Math.max(
            0.027,
            Math.min(0.055, 0.28 * Math.min(edge.bottom - edge.top, box.bottom - box.top)),
          )
        : 0.027;
      if (box[start] >= edge[end] - overlap) {
        sections.push([group]);
        edge = box;
      } else {
        sections.at(-1).push(group);
        if (box[end] > edge[end]) edge = box;
      }
    }
    if (sections.length < 2) continue;
    const children = sections.map(arrange);
    if (children.every((child) => child !== null)) return { axis, children };
  }
  return null;
}

export function yoloLayout(predictions, { x, y, width, height }) {
  const anchors = predictions.length / 6;
  if (!Number.isInteger(anchors)) return null;
  const panelHits = [];
  const bubbleHits = [];
  for (let i = 0; i < anchors; i++) {
    const panel = predictions[4 * anchors + i];
    const bubble = predictions[5 * anchors + i];
    if (panel < 0.4 && bubble < 0.45) continue;
    const cx = predictions[i] - x;
    const cy = predictions[anchors + i] - y;
    const w = predictions[2 * anchors + i];
    const h = predictions[3 * anchors + i];
    const box = {
      left: clamp01((cx - w / 2) / width),
      top: clamp01((cy - h / 2) / height),
      right: clamp01((cx + w / 2) / width),
      bottom: clamp01((cy + h / 2) / height),
    };
    const size = area(box);
    if (
      panel >= 0.4 &&
      size >= 0.009 &&
      box.right - box.left >= 0.05 &&
      box.bottom - box.top >= 0.05
    ) {
      panelHits.push({ box, score: panel });
    }
    if (bubble >= 0.45 && size >= 0.0002) {
      bubbleHits.push({ box, score: bubble });
    }
  }
  const boxes = suppressOverlaps(panelHits);
  if (boxes.length < 2 || boxes.length > 12) return null;

  const frames = new Map(boxes.map((box) => [box, box]));
  for (const bubble of suppressOverlaps(bubbleHits)) {
    const bubbleArea = area(bubble);
    let owner;
    let bestCoverage = 0;
    for (const box of boxes) {
      const coverage = intersection(bubble, box) / bubbleArea;
      if (
        coverage > bestCoverage + 0.04 ||
        (owner && coverage >= bestCoverage - 0.04 && area(box) < area(owner))
      ) {
        owner = box;
        bestCoverage = coverage;
      }
    }
    if (!owner || bestCoverage < 0.15) return null;
    frames.set(owner, union(frames.get(owner), bubble));
  }

  const children = new Map();
  const roots = [];
  for (const box of boxes) {
    const parent = boxes
      .filter(
        (other) =>
          area(box) <= area(other) * 0.55 &&
          intersection(box, other) >= area(box) * 0.8,
      )
      .sort((a, b) => area(a) - area(b))[0];
    if (!parent) roots.push(box);
    else children.set(parent, [...(children.get(parent) ?? []), box]);
  }

  function group(box) {
    const frame = frames.get(box);
    const padded = {
      left: clamp01(frame.left - 0.012),
      top: clamp01(frame.top - 0.012),
      right: clamp01(frame.right + 0.012),
      bottom: clamp01(frame.bottom + 0.012),
    };
    const insets = children.get(box);
    if (!insets) return { box, layout: padded };
    const nested = insets.map(group);
    if (!nested.every((item) => item !== null)) return null;
    const sequence = arrange(nested);
    if (!sequence) return null;
    const inset = insets[0];
    if (insets.length === 1 && inset.top - box.top <= (box.bottom - box.top) * 0.16) {
      const leadingLeft = inset.left + inset.right < box.left + box.right;
      return {
        box,
        layout: {
          axis: "columns",
          children: leadingLeft ? [sequence, padded] : [padded, sequence],
        },
      };
    }
    return { box, layout: { axis: "rows", children: [padded, sequence] } };
  }

  const groups = roots.map(group);
  return groups.every((item) => item !== null) ? arrange(groups) : null;
}

// --- src/transfer.ts & src/mailbox.ts & src/pair.ts ---

const MAX_BOOK_SIZE = 1024 * 1024 * 1024;
const MAX_TITLE_LENGTH = 180;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const TRANSFER_FORMATS = new Set(["CBZ", "CBR", "PDF"]);

export function sanitizeTitle(raw) {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Untitled";
  return cleaned.length > MAX_TITLE_LENGTH
    ? cleaned.slice(0, MAX_TITLE_LENGTH).trim() || "Untitled"
    : cleaned;
}

export function parseControlMessage(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const validId = (v) =>
    typeof v === "string" && SHA256_HEX_RE.test(v) && !v.includes("/") && !v.includes("\\");
  const validSize = (v) =>
    typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= MAX_BOOK_SIZE;
  const parseEntry = (v) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    if (!validId(v.id) || typeof v.title !== "string") return null;
    if (typeof v.format !== "string" || !TRANSFER_FORMATS.has(v.format)) return null;
    if (!validSize(v.size)) return null;
    return {
      id: v.id,
      title: sanitizeTitle(v.title),
      format: v.format,
      size: v.size,
    };
  };

  switch (parsed.type) {
    case "manifest": {
      if (!Array.isArray(parsed.books)) return null;
      const books = [];
      for (const item of parsed.books) {
        const entry = parseEntry(item);
        if (entry !== null) books.push(entry);
      }
      return { type: "manifest", books };
    }
    case "request":
      return validId(parsed.id) ? { type: "request", id: parsed.id } : null;
    case "start": {
      const entry = parseEntry(parsed);
      return entry ? { type: "start", ...entry } : null;
    }
    case "end":
      if (
        !validId(parsed.id) ||
        typeof parsed.sha256 !== "string" ||
        !SHA256_HEX_RE.test(parsed.sha256.toLowerCase()) ||
        !validSize(parsed.size)
      ) {
        return null;
      }
      return {
        type: "end",
        id: parsed.id,
        sha256: parsed.sha256.toLowerCase(),
        size: parsed.size,
      };
    case "error":
      return validId(parsed.id) && typeof parsed.reason === "string"
        ? { type: "error", id: parsed.id, reason: parsed.reason }
        : null;
    case "ack":
      return validId(parsed.id) && typeof parsed.ok === "boolean"
        ? {
            type: "ack",
            id: parsed.id,
            ok: parsed.ok,
            reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
          }
        : null;
    default:
      return null;
  }
}

export function isValidPairingCode(secret) {
  return typeof secret === "string" && /^[a-f0-9]{48}$/.test(secret);
}

export function sha256String(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function derivePairingPin(offer, answer) {
  return sha256String(offer + answer).slice(0, 6).toUpperCase();
}

export function deriveSharedSecret(inviteSecret, offer, answer) {
  return sha256String(inviteSecret + offer + answer);
}

export function sealMailboxPayload(secret, kind, slot, value, rev = 0) {
  const key = sha256String(`folio/access/${secret}/${kind}/${slot}`);
  const rawKey = createHash("sha256").update(`folio/content/${secret}`, "utf8").digest();
  const iv = randomBytes(12);
  const version = rev + 1;
  const cipher = createCipheriv("aes-256-gcm", rawKey, iv);
  cipher.setAAD(Buffer.from(`${key}/${version}`, "utf8"));
  const enc = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    key,
    rev: version,
    body: Buffer.concat([iv, enc, tag]).toString("base64"),
  };
}

export function openMailboxPayload(secret, kind, slot, bodyBase64, rev) {
  const key = sha256String(`folio/access/${secret}/${kind}/${slot}`);
  const rawKey = createHash("sha256").update(`folio/content/${secret}`, "utf8").digest();
  const bytes = Buffer.from(bodyBase64, "base64");
  const iv = bytes.subarray(0, 12);
  const tag = bytes.subarray(bytes.length - 16);
  const ciphertext = bytes.subarray(12, bytes.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", rawKey, iv);
  decipher.setAAD(Buffer.from(`${key}/${rev}`, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

// --- src/progress.ts conflict policy ---

export function reconcileBookProgress({
  localIndex,
  bookCount,
  baseIndex,
  baseRev,
  remoteIndex,
  remoteRev,
  canPrompt,
  keepLocalOnConflict,
}) {
  if (!Number.isInteger(remoteIndex) || remoteIndex < 0 || remoteIndex >= bookCount) {
    return { status: "invalid-remote" };
  }
  if (remoteIndex === localIndex) {
    return { status: "in-sync", finalIndex: localIndex, nextRev: remoteRev, push: false };
  }
  const localChanged = baseIndex !== localIndex;
  let finalIndex = localIndex;
  if (remoteRev !== baseRev) {
    if (!canPrompt) {
      return { status: "deferred" };
    }
    if (!localChanged || !keepLocalOnConflict) {
      finalIndex = remoteIndex;
    }
  }
  return {
    status: finalIndex !== localIndex ? "accept-remote" : "push-local",
    finalIndex,
    push: finalIndex !== remoteIndex,
  };
}

// --- src/main.ts reader state machine ---

export function createReaderState(book) {
  return {
    book: { ...book },
    zoom: 1,
    guided: false,
    panels: [],
    panelIndex: 0,
    currentPanelScan: undefined,
    pausedGuide: undefined,
    panelCache: new Map(),
  };
}

export function clampZoom(value) {
  return value < 1.01 ? 1 : Math.min(5, value);
}

export function computeViewportLayout({
  stageWidth,
  stageHeight,
  naturalWidth,
  naturalHeight,
  zoom,
  panel,
}) {
  const clampedZoom = clampZoom(zoom);
  const { left, top, right, bottom } = panel ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const width = naturalWidth * (right - left);
  const height = naturalHeight * (bottom - top);
  const inset = panel ? 16 : 0;
  const fit = Math.min(
    Math.max(1, stageWidth - inset) / width,
    Math.max(1, stageHeight - inset) / height,
  );
  const scale = fit * clampedZoom;
  return {
    zoom: clampedZoom,
    fitLabel: clampedZoom === 1 ? "Fit" : `${Math.round(100 * clampedZoom)}%`,
    frameWidth: width * scale,
    frameHeight: height * scale,
    imageWidth: naturalWidth * scale,
    imageHeight: naturalHeight * scale,
    offsetX: -left * naturalWidth * scale,
    offsetY: -top * naturalHeight * scale,
  };
}

export function turnAction(state, delta) {
  const step = state.panelIndex + delta;
  if (step >= 0 && step < state.panels.length) {
    state.panelIndex = step;
    state.zoom = 1;
    return { type: "panel", index: state.book.index, panelIndex: state.panelIndex };
  }
  const targetPage = state.book.index + delta;
  if (targetPage < 0 || targetPage >= state.book.count) {
    return { type: "noop" };
  }
  return { type: "page", index: targetPage, fromEnd: delta < 0 };
}

export function swipeDeltaToTurn(dx, dy, zoom, rtl) {
  if (zoom !== 1) return 0;
  if (Math.abs(dx) > Math.max(60, 1.25 * Math.abs(dy))) {
    return dx < 0 !== rtl ? 1 : -1;
  }
  return 0;
}

export function keyToTurn(key, rtl) {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return 0;
  return (key === "ArrowRight") !== rtl ? 1 : -1;
}

export function cachePanelScan(cache, key, scan) {
  if (cache.size >= 96) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, scan);
}

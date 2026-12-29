import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, deflateSync, inflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = join(__dirname, "fixtures");

// Standard IEEE 802.3 CRC-32 table for PNG chunks and ZIP entries.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function u32be(value) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

function u32le(value) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(value >>> 0, 0);
  return b;
}

function u16le(value) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(value & 0xffff, 0);
  return b;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  return Buffer.concat([u32be(data.length), body, u32be(crc32(body))]);
}

/**
 * Encode an RGBA Uint8Array (width * height * 4) into a valid PNG buffer.
 * Uses filter mode 0 so iOS UIImage, Android Bitmap, and browsers decode identically.
 */
export function encodeRgbaPng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`);
  }
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0; // None filter
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOut + 1);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // standard filtering
  ihdr[12] = 0; // non-interlaced

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Minimal uncompressed 24-bit BMP encoder for format-sniffing & device tests.
 */
export function encodeRgbBmp(width, height, rgb) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const imageSize = rowSize * height;
  const fileSize = 54 + imageSize;
  const buf = Buffer.alloc(fileSize);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(imageSize, 34);
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 3;
    const dstRow = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      buf[dstRow + x * 3] = rgb[srcRow + x * 3 + 2];
      buf[dstRow + x * 3 + 1] = rgb[srcRow + x * 3 + 1];
      buf[dstRow + x * 3 + 2] = rgb[srcRow + x * 3];
    }
  }
  return buf;
}

/**
 * Decode a filter-0 RGBA PNG created by encodeRgbaPng (or simple RGBA PNGs).
 */
export function decodeRgbaPng(pngBytes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!Buffer.from(pngBytes.subarray(0, 8)).equals(sig)) {
    throw new Error("Invalid PNG signature");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idats = [];
  while (offset < pngBytes.length) {
    const len = pngBytes.readUInt32BE(offset);
    const type = pngBytes.subarray(offset + 4, offset + 8).toString("ascii");
    const data = pngBytes.subarray(offset + 8, offset + 8 + len);
    const expectedCrc = pngBytes.readUInt32BE(offset + 8 + len);
    const actualCrc = crc32(pngBytes.subarray(offset + 4, offset + 8 + len));
    if (expectedCrc !== actualCrc) {
      throw new Error(`PNG CRC mismatch in ${type}`);
    }
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len;
  }
  if (colorType !== 6) {
    throw new Error(`Unsupported PNG color type ${colorType}`);
  }
  const inflated = inflateSync(Buffer.concat(idats));
  const stride = width * 4;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    if (filter !== 0) {
      throw new Error(`Unsupported PNG filter ${filter}`);
    }
    out.set(
      inflated.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
      y * stride,
    );
  }
  return { width, height, data: out };
}

/**
 * Create a deterministic ZIP/CBZ archive with optional deflate compression,
 * directory entries, encrypted bit flags, etc.
 */
export function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const rawData = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data ?? "");
    const useDeflate = entry.compress === true && rawData.length > 0;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflateRawSync(rawData, { level: 6 }) : rawData;
    const crc = crc32(rawData);
    const flags = (entry.encrypted ? 0x0001 : 0x0000) | 0x0800; // UTF-8 filename flag
    const extAttrs = entry.directory ? 0x10 : 0x00;

    const localHeader = Buffer.concat([
      u32le(0x04034b50),
      u16le(20),
      u16le(flags),
      u16le(method),
      u16le(0),
      u16le(0),
      u32le(crc),
      u32le(payload.length),
      u32le(rawData.length),
      u16le(nameBytes.length),
      u16le(0),
      nameBytes,
    ]);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.concat([
      u32le(0x02014b50),
      u16le(20),
      u16le(20),
      u16le(flags),
      u16le(method),
      u16le(0),
      u16le(0),
      u32le(crc),
      u32le(payload.length),
      u32le(rawData.length),
      u16le(nameBytes.length),
      u16le(0),
      u16le(0),
      u16le(0),
      u16le(0),
      u32le(extAttrs),
      u32le(offset),
      nameBytes,
    ]);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.concat([
    u32le(0x06054b50),
    u16le(0),
    u16le(0),
    u16le(entries.length),
    u16le(entries.length),
    u32le(centralDir.length),
    u32le(offset),
    u16le(0),
  ]);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function makeCanvas(width, height, hexColor) {
  const data = new Uint8ClampedArray(width * height * 4);
  fillRect(data, width, height, 0, 0, width, height, hexColor);
  return { width, height, data };
}

function parseHex(hex) {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const a = clean.length === 8 ? Number.parseInt(clean.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

function fillRect(data, width, height, x0, y0, w, h, hex) {
  const [r, g, b, a] = parseHex(hex);
  const left = Math.max(0, Math.round(x0));
  const top = Math.max(0, Math.round(y0));
  const right = Math.min(width, Math.round(x0 + w));
  const bottom = Math.min(height, Math.round(y0 + h));
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
}

function strokeRect(data, width, height, x0, y0, w, h, thickness, hex) {
  fillRect(data, width, height, x0, y0, w, thickness, hex);
  fillRect(data, width, height, x0, y0 + h - thickness, w, thickness, hex);
  fillRect(data, width, height, x0, y0, thickness, h, hex);
  fillRect(data, width, height, x0 + w - thickness, y0, thickness, h, hex);
}

function fillCircle(data, width, height, cx, cy, radius, hex) {
  const [r, g, b, a] = parseHex(hex);
  const r2 = radius * radius;
  const left = Math.max(0, Math.floor(cx - radius));
  const right = Math.min(width - 1, Math.ceil(cx + radius));
  const top = Math.max(0, Math.floor(cy - radius));
  const bottom = Math.min(height - 1, Math.ceil(cy + radius));
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = a;
      }
    }
  }
}

function fillEllipse(data, width, height, cx, cy, rx, ry, hex) {
  const [r, g, b, a] = parseHex(hex);
  const left = Math.max(0, Math.floor(cx - rx));
  const right = Math.min(width - 1, Math.ceil(cx + rx));
  const top = Math.max(0, Math.floor(cy - ry));
  const bottom = Math.min(height - 1, Math.ceil(cy + ry));
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1) {
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = a;
      }
    }
  }
}

function drawBars(data, width, height, x, y, count, barColor) {
  for (let i = 0; i < count; i++) {
    fillRect(data, width, height, x + i * 28, y, 18, 56, barColor);
  }
}

export const GUIDED_GRID_FRAMES = [
  [22, 26, 265, 406, "#edbd9d"],
  [313, 26, 265, 406, "#b9d9cd"],
  [22, 468, 313, 406, "#abcdf0"],
  [361, 468, 217, 406, "#edda9f"],
];

function buildGridPage(paperHex, colored) {
  const width = 600;
  const height = 900;
  const { data } = makeCanvas(width, height, paperHex);
  for (let i = 0; i < GUIDED_GRID_FRAMES.length; i++) {
    const [x, y, w, h, fill] = GUIDED_GRID_FRAMES[i];
    fillRect(data, width, height, x, y, w, h, colored ? fill : "#dddddd");
    strokeRect(data, width, height, x, y, w, h, 4, "#222222");
    // Mountain/silhouette art so panel ink threshold (>= 0.26) triggers cleanly.
    fillRect(data, width, height, x + 28, y + h - 190, w - 56, 150, "#546477");
    // Distinct page-order pips (1..4) in bottom-left of panel.
    drawBars(data, width, height, x + 28, y + h - 110, i + 1, "#201d39");
    // Speech balloon in top-right corner of each panel (verified not cropped).
    const bx = x + w - 65;
    const by = y + 48;
    fillEllipse(data, width, height, bx, by, 55, 34, "#242424");
    fillEllipse(data, width, height, bx, by, 52, 31, "#ffffff");
    fillRect(data, width, height, bx - 22, by - 4, 44, 8, "#151515");
  }
  return encodeRgbaPng(width, height, data);
}

function buildSplashPage() {
  const width = 600;
  const height = 900;
  const { data } = makeCanvas(width, height, "#162943");
  for (let y = 150; y < 790; y++) {
    const topEdge = 250 - (100 * y) / 600;
    const bottomEdge = 790 - (170 * y) / 600;
    for (let x = 0; x < width; x++) {
      const tTop = 250 - (100 * x) / 600;
      const tBottom = 790 - (170 * x) / 600;
      if (y >= tTop && y <= tBottom) {
        const idx = (y * width + x) * 4;
        data[idx] = 0xbf;
        data[idx + 1] = 0x53;
        data[idx + 2] = 0x3b;
        data[idx + 3] = 0xff;
      }
      void topEdge;
      void bottomEdge;
    }
  }
  fillCircle(data, width, height, 320, 390, 150, "#ffe29b");
  return encodeRgbaPng(width, height, data);
}

function buildStaggeredPage() {
  // 2x scale of tests/guided.mjs staggered layout (480x720) with framed panels.
  const width = 480;
  const height = 720;
  const { data } = makeCanvas(width, height, "#ffffff");
  const boxes = [
    [0, 0, 480, 130, "#d8ceff"],
    [24, 140, 102, 198, "#edbd9d"],
    [136, 140, 328, 196, "#b9d9cd"],
    [0, 340, 132, 360, "#abcdf0"],
    [142, 342, 322, 178, "#edda9f"],
    [142, 530, 322, 170, "#f2b5c4"],
  ];
  for (let i = 0; i < boxes.length; i++) {
    const [x, y, w, h, fill] = boxes[i];
    fillRect(data, width, height, x, y, w, h, fill);
    strokeRect(data, width, height, x, y, w, h, 4, "#222222");
    fillRect(data, width, height, x + 12, y + 16, Math.max(20, w - 24), Math.max(20, h - 32), "#4937db");
  }
  return encodeRgbaPng(width, height, data);
}

function buildOrbitPage(pageNumber, bgHex) {
  const width = 400;
  const height = 600;
  const { data } = makeCanvas(width, height, bgHex);
  fillCircle(data, width, height, 200, 260, 18 * pageNumber, "#ffffff");
  drawBars(data, width, height, 40, 480, Math.min(pageNumber, 10), "#ffffff");
  return encodeRgbaPng(width, height, data);
}

function buildAspectPage(width, height, bgHex, accentHex, pips) {
  const { data } = makeCanvas(width, height, bgHex);
  strokeRect(data, width, height, 0, 0, width, height, 8, accentHex);
  fillCircle(
    data,
    width,
    height,
    width / 2,
    height / 2,
    Math.min(width, height) * 0.25,
    accentHex,
  );
  drawBars(data, width, height, 24, 24, pips, "#ffffff");
  return encodeRgbaPng(width, height, data);
}

export function buildAllFixtures() {
  // 1. Orbit - Natural order + ignored macOS/Windows junk + underscore/space title behavior.
  const orbitP1 = buildOrbitPage(1, "#c0392b");
  const orbitP2 = buildOrbitPage(2, "#27ae60");
  const orbitP10 = buildOrbitPage(10, "#2980b9");
  const orbitCbz = createZip([
    { name: "__MACOSX/", data: Buffer.alloc(0), directory: true },
    { name: "__MACOSX/._1.png", data: orbitP1 },
    { name: ".DS_Store", data: Buffer.from("junk") },
    { name: "Thumbs.db", data: Buffer.from("junk") },
    { name: "desktop.ini", data: Buffer.from("junk") },
    { name: ".nomedia", data: Buffer.from("junk") },
    { name: "notes.txt", data: Buffer.from("not an image") },
    { name: "0byte.png", data: Buffer.alloc(0) },
    // Intentionally out-of-order in central directory to assert natural path sort (1 -> 2 -> 10).
    { name: "10.png", data: orbitP10, compress: true },
    { name: "2.png", data: orbitP2, compress: true },
    { name: "1.png", data: orbitP1, compress: true },
  ]);

  // 2. Guided panels fixture (4 pages: light grid, full-bleed splash, dark grid, staggered 6-panel).
  const guidedCbz = createZip([
    { name: "01-light-gutter-grid.png", data: buildGridPage("#ffffff", true), compress: true },
    { name: "02-splash-no-panels.png", data: buildSplashPage(), compress: true },
    { name: "03-dark-gutter-grid.png", data: buildGridPage("#080808", false), compress: true },
    { name: "04-staggered-6-panels.png", data: buildStaggeredPage(), compress: true },
  ]);

  // 3. Nested folders + backslash + uppercase extension + BMP/PNG mixed formats.
  const bmpRgb = new Uint8Array(120 * 180 * 3);
  for (let i = 0; i < bmpRgb.length; i += 3) {
    bmpRgb[i] = 73;
    bmpRgb[i + 1] = 55;
    bmpRgb[i + 2] = 219;
  }
  const nestedCbz = createZip([
    { name: "chapter_2\\page_10.PNG", data: buildOrbitPage(4, "#8e44ad"), compress: true },
    { name: "chapter_2/page_2.png", data: buildOrbitPage(3, "#16a085"), compress: true },
    { name: "./chapter_1/001.png", data: buildOrbitPage(1, "#d35400"), compress: true },
    { name: "chapter_1/002.bmp", data: encodeRgbBmp(120, 180, bmpRgb), compress: true },
    { name: "chapter_1/.hidden.png", data: buildOrbitPage(9, "#000000") },
  ]);

  // 4. Aspect ratio & zoom stress fixture (panoramic spread, tall strip, edged portrait).
  const aspectCbz = createZip([
    { name: "01-wide-spread.png", data: buildAspectPage(1200, 400, "#241b37", "#d8ceff", 1), compress: true },
    { name: "02-tall-strip.png", data: buildAspectPage(400, 1600, "#1d1d25", "#4937db", 2), compress: true },
    { name: "03-edge-ticks.png", data: buildAspectPage(600, 900, "#faf9f6", "#201d39", 3), compress: true },
  ]);

  // 5. Negative / malformed fixtures for import & error parity tests.
  const emptyCbz = Buffer.alloc(0);
  const noPagesCbz = createZip([
    { name: "readme.txt", data: Buffer.from("no images here") },
    { name: "__MACOSX/._cover.png", data: orbitP1 },
  ]);
  const corruptHeaderCbz = Buffer.from("bad-not-a-zip");
  const encryptedFlagCbz = createZip([
    { name: "01.png", data: orbitP1, encrypted: true },
  ]);
  const multipartHeaderCbz = Buffer.from([0x50, 0x4b, 0x07, 0x08, 0x00, 0x00]);
  const unsupportedMp4 = Buffer.from("ftypmp42-not-a-comic");

  return [
    {
      filename: "Orbit - A journey through space and time - Volume thirty.cbz",
      bytes: orbitCbz,
      kind: "valid-cbz",
      expectedTitle: "Orbit - A journey through space and time - Volume thirty",
      expectedPages: ["1.png", "2.png", "10.png"],
    },
    {
      filename: "guided-panels-sample.cbz",
      bytes: guidedCbz,
      kind: "valid-cbz",
      expectedTitle: "guided-panels-sample",
      expectedPages: [
        "01-light-gutter-grid.png",
        "02-splash-no-panels.png",
        "03-dark-gutter-grid.png",
        "04-staggered-6-panels.png",
      ],
    },
    {
      filename: "Nested_Folders_Mix.cbz",
      bytes: nestedCbz,
      kind: "valid-cbz",
      expectedTitle: "Nested Folders Mix",
      expectedPages: [
        "./chapter_1/001.png",
        "chapter_1/002.bmp",
        "chapter_2/page_2.png",
        "chapter_2\\page_10.PNG",
      ],
    },
    {
      filename: "aspect-and-zoom-stress.cbz",
      bytes: aspectCbz,
      kind: "valid-cbz",
      expectedTitle: "aspect-and-zoom-stress",
      expectedPages: [
        "01-wide-spread.png",
        "02-tall-strip.png",
        "03-edge-ticks.png",
      ],
    },
    { filename: "empty.cbz", bytes: emptyCbz, kind: "error", expectedError: "empty-file" },
    { filename: "no-pages.cbz", bytes: noPagesCbz, kind: "error", expectedError: "no-pages" },
    { filename: "corrupt-header.cbz", bytes: corruptHeaderCbz, kind: "error", expectedError: "corrupt-file" },
    { filename: "encrypted-flag.cbz", bytes: encryptedFlagCbz, kind: "error", expectedError: "encrypted" },
    { filename: "multipart-header.cbz", bytes: multipartHeaderCbz, kind: "error", expectedError: "multipart-unsupported" },
    { filename: "unsupported.mp4", bytes: unsupportedMp4, kind: "error", expectedError: "unsupported-format" },
  ];
}

export function writeAllFixtures(targetDir = FIXTURES_DIR) {
  mkdirSync(targetDir, { recursive: true });
  const specs = buildAllFixtures();
  const manifest = [];
  for (const spec of specs) {
    const outPath = join(targetDir, spec.filename);
    writeFileSync(outPath, spec.bytes);
    manifest.push({
      filename: spec.filename,
      size: spec.bytes.length,
      sha256: sha256Hex(spec.bytes),
      kind: spec.kind,
      expectedTitle: spec.expectedTitle ?? null,
      expectedPages: spec.expectedPages ?? null,
      expectedError: spec.expectedError ?? null,
    });
  }
  writeFileSync(
    join(targetDir, "manifest.json"),
    JSON.stringify({ generatedAt: "deterministic", fixtures: manifest }, null, 2) + "\n",
  );
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const manifest = writeAllFixtures();
  for (const item of manifest) {
    console.log(`${item.filename} (${item.size} bytes, sha256:${item.sha256.slice(0, 12)}…)`);
  }
}

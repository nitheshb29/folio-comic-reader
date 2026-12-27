export type ComicFormat = "cbz" | "cbr" | "pdf";

export interface ComicSource {
  readonly count: number;
  page: (index: number, width: number) => Promise<Blob>;
  close: () => Promise<void>;
}

export type ComicFormatErrorCode =
  | "empty-file"
  | "unsupported-format"
  | "file-too-large"
  | "encrypted"
  | "multipart-unsupported"
  | "too-many-entries"
  | "too-many-pages"
  | "no-pages"
  | "invalid-page-index"
  | "invalid-width"
  | "page-too-large"
  | "invalid-image"
  | "corrupt-file"
  | "worker-error"
  | "closed";

export class ComicFormatError extends Error {
  readonly code: ComicFormatErrorCode;

  constructor(
    code: ComicFormatErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ComicFormatError";
    this.code = code;
  }
}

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
} as const;

const IMAGE_MIME_BY_EXT = new Map<string, string>([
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

export function normalizeArchivePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export function getExtension(path: string): string {
  const slash = path.lastIndexOf("/");
  const base = slash === -1 ? path : path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot).toLowerCase();
}

export function isComicImagePath(rawPath: string): boolean {
  const path = normalizeArchivePath(rawPath);
  if (!path || path.endsWith("/")) {
    return false;
  }
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "__MACOSX") {
      return false;
    }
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

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function compareNaturalSegment(a: string, b: string): number {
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
      if (sigLenA !== sigLenB) {
        return sigLenA - sigLenB;
      }

      for (let offset = 0; offset < sigLenA; offset++) {
        const diff = la.charCodeAt(za + offset) - lb.charCodeAt(zb + offset);
        if (diff !== 0) {
          return diff;
        }
      }

      const fullLenDiff = ea - ia - (eb - ib);
      if (fullLenDiff !== 0) {
        return fullLenDiff;
      }

      ia = ea;
      ib = eb;
      continue;
    }

    if (ca !== cb) {
      return ca - cb;
    }
    ia++;
    ib++;
  }

  if (ia !== la.length || ib !== lb.length) {
    return la.length - lb.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareNaturalPaths(rawA: string, rawB: string): number {
  const segsA = normalizeArchivePath(rawA).split("/");
  const segsB = normalizeArchivePath(rawB).split("/");
  const len = Math.min(segsA.length, segsB.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareNaturalSegment(segsA[i] ?? "", segsB[i] ?? "");
    if (cmp !== 0) {
      return cmp;
    }
  }
  if (segsA.length !== segsB.length) {
    return segsA.length - segsB.length;
  }
  return rawA < rawB ? -1 : rawA > rawB ? 1 : 0;
}

export function assertPageIndex(index: number, count: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new ComicFormatError(
      "invalid-page-index",
      `Page index ${String(index)} is out of range (0..${Math.max(0, count - 1)}).`,
    );
  }
}

export function assertValidWidth(width: number): void {
  if (!Number.isFinite(width) || width <= 0) {
    throw new ComicFormatError(
      "invalid-width",
      `Page width must be a positive finite number, got ${String(width)}.`,
    );
  }
}

export function assertNotClosed(closed: boolean): void {
  if (closed) {
    throw new ComicFormatError(
      "closed",
      "Comic source has already been closed.",
    );
  }
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

export async function detectComicFormat(file: File): Promise<ComicFormat> {
  if (file.size <= 0) {
    throw new ComicFormatError("empty-file", "The selected file is empty.");
  }

  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());

  // PDF signature (%PDF-) anywhere in the first 1024 bytes per PDF spec.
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

  // ZIP local file header, empty archive EOCD, or spanned archive signature.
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

  // RAR v4 (Rar!\x1a\x07\x00) and RAR v5 (Rar!\x1a\x07\x01\x00).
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

  const ext = getExtension(file.name);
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

const AVIF_BRANDS = new Set([
  "avif",
  "avis",
  "mif1",
  "msf1",
  "miaf",
  "heic",
  "heix",
]);

export function sniffImageMime(bytes: Uint8Array, path: string): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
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
    const brand = asciiAt(bytes, 8, 4);
    if (AVIF_BRANDS.has(brand)) {
      return "image/avif";
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }

  const ext = getExtension(path);
  return IMAGE_MIME_BY_EXT.get(ext) ?? null;
}

export async function normalizeImageBlob(
  rawBlob: Blob,
  path: string,
): Promise<Blob> {
  if (rawBlob.size <= 0) {
    throw new ComicFormatError("invalid-image", `Page "${path}" is empty.`);
  }
  if (rawBlob.size > LIMITS.maxPageBlobBytes) {
    throw new ComicFormatError(
      "page-too-large",
      `Page "${path}" exceeds the maximum allowed size of ${LIMITS.maxPageBlobBytes} bytes.`,
    );
  }
  const head = new Uint8Array(await rawBlob.slice(0, 16).arrayBuffer());
  const mime = sniffImageMime(head, path);
  if (!mime) {
    throw new ComicFormatError(
      "invalid-image",
      `Page "${path}" is not a supported image.`,
    );
  }
  if (rawBlob.type === mime) {
    return rawBlob;
  }
  return new Blob([rawBlob], { type: mime });
}

export class ByteBoundedBlobCache {
  private readonly maxBytes: number;
  private readonly entries = new Map<number, Blob>();
  private totalBytes = 0;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  get(key: number): Blob | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: number, value: Blob): void {
    if (value.size <= 0 || value.size > this.maxBytes) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.totalBytes -= existing.size;
      this.entries.delete(key);
    }
    while (
      this.totalBytes + value.size > this.maxBytes &&
      this.entries.size > 0
    ) {
      const oldest = this.entries.keys().next();
      if (oldest.done) {
        break;
      }
      const evicted = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      if (evicted !== undefined) {
        this.totalBytes -= evicted.size;
      }
    }
    this.entries.set(key, value);
    this.totalBytes += value.size;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

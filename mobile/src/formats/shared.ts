import { Directory, File, FileMode, type FileHandle } from "expo-file-system";

export type ComicFormat = "cbz" | "cbr" | "pdf";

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
  maxTotalExtractedBytes: 2 * 1024 * 1024 * 1024,
  maxCentralDirectoryBytes: 64 * 1024 * 1024,
  cbzChunkBytes: 256 * 1024,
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

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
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

export function detectComicFormatFromBytes(
  head: Uint8Array,
  size: number,
  name: string,
): ComicFormat {
  if (size <= 0) {
    throw new ComicFormatError("empty-file", "The selected file is empty.");
  }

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

  const ext = getExtension(name);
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

export interface OpenedSourceFile {
  readonly file: File;
  readonly handle: FileHandle;
  readonly size: number;
}

export function openSourceFileReadOnly(uri: string): OpenedSourceFile {
  if (!uri) {
    throw new ComicFormatError("empty-file", "The selected file is empty.");
  }

  const file = new File(uri);
  if (!file.exists) {
    throw new ComicFormatError(
      "corrupt-file",
      `Comic file does not exist: "${uri}".`,
    );
  }

  const handle = file.open(FileMode.ReadOnly);
  const size = handle.size ?? file.size ?? 0;
  if (size <= 0) {
    handle.close();
    throw new ComicFormatError("empty-file", "The selected file is empty.");
  }

  return { file, handle, size };
}

export async function readHandleRange(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  if (length <= 0) {
    return new Uint8Array(0);
  }
  handle.offset = offset;
  const first = await handle.readBytes(length);
  if (first.byteLength === length || first.byteLength === 0) {
    return first;
  }
  const buffer = new Uint8Array(length);
  buffer.set(first, 0);
  let total = first.byteLength;
  while (total < length) {
    const chunk = await handle.readBytes(length - total);
    if (chunk.byteLength === 0) {
      return buffer.subarray(0, total);
    }
    buffer.set(chunk, total);
    total += chunk.byteLength;
  }
  return buffer;
}

export async function detectComicFormat(
  uri: string,
  name: string,
): Promise<ComicFormat> {
  const { file, handle, size } = openSourceFileReadOnly(uri);
  try {
    const head = await readHandleRange(handle, 0, Math.min(size, 1024));
    return detectComicFormatFromBytes(head, size, name || file.name);
  } finally {
    handle.close();
  }
}

export function assertDestinationDirectory(destinationUri: string): Directory {
  if (!destinationUri) {
    throw new Error("Destination directory URI must not be empty.");
  }
  const directory = new Directory(destinationUri);
  if (!directory.exists) {
    throw new Error(
      `Destination directory does not exist: "${destinationUri}".`,
    );
  }
  return directory;
}

export function formatExtractedPageFilename(
  index: number,
  totalPages: number,
  archivePath: string,
): string {
  const width = Math.max(4, String(totalPages).length);
  const ext = getExtension(archivePath) || ".bin";
  return `page-${String(index + 1).padStart(width, "0")}${ext}`;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

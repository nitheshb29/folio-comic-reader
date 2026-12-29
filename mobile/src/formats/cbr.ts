import { File, type FileHandle } from "expo-file-system";
import unpack from "unrar-js/lib/RarUnpack";
import utils from "unrar-js/lib/RarUtils";
import {
  compareNaturalPaths,
  isComicImagePath,
  sniffImageMime,
  formatExtractedPageFilename,
  ComicFormatError,
  LIMITS,
  assertDestinationDirectory,
  openSourceFileReadOnly,
  readHandleRange,
} from "./shared";

const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

function crc(bytes: Uint8Array) {
  let value = -1;
  for (let i = 0; i < bytes.length; i++)
    value = table[(value ^ bytes[i]) & 255] ^ (value >>> 8);
  return (value ^ -1) >>> 0;
}

async function readClassic(
  handle: FileHandle,
  size: number,
  destination: string,
  requested?: number,
) {
  const dir = assertDestinationDirectory(destination);
  const entries = [];
  let total = 0;
  let count = 0;
  for (let pos = 7; pos < size;) {
    const prefix = await readHandleRange(handle, pos, 7);
    if (prefix.length !== 7 || ++count > LIMITS.maxArchiveEntries)
      throw new Error("Invalid CBR header.");
    const length = prefix[5] + 256 * prefix[6];
    if (length < 7 || pos + length > size)
      throw new Error("Damaged CBR header.");
    const bytes = await readHandleRange(handle, pos, length);
    const h = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if ((crc(bytes.subarray(2)) & 65535) !== h.getUint16(0, true))
      throw new Error("Damaged CBR header.");
    const flags = h.getUint16(3, true);
    const kind = bytes[2];
    if (kind === 0x7b) break;
    const packed = flags & 0x8000 || kind === 0x74 ? h.getUint32(7, true) : 0;
    const start = pos + length;
    pos = start + packed;
    if (pos > size) throw new Error("Incomplete CBR file.");
    if (kind !== 0x74) continue;
    if (flags & 0x117)
      throw new Error(
        "This CBR uses split, encrypted, solid or large files. Please use CBZ.",
      );
    const nameLength = h.getUint16(26, true);
    if (32 + nameLength > length || nameLength > 4096)
      throw new Error("Invalid CBR file name.");
    const name = String.fromCharCode(
      ...bytes.subarray(32, 32 + nameLength),
    ).split("\0")[0];
    if (!isComicImagePath(name)) continue;
    const expanded = h.getUint32(11, true);
    total += expanded;
    if (
      !expanded ||
      Math.max(expanded, packed) > LIMITS.maxPageBlobBytes ||
      total > LIMITS.maxTotalExtractedBytes ||
      entries.length >= LIMITS.maxPages
    )
      throw new Error("CBR exceeds the page or size limit.");
    entries.push({
      name,
      start,
      packed,
      expanded,
      checksum: h.getUint32(16, true),
      method: bytes[25],
      version: bytes[24],
    });
  }
  if (!entries.length) throw new Error("No readable images in this CBR.");
  entries.sort((a, b) => compareNaturalPaths(a.name, b.name));
  const pages: string[] = [];
  for (const entry of entries) {
    const { name, start, packed, expanded, checksum, method, version } = entry;
    const index = pages.length;
    const file = new File(dir, formatExtractedPageFilename(index, entries.length, name));
    pages.push(file.uri);
    if (requested !== undefined && requested !== index) continue;
    const data = await readHandleRange(handle, start, packed);
    if (
      data.length !== packed ||
      (method !== 48 &&
        (method < 49 || method > 53 || ![20, 26, 29, 36].includes(version)))
    )
      throw new Error("Unsupported CBR compression. Please use CBZ.");
    let image: Uint8Array;
    try {
      image =
        method === 48
          ? data
          : unpack({
              filename: name,
              fileData: data,
              header: {
                unpVer: version,
                unpackedSize: expanded,
                LHD_SOLID: false,
              },
            });
    } finally {
      utils.reset();
    }
    if (
      image.length !== expanded ||
      crc(image) !== checksum ||
      !sniffImageMime(image, name)
    )
      throw new Error("Could not verify a CBR page. Please use CBZ.");
    file.create({overwrite:true});
    try {
      await file.write(image);
    } catch (error) {
      if (file.exists) file.delete();
      throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return pages;
}

const RAR4_MHD_VOLUME = 0x0001;
const RAR4_MHD_PASSWORD = 0x0080;

const RAR5_HEAD_MAIN = 1;
const RAR5_HEAD_CRYPT = 4;
const RAR5_MHFL_VOLUME = 0x0001;

function readRar5Vint(
  bytes: Uint8Array,
  offset: number,
): { value: number; nextOffset: number } | null {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.byteLength && shift <= 56) {
    const b = bytes[pos++] ?? 0;
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
    shift += 7;
  }
  return null;
}

export async function extractCbrPages(
  uri: string,
  destinationUri: string,
  requested?: number,
): Promise<string[]> {
  assertDestinationDirectory(destinationUri);
  const { handle, size } = openSourceFileReadOnly(uri);

  try {
    if (size > LIMITS.maxCbrFileBytes) {
      throw new ComicFormatError(
        "file-too-large",
        `CBR file exceeds the maximum allowed size of ${LIMITS.maxCbrFileBytes} bytes.`,
      );
    }

    const head = await readHandleRange(handle, 0, Math.min(size, 64));
    const isRar4 =
      head.byteLength >= 7 &&
      head[0] === 0x52 &&
      head[1] === 0x61 &&
      head[2] === 0x72 &&
      head[3] === 0x21 &&
      head[4] === 0x1a &&
      head[5] === 0x07 &&
      head[6] === 0x00;
    const isRar5 =
      head.byteLength >= 8 &&
      head[0] === 0x52 &&
      head[1] === 0x61 &&
      head[2] === 0x72 &&
      head[3] === 0x21 &&
      head[4] === 0x1a &&
      head[5] === 0x07 &&
      head[6] === 0x01 &&
      head[7] === 0x00;

    if (!isRar4 && !isRar5) {
      throw new ComicFormatError(
        "corrupt-file",
        "File does not start with a valid RAR/CBR header.",
      );
    }

    if (isRar4 && head.byteLength >= 13) {
      const headerType = head[9] ?? 0;
      const flags = (head[10] ?? 0) | ((head[11] ?? 0) << 8);
      if (headerType === 0x73) {
        if ((flags & RAR4_MHD_VOLUME) !== 0) {
          throw new ComicFormatError(
            "multipart-unsupported",
            "Split or multipart CBR archives are not supported.",
          );
        }
        if ((flags & RAR4_MHD_PASSWORD) !== 0) {
          throw new ComicFormatError(
            "encrypted",
            "Password-protected or encrypted CBR archives are not supported.",
          );
        }
      }
      return await readClassic(handle, size, destinationUri, requested);
    } else if (isRar5 && head.byteLength >= 16) {
      // Skip 8-byte RAR5 signature + 4-byte header CRC32.
      const sizeVint = readRar5Vint(head, 12);
      const typeVint = sizeVint
        ? readRar5Vint(head, sizeVint.nextOffset)
        : null;
      const flagsVint = typeVint
        ? readRar5Vint(head, typeVint.nextOffset)
        : null;
      if (typeVint && flagsVint) {
        if (typeVint.value === RAR5_HEAD_CRYPT) {
          throw new ComicFormatError(
            "encrypted",
            "Password-protected or encrypted CBR archives are not supported.",
          );
        }
        if (
          typeVint.value === RAR5_HEAD_MAIN &&
          (flagsVint.value & RAR5_MHFL_VOLUME) !== 0
        ) {
          throw new ComicFormatError(
            "multipart-unsupported",
            "Split or multipart CBR archives are not supported.",
          );
        }
      }
    }

    throw new ComicFormatError(
      "unsupported-format",
      "This CBR uses a newer RAR format. Please import a CBZ copy.",
    );
  } finally {
    handle.close();
  }
}

const pending = new Map<string, Promise<void>>();

export async function importClassicArchive(uri: string, destination: string) {
  const directory = assertDestinationDirectory(destination);
  const archive = new File(directory, "source.cbr");
  await new File(uri).copy(archive);
  return extractCbrPages(archive.uri, destination, 0);
}

export function ensurePage(uri: string, index: number): Promise<void> {
  const active = pending.get(uri);
  if (active) return active;
  const page = new File(uri);
  if (page.exists && page.size > 0) return Promise.resolve();
  const directory = page.parentDirectory;
  const archive = new File(directory, "source.cbr");
  if (!archive.exists) return Promise.reject(new Error("Missing page. Please reimport this comic."));
  const work = extractCbrPages(archive.uri, directory.uri, index).then(() => {
    if (!page.exists || !page.size) throw new Error("Unable to extract this page.");
  }).finally(() => pending.delete(uri));
  pending.set(uri, work);
  return work;
}

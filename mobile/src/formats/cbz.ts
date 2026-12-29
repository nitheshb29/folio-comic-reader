import { File, FileMode, type Directory, type FileHandle } from "expo-file-system";
import { Inflate } from "fflate";
import {
  ComicFormatError,
  LIMITS,
  assertDestinationDirectory,
  compareNaturalPaths,
  formatExtractedPageFilename,
  getErrorMessage,
  isComicImagePath,
  openSourceFileReadOnly,
  readHandleRange,
  sniffImageMime,
} from "./shared";

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_FILE_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;

const ZIP_FLAG_ENCRYPTED = 0x0001;
const ZIP_FLAG_STRONG_ENCRYPTED = 0x0040;
const ZIP_FLAG_UTF8 = 0x0800;

const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const ZIP_METHOD_AES = 99;

interface CbzEntry {
  readonly filename: string;
  readonly compression: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

interface EocdInfo {
  readonly totalEntries: number;
  readonly cdSize: number;
  readonly cdOffset: number;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function readU64LE(bytes: Uint8Array, offset: number): number {
  const low = readU32LE(bytes, offset);
  const high = readU32LE(bytes, offset + 4);
  const value = high * 0x1_0000_0000 + low;
  if (!Number.isSafeInteger(value)) {
    throw new ComicFormatError(
      "file-too-large",
      "CBZ archive contains 64-bit offsets exceeding safe JavaScript integer bounds.",
    );
  }
  return value;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
      // Fall back to manual UTF-8 decoding below.
    }
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++] ?? 0;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++] ?? 0;
      const b2 = bytes[i++] ?? 0;
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f),
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++] ?? 0;
      const b2 = bytes[i++] ?? 0;
      const b3 = bytes[i++] ?? 0;
      const cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    } else {
      out += "\ufffd";
    }
  }
  return out;
}

function decodeZipFilename(bytes: Uint8Array, flags: number): string {
  if ((flags & ZIP_FLAG_UTF8) !== 0) {
    return decodeUtf8(bytes);
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function isSymlinkEntry(versionMadeBy: number, externalAttr: number): boolean {
  const creatorOs = versionMadeBy >> 8;
  // Unix (3) or macOS/OSX (19) POSIX mode bits stored in upper 16 bits.
  if (creatorOs === 3 || creatorOs === 19) {
    const posixType = (externalAttr >>> 16) & 0o170000;
    return posixType === 0o120000;
  }
  return false;
}

function isDirectoryEntry(
  filename: string,
  versionMadeBy: number,
  externalAttr: number,
): boolean {
  if (filename.endsWith("/")) {
    return true;
  }
  const creatorOs = versionMadeBy >> 8;
  // DOS/Windows directory attribute bit (0x10)
  if ((creatorOs === 0 || creatorOs === 10 || creatorOs === 14) && (externalAttr & 0x10) !== 0) {
    return true;
  }
  return false;
}

async function readEocd(handle: FileHandle, fileSize: number): Promise<EocdInfo> {
  if (fileSize < 22) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: file is smaller than a valid ZIP footer.",
    );
  }

  const tailSize = Math.min(fileSize, 22 + 0xffff);
  const tailOffset = fileSize - tailSize;
  const tail = await readHandleRange(handle, tailOffset, tailSize);
  if (tail.byteLength < 22) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: unable to read ZIP footer.",
    );
  }

  let eocdPos = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (readU32LE(tail, i) === EOCD_SIGNATURE) {
      const commentLen = readU16LE(tail, i + 20);
      if (i + 22 + commentLen === tail.byteLength) {
        eocdPos = i;
        break;
      }
    }
  }

  if (eocdPos === -1) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: missing ZIP end-of-central-directory record.",
    );
  }

  let diskNumber = readU16LE(tail, eocdPos + 4);
  let cdStartDisk = readU16LE(tail, eocdPos + 6);
  let entriesOnDisk = readU16LE(tail, eocdPos + 8);
  let totalEntries = readU16LE(tail, eocdPos + 10);
  let cdSize = readU32LE(tail, eocdPos + 12);
  let cdOffset = readU32LE(tail, eocdPos + 16);

  const needsZip64 =
    diskNumber === 0xffff ||
    cdStartDisk === 0xffff ||
    entriesOnDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;

  if (
    eocdPos >= 20 &&
    readU32LE(tail, eocdPos - 20) === ZIP64_LOCATOR_SIGNATURE
  ) {
    const locatorDisk = readU32LE(tail, eocdPos - 16);
    const zip64EocdOffset = readU64LE(tail, eocdPos - 12);
    const totalDisks = readU32LE(tail, eocdPos - 4);
    if (locatorDisk > 0 || totalDisks > 1) {
      throw new ComicFormatError(
        "multipart-unsupported",
        "Split or multipart CBZ archives are not supported.",
      );
    }
    if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > fileSize) {
      throw new ComicFormatError(
        "corrupt-file",
        "Failed to read CBZ archive: invalid Zip64 directory offset.",
      );
    }
    const z64 = await readHandleRange(handle, zip64EocdOffset, 56);
    if (z64.byteLength < 56 || readU32LE(z64, 0) !== ZIP64_EOCD_SIGNATURE) {
      throw new ComicFormatError(
        "corrupt-file",
        "Failed to read CBZ archive: invalid Zip64 end-of-central-directory record.",
      );
    }
    diskNumber = readU32LE(z64, 16);
    cdStartDisk = readU32LE(z64, 20);
    entriesOnDisk = readU64LE(z64, 24);
    totalEntries = readU64LE(z64, 32);
    cdSize = readU64LE(z64, 40);
    cdOffset = readU64LE(z64, 48);
  } else if (needsZip64) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: missing Zip64 end-of-central-directory locator.",
    );
  }

  if (diskNumber > 0 || cdStartDisk > 0 || entriesOnDisk !== totalEntries) {
    throw new ComicFormatError(
      "multipart-unsupported",
      "Split or multipart CBZ archives are not supported.",
    );
  }

  if (totalEntries > LIMITS.maxArchiveEntries) {
    throw new ComicFormatError(
      "too-many-entries",
      `CBZ archive has more than ${LIMITS.maxArchiveEntries} entries.`,
    );
  }

  if (cdSize > LIMITS.maxCentralDirectoryBytes) {
    throw new ComicFormatError(
      "too-many-entries",
      "CBZ archive central directory exceeds the maximum allowed size.",
    );
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: central directory lies outside the file.",
    );
  }

  return { totalEntries, cdSize, cdOffset };
}

function applyZip64ExtraField(
  extra: Uint8Array,
  initial: {
    uncompressedSize: number;
    compressedSize: number;
    localHeaderOffset: number;
    diskNumberStart: number;
  },
): {
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
  diskNumberStart: number;
} {
  let { uncompressedSize, compressedSize, localHeaderOffset, diskNumberStart } =
    initial;
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const headerId = readU16LE(extra, pos);
    const dataSize = readU16LE(extra, pos + 2);
    pos += 4;
    if (pos + dataSize > extra.byteLength) {
      break;
    }
    if (headerId === 0x0001) {
      let fieldPos = pos;
      const fieldEnd = pos + dataSize;
      if (uncompressedSize === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        uncompressedSize = readU64LE(extra, fieldPos);
        fieldPos += 8;
      }
      if (compressedSize === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        compressedSize = readU64LE(extra, fieldPos);
        fieldPos += 8;
      }
      if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        localHeaderOffset = readU64LE(extra, fieldPos);
        fieldPos += 8;
      }
      if (diskNumberStart === 0xffff && fieldPos + 4 <= fieldEnd) {
        diskNumberStart = readU32LE(extra, fieldPos);
      }
      break;
    }
    pos += dataSize;
  }
  return {
    uncompressedSize,
    compressedSize,
    localHeaderOffset,
    diskNumberStart,
  };
}

async function readCentralDirectoryPages(
  handle: FileHandle,
  fileSize: number,
): Promise<CbzEntry[]> {
  const eocd = await readEocd(handle, fileSize);
  if (eocd.totalEntries === 0 || eocd.cdSize === 0) {
    throw new ComicFormatError(
      "no-pages",
      "CBZ archive contains no supported comic pages.",
    );
  }

  const cdBytes = await readHandleRange(handle, eocd.cdOffset, eocd.cdSize);
  if (cdBytes.byteLength !== eocd.cdSize) {
    throw new ComicFormatError(
      "corrupt-file",
      "Failed to read CBZ archive: truncated central directory.",
    );
  }

  const pages: CbzEntry[] = [];
  let cursor = 0;
  let seenEntries = 0;

  while (cursor < cdBytes.byteLength) {
    if (
      cursor + 46 > cdBytes.byteLength ||
      readU32LE(cdBytes, cursor) !== CENTRAL_FILE_SIGNATURE
    ) {
      throw new ComicFormatError(
        "corrupt-file",
        "Failed to read CBZ archive: invalid central directory entry header.",
      );
    }

    seenEntries++;
    if (seenEntries > LIMITS.maxArchiveEntries) {
      throw new ComicFormatError(
        "too-many-entries",
        `CBZ archive has more than ${LIMITS.maxArchiveEntries} entries.`,
      );
    }

    const versionMadeBy = readU16LE(cdBytes, cursor + 4);
    const flags = readU16LE(cdBytes, cursor + 8);
    const compression = readU16LE(cdBytes, cursor + 10);
    const compressedSize32 = readU32LE(cdBytes, cursor + 20);
    const uncompressedSize32 = readU32LE(cdBytes, cursor + 24);
    const nameLen = readU16LE(cdBytes, cursor + 28);
    const extraLen = readU16LE(cdBytes, cursor + 30);
    const commentLen = readU16LE(cdBytes, cursor + 32);
    const diskNumberStart16 = readU16LE(cdBytes, cursor + 34);
    const externalAttr = readU32LE(cdBytes, cursor + 38);
    const localHeaderOffset32 = readU32LE(cdBytes, cursor + 42);

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > cdBytes.byteLength) {
      throw new ComicFormatError(
        "corrupt-file",
        "Failed to read CBZ archive: truncated central directory entry.",
      );
    }

    const nameBytes = cdBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const extraBytes = cdBytes.subarray(
      cursor + 46 + nameLen,
      cursor + 46 + nameLen + extraLen,
    );
    cursor = nextCursor;

    const resolved = applyZip64ExtraField(extraBytes, {
      uncompressedSize: uncompressedSize32,
      compressedSize: compressedSize32,
      localHeaderOffset: localHeaderOffset32,
      diskNumberStart: diskNumberStart16,
    });

    if (resolved.diskNumberStart > 0) {
      throw new ComicFormatError(
        "multipart-unsupported",
        "Split or multipart CBZ archives are not supported.",
      );
    }

    const filename = decodeZipFilename(nameBytes, flags);
    if (
      isDirectoryEntry(filename, versionMadeBy, externalAttr) ||
      isSymlinkEntry(versionMadeBy, externalAttr)
    ) {
      continue;
    }

    if (!isComicImagePath(filename)) {
      continue;
    }

    if (
      (flags & ZIP_FLAG_ENCRYPTED) !== 0 ||
      (flags & ZIP_FLAG_STRONG_ENCRYPTED) !== 0 ||
      compression === ZIP_METHOD_AES
    ) {
      throw new ComicFormatError(
        "encrypted",
        "Password-protected or encrypted CBZ archives are not supported.",
      );
    }

    if (resolved.uncompressedSize <= 0) {
      continue;
    }

    if (resolved.uncompressedSize > LIMITS.maxPageBlobBytes) {
      throw new ComicFormatError(
        "page-too-large",
        `Page "${filename}" exceeds the maximum allowed size of ${LIMITS.maxPageBlobBytes} bytes.`,
      );
    }

    if (
      compression !== ZIP_METHOD_STORE &&
      compression !== ZIP_METHOD_DEFLATE
    ) {
      throw new ComicFormatError(
        "unsupported-format",
        `CBZ page "${filename}" uses unsupported ZIP compression method ${compression}.`,
      );
    }

    pages.push({
      filename,
      compression,
      compressedSize: resolved.compressedSize,
      uncompressedSize: resolved.uncompressedSize,
      localHeaderOffset: resolved.localHeaderOffset,
    });

    if (pages.length > LIMITS.maxPages) {
      throw new ComicFormatError(
        "too-many-pages",
        `CBZ archive has more than ${LIMITS.maxPages} pages.`,
      );
    }
  }

  if (pages.length === 0) {
    throw new ComicFormatError(
      "no-pages",
      "CBZ archive contains no supported comic pages.",
    );
  }

  pages.sort((a, b) => compareNaturalPaths(a.filename, b.filename));
  return pages;
}

async function resolveEntryDataRange(
  handle: FileHandle,
  fileSize: number,
  entry: CbzEntry,
): Promise<{ dataOffset: number; compressedSize: number }> {
  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > fileSize) {
    throw new ComicFormatError(
      "corrupt-file",
      `Failed to extract CBZ page "${entry.filename}": local file header is out of bounds.`,
    );
  }

  const localHeader = await readHandleRange(handle, entry.localHeaderOffset, 30);
  if (
    localHeader.byteLength < 30 ||
    readU32LE(localHeader, 0) !== LOCAL_FILE_SIGNATURE
  ) {
    throw new ComicFormatError(
      "corrupt-file",
      `Failed to extract CBZ page "${entry.filename}": invalid local file header.`,
    );
  }

  const localFlags = readU16LE(localHeader, 6);
  const localCompression = readU16LE(localHeader, 8);
  if (
    (localFlags & ZIP_FLAG_ENCRYPTED) !== 0 ||
    (localFlags & ZIP_FLAG_STRONG_ENCRYPTED) !== 0 ||
    localCompression === ZIP_METHOD_AES
  ) {
    throw new ComicFormatError(
      "encrypted",
      "Password-protected or encrypted CBZ archives are not supported.",
    );
  }

  const localNameLen = readU16LE(localHeader, 26);
  const localExtraLen = readU16LE(localHeader, 28);
  const dataOffset = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;

  if (
    entry.compressedSize <= 0 ||
    dataOffset + entry.compressedSize > fileSize
  ) {
    throw new ComicFormatError(
      "corrupt-file",
      `Failed to extract CBZ page "${entry.filename}": entry data is truncated or out of bounds.`,
    );
  }

  return { dataOffset, compressedSize: entry.compressedSize };
}

async function extractEntryToFile(
  srcHandle: FileHandle,
  fileSize: number,
  entry: CbzEntry,
  outFile: File,
  remainingArchiveBudget: number,
): Promise<number> {
  const { dataOffset, compressedSize } = await resolveEntryDataRange(
    srcHandle,
    fileSize,
    entry,
  );

  outFile.create({ overwrite: true });
  const outHandle = outFile.open(FileMode.WriteOnly);

  const head = new Uint8Array(16);
  let headLength = 0;
  let mimeVerified = false;
  let pageBytesWritten = 0;
  let streamError: ComicFormatError | null = null;
  let streamFinished = false;

  const verifyHeadIfReady = (force: boolean): void => {
    if (mimeVerified) {
      return;
    }
    if (headLength >= 16 || (force && headLength > 0)) {
      const mime = sniffImageMime(head.subarray(0, headLength), entry.filename);
      if (!mime) {
        throw new ComicFormatError(
          "invalid-image",
          `Page "${entry.filename}" is not a supported image.`,
        );
      }
      mimeVerified = true;
    }
  };

  const writeDecodedChunk = (chunk: Uint8Array): void => {
    if (chunk.byteLength === 0) {
      return;
    }
    pageBytesWritten += chunk.byteLength;
    if (pageBytesWritten > LIMITS.maxPageBlobBytes) {
      throw new ComicFormatError(
        "page-too-large",
        `Page "${entry.filename}" exceeded the maximum allowed size of ${LIMITS.maxPageBlobBytes} bytes.`,
      );
    }
    if (pageBytesWritten > remainingArchiveBudget) {
      throw new ComicFormatError(
        "file-too-large",
        `CBZ archive exceeded the maximum extracted size of ${LIMITS.maxTotalExtractedBytes} bytes.`,
      );
    }

    if (headLength < 16) {
      const needed = Math.min(16 - headLength, chunk.byteLength);
      head.set(chunk.subarray(0, needed), headLength);
      headLength += needed;
    }
    verifyHeadIfReady(false);

    outHandle.writeBytesSync(chunk);
  };

  try {
    if (entry.compression === ZIP_METHOD_STORE) {
      let remaining = compressedSize;
      let offset = dataOffset;
      while (remaining > 0) {
        const toRead = Math.min(LIMITS.cbzChunkBytes, remaining);
        const chunk = await readHandleRange(srcHandle, offset, toRead);
        if (chunk.byteLength === 0) {
          throw new ComicFormatError(
            "corrupt-file",
            `Failed to extract CBZ page "${entry.filename}": unexpected end of file.`,
          );
        }
        writeDecodedChunk(chunk);
        offset += chunk.byteLength;
        remaining -= chunk.byteLength;
      }
    } else {
      const inflate = new Inflate((data: Uint8Array, final: boolean) => {
        if (streamError) {
          return;
        }
        try {
          if (data) {
            writeDecodedChunk(data);
          }
          if (final) {
            streamFinished = true;
          }
        } catch (error) {
          streamError =
            error instanceof ComicFormatError
              ? error
              : new ComicFormatError(
                  "corrupt-file",
                  `Failed to extract CBZ page "${entry.filename}": ${getErrorMessage(error)}`,
                  { cause: error },
                );
        }
      });

      const pushChunk = (chunk: Uint8Array, isFinal: boolean): void => {
        try {
          inflate.push(chunk, isFinal);
        } catch (error) {
          if (streamError) {
            throw streamError;
          }
          if (error instanceof ComicFormatError) {
            throw error;
          }
          throw new ComicFormatError(
            "corrupt-file",
            `Failed to extract CBZ page "${entry.filename}": ${getErrorMessage(error)}`,
            { cause: error },
          );
        }
        if (streamError) {
          throw streamError;
        }
      };

      let remaining = compressedSize;
      let offset = dataOffset;
      while (remaining > 0 && !streamFinished) {
        const toRead = Math.min(LIMITS.cbzChunkBytes, remaining);
        const chunk = await readHandleRange(srcHandle, offset, toRead);
        if (chunk.byteLength === 0) {
          throw new ComicFormatError(
            "corrupt-file",
            `Failed to extract CBZ page "${entry.filename}": unexpected end of file.`,
          );
        }
        offset += chunk.byteLength;
        remaining -= chunk.byteLength;
        pushChunk(chunk, remaining === 0);
      }

      if (!streamFinished) {
        pushChunk(new Uint8Array(0), true);
      }
    }

    if (pageBytesWritten <= 0) {
      throw new ComicFormatError(
        "invalid-image",
        `Page "${entry.filename}" is empty.`,
      );
    }
    verifyHeadIfReady(true);
    return pageBytesWritten;
  } finally {
    outHandle.close();
  }
}

export async function extractCbzPages(
  uri: string,
  destinationUri: string,
): Promise<string[]> {
  const destinationDir: Directory = assertDestinationDirectory(destinationUri);
  const { handle, size } = openSourceFileReadOnly(uri);
  const createdFiles: File[] = [];

  try {
    if (size > LIMITS.maxCbzFileBytes) {
      throw new ComicFormatError(
        "file-too-large",
        `CBZ file exceeds the maximum allowed size of ${LIMITS.maxCbzFileBytes} bytes.`,
      );
    }

    const pages = await readCentralDirectoryPages(handle, size);
    let totalExtractedBytes = 0;

    for (let index = 0; index < pages.length; index++) {
      const entry = pages[index];
      if (!entry) {
        continue;
      }

      const outputName = formatExtractedPageFilename(
        index,
        pages.length,
        entry.filename,
      );
      const outFile = new File(destinationDir, outputName);
      createdFiles.push(outFile);

      const remainingBudget =
        LIMITS.maxTotalExtractedBytes - totalExtractedBytes;
      const written = await extractEntryToFile(
        handle,
        size,
        entry,
        outFile,
        remainingBudget,
      );
      totalExtractedBytes += written;
    }

    return createdFiles.map((file) => file.uri);
  } catch (error) {
    for (const file of createdFiles) {
      try {
        if (file.exists) {
          file.delete();
        }
      } catch {
        // Best-effort cleanup of partial extracted pages.
      }
    }
    if (error instanceof ComicFormatError) {
      throw error;
    }
    throw new ComicFormatError(
      "corrupt-file",
      `Failed to extract CBZ archive: ${getErrorMessage(error)}`,
      { cause: error },
    );
  } finally {
    handle.close();
  }
}

import {
  BlobReader,
  ERR_ENCRYPTED,
  ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  ERR_SPLIT_ZIP_FILE,
  ERR_UNSUPPORTED_ENCRYPTION,
  ZipReader,
  type FileEntry,
} from "@zip.js/zip.js";
import {
  ComicFormatError,
  LIMITS,
  assertNotClosed,
  assertPageIndex,
  compareNaturalPaths,
  getErrorMessage,
  isComicImagePath,
  normalizeImageBlob,
  type ComicSource,
} from "./format-shared";

function mapZipError(
  error: unknown,
  fallbackMessage: string,
): ComicFormatError {
  if (error instanceof ComicFormatError) {
    return error;
  }
  const message = getErrorMessage(error);
  if (
    message === ERR_ENCRYPTED ||
    message === ERR_ENCRYPTED_CENTRAL_DIRECTORY ||
    message === ERR_UNSUPPORTED_ENCRYPTION
  ) {
    return new ComicFormatError(
      "encrypted",
      "Password-protected or encrypted CBZ archives are not supported.",
      { cause: error },
    );
  }
  if (message === ERR_SPLIT_ZIP_FILE) {
    return new ComicFormatError(
      "multipart-unsupported",
      "Split or multipart CBZ archives are not supported.",
      { cause: error },
    );
  }
  return new ComicFormatError(
    "corrupt-file",
    `${fallbackMessage}: ${message}`,
    {
      cause: error,
    },
  );
}

async function readEntryBounded(
  entry: FileEntry,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Blob> {
  if (entry.uncompressedSize > maxBytes) {
    throw new ComicFormatError(
      "page-too-large",
      `Page "${entry.filename}" exceeds the maximum allowed size of ${maxBytes} bytes.`,
    );
  }

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;

  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        throw new ComicFormatError(
          "page-too-large",
          `Page "${entry.filename}" exceeded the maximum allowed size of ${maxBytes} bytes.`,
        );
      }
      // Copy into an ArrayBuffer-backed view so Blob accepts it under strict TS.
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      chunks.push(copy);
    },
  });

  await entry.getData(writable, {
    useWebWorkers: true,
    signal,
    preventClose: false,
  });

  return new Blob(chunks);
}

export async function openCbz(file: File): Promise<ComicSource> {
  if (file.size > LIMITS.maxCbzFileBytes) {
    throw new ComicFormatError(
      "file-too-large",
      `CBZ file exceeds the maximum allowed size of ${LIMITS.maxCbzFileBytes} bytes.`,
    );
  }

  const zipReader = new ZipReader(new BlobReader(file), {
    useWebWorkers: true,
  });
  const pages: FileEntry[] = [];
  let closed = false;
  const activeControllers = new Set<AbortController>();

  try {
    let seenEntries = 0;
    for await (const entry of zipReader.getEntriesGenerator()) {
      seenEntries++;
      if (seenEntries > LIMITS.maxArchiveEntries) {
        throw new ComicFormatError(
          "too-many-entries",
          `CBZ archive has more than ${LIMITS.maxArchiveEntries} entries.`,
        );
      }
      if ((entry.diskNumberStart ?? 0) > 0) {
        throw new ComicFormatError(
          "multipart-unsupported",
          "Split or multipart CBZ archives are not supported.",
        );
      }
      if (entry.directory || entry.symlink) {
        continue;
      }
      if (!isComicImagePath(entry.filename)) {
        continue;
      }
      if (entry.encrypted) {
        throw new ComicFormatError(
          "encrypted",
          "Password-protected or encrypted CBZ archives are not supported.",
        );
      }
      if (entry.uncompressedSize <= 0) {
        continue;
      }
      pages.push(entry);
      if (pages.length > LIMITS.maxPages) {
        throw new ComicFormatError(
          "too-many-pages",
          `CBZ archive has more than ${LIMITS.maxPages} pages.`,
        );
      }
    }
  } catch (error) {
    await zipReader.close().catch(() => undefined);
    throw mapZipError(error, "Failed to read CBZ archive");
  }

  if (pages.length === 0) {
    await zipReader.close().catch(() => undefined);
    throw new ComicFormatError(
      "no-pages",
      "CBZ archive contains no supported comic pages.",
    );
  }

  pages.sort((a, b) => compareNaturalPaths(a.filename, b.filename));

  return {
    count: pages.length,
    async page(index: number, _width: number): Promise<Blob> {
      assertNotClosed(closed);
      assertPageIndex(index, pages.length);

      const entry = pages[index];
      if (!entry) {
        throw new ComicFormatError(
          "invalid-page-index",
          `Missing page entry at index ${index}.`,
        );
      }

      const controller = new AbortController();
      activeControllers.add(controller);
      try {
        const raw = await readEntryBounded(
          entry,
          LIMITS.maxPageBlobBytes,
          controller.signal,
        );
        assertNotClosed(closed);
        return await normalizeImageBlob(raw, entry.filename);
      } catch (error) {
        if (closed) {
          throw new ComicFormatError(
            "closed",
            "Comic source was closed while reading a page.",
            {
              cause: error,
            },
          );
        }
        throw mapZipError(
          error,
          `Failed to extract CBZ page "${entry.filename}"`,
        );
      } finally {
        activeControllers.delete(controller);
      }
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      for (const controller of activeControllers) {
        controller.abort();
      }
      activeControllers.clear();
      await zipReader.close().catch(() => undefined);
    },
  };
}

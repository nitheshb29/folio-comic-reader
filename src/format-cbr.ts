import { Archive } from "libarchive.js";

type ArchiveReader = Awaited<ReturnType<typeof Archive.open>>;
import {
  ByteBoundedBlobCache,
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

interface ExtractableEntry {
  readonly name: string;
  readonly size: number;
  extract: () => Promise<unknown>;
}

interface CbrPageEntry {
  readonly displayPath: string;
  readonly entry: ExtractableEntry;
}

let libarchiveInitialized = false;

function resolveLibarchiveWorkerUrl(): string {
  const metaEnv = (import.meta as ImportMeta & { env?: { BASE_URL?: string } })
    .env;
  const rawBase = metaEnv?.BASE_URL ?? "/";
  const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  const relative = `${base}libarchive/worker-bundle.js`;
  if (typeof globalThis.location?.href === "string") {
    return new URL(relative, globalThis.location.href).href;
  }
  return relative;
}

function ensureLibarchiveInitialized(): void {
  if (libarchiveInitialized) {
    return;
  }
  Archive.init({
    workerUrl: resolveLibarchiveWorkerUrl(),
  });
  libarchiveInitialized = true;
}

function isExtractableEntry(value: unknown): value is ExtractableEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.size === "number" &&
    typeof candidate.extract === "function"
  );
}

function mapCbrError(
  error: unknown,
  fallbackMessage: string,
): ComicFormatError {
  if (error instanceof ComicFormatError) {
    return error;
  }
  const message = getErrorMessage(error);
  if (/password|encrypt|passphrase/i.test(message)) {
    return new ComicFormatError(
      "encrypted",
      "Password-protected or encrypted CBR archives are not supported.",
      { cause: error },
    );
  }
  if (/volume|multipart|missing.*part|next.*disk/i.test(message)) {
    return new ComicFormatError(
      "multipart-unsupported",
      "Split or multipart CBR archives are not supported.",
      { cause: error },
    );
  }
  if (/worker|wasm|fetch|network|404/i.test(message)) {
    return new ComicFormatError(
      "worker-error",
      `Failed to load CBR decoder worker assets: ${message}`,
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

export async function openCbr(file: File): Promise<ComicSource> {
  if (file.size > LIMITS.maxCbrFileBytes) {
    throw new ComicFormatError(
      "file-too-large",
      `CBR file exceeds the maximum allowed size of ${LIMITS.maxCbrFileBytes} bytes.`,
    );
  }

  ensureLibarchiveInitialized();

  let reader: ArchiveReader;
  try {
    reader = await Archive.open(file);
  } catch (error) {
    throw mapCbrError(error, "Failed to open CBR archive");
  }

  const pages: CbrPageEntry[] = [];
  const cache = new ByteBoundedBlobCache(LIMITS.maxCbrCacheBytes);
  let closed = false;
  // libarchive.js stores a single active native handle on the worker instance, so
  // all operations on a reader must be serialized.
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  try {
    const encrypted = await enqueue(() => reader.hasEncryptedData());
    if (encrypted === true) {
      throw new ComicFormatError(
        "encrypted",
        "Password-protected or encrypted CBR archives are not supported.",
      );
    }

    const entries = await enqueue(async () => reader.getFilesArray());
    if (entries.length > LIMITS.maxArchiveEntries) {
      throw new ComicFormatError(
        "too-many-entries",
        `CBR archive has more than ${LIMITS.maxArchiveEntries} entries.`,
      );
    }

    for (const item of entries) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const record = item as { file?: unknown; path?: unknown };
      if (!isExtractableEntry(record.file)) {
        continue;
      }
      const parentPath = typeof record.path === "string" ? record.path : "";
      const displayPath = `${parentPath}${record.file.name}`;
      if (!isComicImagePath(displayPath)) {
        continue;
      }
      if (record.file.size <= 0) {
        continue;
      }
      pages.push({ displayPath, entry: record.file });
      if (pages.length > LIMITS.maxPages) {
        throw new ComicFormatError(
          "too-many-pages",
          `CBR archive has more than ${LIMITS.maxPages} pages.`,
        );
      }
    }
  } catch (error) {
    closed = true;
    await reader.close().catch(() => undefined);
    throw mapCbrError(error, "Failed to read CBR archive");
  }

  if (pages.length === 0) {
    closed = true;
    await reader.close().catch(() => undefined);
    throw new ComicFormatError(
      "no-pages",
      "CBR archive contains no supported comic pages.",
    );
  }

  pages.sort((a, b) => compareNaturalPaths(a.displayPath, b.displayPath));

  return {
    count: pages.length,
    async page(index: number, _width: number): Promise<Blob> {
      assertNotClosed(closed);
      assertPageIndex(index, pages.length);

      const cached = cache.get(index);
      if (cached) {
        return cached;
      }

      const item = pages[index];
      if (!item) {
        throw new ComicFormatError(
          "invalid-page-index",
          `Missing page entry at index ${index}.`,
        );
      }

      if (item.entry.size > LIMITS.maxPageBlobBytes) {
        throw new ComicFormatError(
          "page-too-large",
          `Page "${item.displayPath}" exceeds the maximum allowed size of ${LIMITS.maxPageBlobBytes} bytes.`,
        );
      }

      try {
        const blob = await enqueue(async () => {
          assertNotClosed(closed);
          const again = cache.get(index);
          if (again) {
            return again;
          }
          const extracted = await item.entry.extract();
          assertNotClosed(closed);
          if (!(extracted instanceof Blob)) {
            throw new ComicFormatError(
              "corrupt-file",
              `CBR decoder did not return image data for "${item.displayPath}".`,
            );
          }
          const normalized = await normalizeImageBlob(
            extracted,
            item.displayPath,
          );
          cache.set(index, normalized);
          return normalized;
        });
        return blob;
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
        throw mapCbrError(
          error,
          `Failed to extract CBR page "${item.displayPath}"`,
        );
      }
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      cache.clear();
      await queue;
      await reader.close().catch(() => undefined);
    },
  };
}

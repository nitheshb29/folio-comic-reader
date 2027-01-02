import { createSHA256 } from "hash-wasm";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { openComic } from "./formats";

export type Book = {
  id: string;
  title: string;
  format: string;
  count: number;
  index: number;
  rtl: boolean;
  updated: number;
  cover: Blob;
  size: number;
};

type StoredBook = Omit<Book, "cover"> & { cover: Blob | ArrayBuffer };

function restoreBook(book: StoredBook): Book {
  return {
    ...book,
    cover: book.cover instanceof Blob ? book.cover : new Blob([book.cover]),
  };
}

async function storedBook(db: IDBPDatabase<FolioDB>, id: string) {
  const book = await db.get(BOOKS_STORE, id);
  return book && restoreBook(book);
}

interface FolioDB extends DBSchema {
  positions: { key: string; value: Pick<Book, "index" | "updated" | "rtl"> };
  files: { key: string; value: Blob | ArrayBuffer };
  books: {
    key: string;
    value: StoredBook;
    indexes: {
      updated: number;
    };
  };
}

type OpfsFileHandle = FileSystemFileHandle & {
  move?: (
    directory: FileSystemDirectoryHandle,
    newName: string,
  ) => Promise<void>;
};

type OpfsDirectoryHandle = FileSystemDirectoryHandle & {
  keys?: () => AsyncIterableIterator<string>;
};

const DB_NAME = "folio-reader";
const DB_VERSION = 3;
const BOOKS_STORE = "books";
const OPFS_BOOKS_DIR = "books";
const TEMP_PREFIX = ".tmp-";
const SUPPORTED_FORMATS = new Set(["CBZ", "CBR", "PDF"]);
const FILE_READ_BLOCK_SIZE = 1024 * 1024;

const COVER_MAX_WIDTH = 320;
const COVER_MAX_HEIGHT = 480;
const COVER_QUALITY_WEBP = 0.78;
const COVER_QUALITY_JPEG = 0.8;

const activeImports = new Map<string, number>();
const commitLocks = new Map<string, Promise<void>>();
let dbPromise: Promise<IDBPDatabase<FolioDB>> | null = null;
let persistRequested = false;

function acquireName(name: string): void {
  activeImports.set(name, (activeImports.get(name) ?? 0) + 1);
}

function releaseName(name: string): void {
  const next = (activeImports.get(name) ?? 1) - 1;
  if (next <= 0) {
    activeImports.delete(name);
  } else {
    activeImports.set(name, next);
  }
}

async function withCommitLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = commitLocks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain = previous.then(() => current);
  commitLocks.set(id, chain);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (commitLocks.get(id) === chain) {
      commitLocks.delete(id);
    }
  }
}

function getErrorName(err: unknown): string | undefined {
  if (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    typeof err.name === "string"
  ) {
    return err.name;
  }
  return undefined;
}

function isNotFoundError(err: unknown): boolean {
  return getErrorName(err) === "NotFoundError";
}

function isValidBookId(id: string): boolean {
  return (
    id.length > 0 &&
    id !== "." &&
    id !== ".." &&
    !id.startsWith(TEMP_PREFIX) &&
    !id.includes("/") &&
    !id.includes("\\")
  );
}

function clampIndex(index: number, count: number): number {
  const max = Math.max(0, Math.trunc(count) - 1);
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), max));
}

function parseFileMeta(fileName: string): { title: string; format: string } {
  const dot = fileName.lastIndexOf(".");
  const format = dot > 0 ? fileName.slice(dot + 1).toUpperCase() : "";
  if (!SUPPORTED_FORMATS.has(format)) {
    throw new Error(
      "Unsupported comic format. Choose a CBZ, CBR, or PDF file.",
    );
  }
  const stem = fileName.slice(0, dot);
  const title =
    stem.replace(/_+/g, " ").replace(/\s+/g, " ").trim() ||
    fileName.trim() ||
    "Untitled";
  return { title, format };
}

function getDB(): Promise<IDBPDatabase<FolioDB>> {
  if (dbPromise !== null) return dbPromise;
  const promise = openDB<FolioDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains("positions"))
        db.createObjectStore("positions");
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
      if (!db.objectStoreNames.contains(BOOKS_STORE)) {
        const store = db.createObjectStore(BOOKS_STORE, { keyPath: "id" });
        store.createIndex("updated", "updated");
      }
    },
    blocking(_currentVersion, _blockedVersion, event) {
      const target = event.target;
      if (target instanceof IDBDatabase) {
        target.close();
      }
      if (dbPromise === promise) {
        dbPromise = null;
      }
    },
    terminated() {
      if (dbPromise === promise) {
        dbPromise = null;
      }
    },
  });
  dbPromise = promise;
  void promise.catch((err: unknown) => {
    if (dbPromise === promise) {
      dbPromise = null;
    }
  });
  return dbPromise;
}

async function requestPersistentStorage(): Promise<void> {
  if (persistRequested) return;
  persistRequested = true;
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.persist !== "function"
  ) {
    return;
  }
  try {
    await navigator.storage.persist();
  } catch {
    // Best-effort only; storage still works without persistence granted.
  }
}

async function getBooksDir(): Promise<OpfsDirectoryHandle> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== "function"
  ) {
    throw new Error(
      "Offline book storage (OPFS) is unavailable in this browser context.",
    );
  }
  const root = await navigator.storage.getDirectory();
  return (await root.getDirectoryHandle(OPFS_BOOKS_DIR, {
    create: true,
  })) as OpfsDirectoryHandle;
}

async function hasOpfsFile(
  dir: OpfsDirectoryHandle,
  name: string,
): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (err) {
    if (isNotFoundError(err)) return false;
    throw err;
  }
}

async function removeOpfsEntryBestEffort(
  dir: OpfsDirectoryHandle,
  name: string,
): Promise<void> {
  try {
    await dir.removeEntry(name);
  } catch {
    // Ignore missing entries or secondary cleanup errors.
  }
}

async function cleanupOrphanFiles(
  validIds: ReadonlySet<string>,
): Promise<void> {
  try {
    const dir = await getBooksDir();
    if (typeof dir.keys !== "function") return;
    const toRemove: string[] = [];
    for await (const name of dir.keys()) {
      if (activeImports.has(name)) continue;
      if (name.startsWith(TEMP_PREFIX) || !validIds.has(name)) {
        toRemove.push(name);
      }
    }
    for (const name of toRemove) {
      if (!activeImports.has(name)) {
        await removeOpfsEntryBestEffort(dir, name);
      }
    }
  } catch {
    // Orphan cleanup is best-effort and must not hide committed library state.
  }
}

async function* readFileBlocks(file: File, signal: AbortSignal) {
  // Safari can fail to stream a large received File. Read bounded slices as
  // the sender does, without loading the entire comic into memory.
  for (let offset = 0; offset < file.size; offset += FILE_READ_BLOCK_SIZE) {
    signal.throwIfAborted();
    const end = Math.min(offset + FILE_READ_BLOCK_SIZE, file.size);
    const buffer = await file.slice(offset, end).arrayBuffer();
    signal.throwIfAborted();
    if (buffer.byteLength !== end - offset) {
      throw new Error("File ended before all bytes could be read.");
    }
    yield new Uint8Array(buffer);
  }
}

async function hashFile(file: File, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const hasher = await createSHA256();
  hasher.init();
  for await (const block of readFileBlocks(file, signal)) hasher.update(block);
  signal.throwIfAborted();
  return hasher.digest("hex");
}

async function writeFileToHandle(
  source: File,
  handle: FileSystemFileHandle,
  signal: AbortSignal,
): Promise<number> {
  signal.throwIfAborted();
  const writable = await handle.createWritable();
  let bytesWritten = 0;
  try {
    for await (const block of readFileBlocks(source, signal)) {
      await writable.write(block);
      bytesWritten += block.byteLength;
    }
    signal.throwIfAborted();
    await writable.close();
    return bytesWritten;
  } catch (err) {
    await writable.abort(err).catch(() => undefined);
    throw err;
  }
}

async function commitTempFile(
  dir: OpfsDirectoryHandle,
  tempHandle: OpfsFileHandle,
  tempName: string,
  targetId: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  if (typeof tempHandle.move === "function") {
    // WebKit requires the destination directory even for a rename.
    await tempHandle.move(dir, targetId);
    return;
  }
  const sourceFile = await tempHandle.getFile();
  const destHandle = await dir.getFileHandle(targetId, { create: true });
  try {
    const written = await writeFileToHandle(sourceFile, destHandle, signal);
    if (written !== sourceFile.size) {
      throw new Error("Import copy did not finish writing all bytes.");
    }
  } catch (err) {
    await removeOpfsEntryBestEffort(dir, targetId);
    throw err;
  }
  await removeOpfsEntryBestEffort(dir, tempName);
}

function fitDimensions(
  width: number,
  height: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: COVER_MAX_WIDTH, height: COVER_MAX_HEIGHT };
  }
  const scale = Math.min(1, COVER_MAX_WIDTH / width, COVER_MAX_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });
}

async function createCoverThumbnail(rawCover: Blob): Promise<Blob> {
  if (typeof createImageBitmap !== "function") {
    return rawCover;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(rawCover);
    const { width, height } = fitDimensions(bitmap.width, bitmap.height);

    if (typeof OffscreenCanvas === "function") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (ctx !== null) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        const webp = await canvas.convertToBlob({
          type: "image/webp",
          quality: COVER_QUALITY_WEBP,
        });
        if (webp.type === "image/webp") return webp;
        return await canvas.convertToBlob({
          type: "image/jpeg",
          quality: COVER_QUALITY_JPEG,
        });
      }
    }

    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (ctx !== null) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        const webp = await canvasToBlob(
          canvas,
          "image/webp",
          COVER_QUALITY_WEBP,
        );
        if (webp !== null && webp.type === "image/webp") return webp;
        const jpeg = await canvasToBlob(
          canvas,
          "image/jpeg",
          COVER_QUALITY_JPEG,
        );
        if (jpeg !== null) return jpeg;
      }
    }

    return rawCover;
  } catch {
    return rawCover;
  } finally {
    bitmap?.close();
  }
}

const hasWebLocks = typeof navigator.locks?.request === "function";

export function withBrowserLock<T>(
  name: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (hasWebLocks) return navigator.locks.request(name, { signal }, task);
  // Serialize this tab. IndexedDB transactions protect writes across tabs.
  return withCommitLock(name, task);
}

export async function listBooks(): Promise<Book[]> {
  const db = await getDB();
  return withBrowserLock("folio-library", async () => {
    const books = (await db.getAll(BOOKS_STORE)).map(restoreBook);
    await Promise.all(
      books.map(async (book) =>
        Object.assign(book, await db.get("positions", book.id)),
      ),
    );
    const validIds = new Set(books.map((book) => book.id));
    if (hasWebLocks) await cleanupOrphanFiles(validIds);
    books.sort((a, b) => b.updated - a.updated);
    return books;
  });
}

export const compatibilityMode =
  !hasWebLocks ||
  !navigator.storage?.getDirectory ||
  !crypto.randomUUID ||
  new URL(location.href).searchParams.get("compat") === "1";
export async function importBook(
  file: File,
  signal: AbortSignal,
  fileName = file.name,
  expectedId?: string,
): Promise<Book> {
  let stage = "Opening library";
  try {
    return await withBrowserLock(
      "folio-library",
      async () => {
        signal.throwIfAborted();
        const metadata = parseFileMeta(fileName);
        const { title, format } = metadata;
        stage = "Reading file";
        const id = await hashFile(file, signal);
        if (expectedId && id !== expectedId)
          throw new Error(
            "The downloaded file differs from the comic saved to Drive.",
          );
        stage = "Checking library";
        const db = await getDB();
        const existing = await storedBook(db, id);
        if (existing && (await db.getKey("files", id))) return existing;
        stage = "Saving local file";
        if (!compatibilityMode)
          try {
            return await importOpfs(file, signal, id, metadata);
          } catch (error) {
            signal.throwIfAborted();
            if (
              !(
                error instanceof TypeError &&
                /not enough arguments/i.test(error.message)
              ) &&
              ![
                "UnknownError",
                "NotSupportedError",
                "InvalidStateError",
              ].includes(getErrorName(error) ?? "") &&
              typeof FileSystemFileHandle !== "undefined" &&
              typeof FileSystemFileHandle.prototype.createWritable ===
                "function"
            )
              throw error;
          }
        // Some WebKit builds expose OPFS but cannot finish a writable stream.
        stage = "Opening comic";
        const comic = await openComic(file);
        try {
          stage = "Reading cover";
          const cover = await createCoverThumbnail(
            await comic.page(0, COVER_MAX_WIDTH),
          );
          const book = existing ?? {
            id,
            title,
            format,
            count: comic.count,
            index: 0,
            rtl: false,
            updated: Date.now(),
            cover,
            size: file.size,
          };
          signal.throwIfAborted();
          stage = "Saving to library";
          const store = async (
            data: Blob | ArrayBuffer,
            thumbnail: Blob | ArrayBuffer,
          ) => {
            signal.throwIfAborted();
            const tx = db.transaction(["books", "files"], "readwrite");
            await Promise.all([
              tx.objectStore("files").put(data, id),
              tx.objectStore("books").put({ ...book, cover: thumbnail }),
              tx.done,
            ]);
          };
          try {
            await store(file.slice(), book.cover);
          } catch (error) {
            // Private WebKit storage can reject Blob values even when IndexedDB works.
            if (
              !(error instanceof Error) ||
              !/preparing Blob\/File data|BlobURLs are not yet supported/i.test(
                error.message,
              )
            )
              throw error;
            signal.throwIfAborted();
            await store(
              await file.arrayBuffer(),
              await book.cover.arrayBuffer(),
            );
          }
          return book;
        } finally {
          await comic.close();
        }
      },
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      stage + " — " + (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
}
async function importOpfs(
  file: File,
  signal: AbortSignal,
  id: string,
  { title, format }: ReturnType<typeof parseFileMeta>,
): Promise<Book> {
  signal.throwIfAborted();
  if (file.size <= 0) {
    throw new Error("This file is empty.");
  }

  void requestPersistentStorage();

  const [db, dir] = await Promise.all([getDB(), getBooksDir()]);
  signal.throwIfAborted();

  const existing = await storedBook(db, id);
  if (existing !== undefined && (await hasOpfsFile(dir, id))) {
    return existing;
  }

  const tempName = `${TEMP_PREFIX}${id}-${crypto.randomUUID()}`;
  let tempExists = false;

  acquireName(tempName);
  try {
    const tempHandle = (await dir.getFileHandle(tempName, {
      create: true,
    })) as OpfsFileHandle;
    tempExists = true;

    const bytesWritten = await writeFileToHandle(file, tempHandle, signal);
    const storedFile = await tempHandle.getFile();
    if (bytesWritten !== file.size || storedFile.size !== file.size) {
      throw new Error("Import did not finish writing the complete file.");
    }

    signal.throwIfAborted();

    let count = 0;
    let cover: Blob;
    const comic = await openComic(storedFile);
    try {
      signal.throwIfAborted();
      if (!Number.isInteger(comic.count) || comic.count <= 0) {
        throw new Error("This file has no readable pages.");
      }
      count = comic.count;
      if (existing !== undefined && existing.cover.size > 0) {
        cover = existing.cover;
      } else {
        const rawCover = await comic.page(0, COVER_MAX_WIDTH);
        signal.throwIfAborted();
        cover = await createCoverThumbnail(rawCover);
      }
    } finally {
      await comic.close().catch(() => undefined);
    }

    signal.throwIfAborted();

    return await withCommitLock(id, async () => {
      signal.throwIfAborted();
      acquireName(id);
      let movedNew = false;
      let committed = false;
      try {
        const current = await storedBook(db, id);
        if (current !== undefined) {
          if (!(await hasOpfsFile(dir, id))) {
            await commitTempFile(dir, tempHandle, tempName, id, signal);
            tempExists = false;
          }
          committed = true;
          return current;
        }

        const candidate: Book = {
          id,
          title,
          format,
          count,
          index: 0,
          rtl: false,
          updated: Date.now(),
          cover,
          size: storedFile.size,
        };

        await commitTempFile(dir, tempHandle, tempName, id, signal);
        movedNew = true;
        tempExists = false;

        const tx = db.transaction(BOOKS_STORE, "readwrite");
        const done = tx.done;
        done.catch(() => undefined);
        try {
          signal.throwIfAborted();
          const store = tx.objectStore(BOOKS_STORE);
          await store.put(candidate);
          await done;
          committed = true;
          return candidate;
        } catch (err) {
          try {
            tx.abort();
          } catch {
            // Transaction may already be finished or aborted.
          }
          throw err;
        }
      } finally {
        if (movedNew && !committed) {
          await removeOpfsEntryBestEffort(dir, id);
        }
        releaseName(id);
      }
    });
  } finally {
    if (tempExists) {
      await removeOpfsEntryBestEffort(dir, tempName);
    }
    releaseName(tempName);
  }
}

export async function getFile(id: string): Promise<File> {
  if (!isValidBookId(id)) {
    throw new Error("Invalid book identifier.");
  }
  const fallback = await (await getDB()).get("files", id);
  if (fallback) return new File([fallback], id);
  const dir = await getBooksDir();
  try {
    const handle = await dir.getFileHandle(id);
    return await handle.getFile();
  } catch (err) {
    if (isNotFoundError(err)) {
      throw new Error(
        "Book file is missing from local storage. Reimport the file to continue reading.",
        {
          cause: err,
        },
      );
    }
    throw err;
  }
}

export async function saveBook(book: Book): Promise<void> {
  if (!isValidBookId(book.id)) {
    throw new Error("Invalid book identifier.");
  }
  const db = await getDB();
  await db.put(
    "positions",
    {
      index: clampIndex(book.index, book.count),
      rtl: book.rtl,
      updated: book.updated,
    },
    book.id,
  );
}

export async function removeBook(id: string): Promise<void> {
  if (!isValidBookId(id)) {
    return;
  }
  const db = await getDB();
  const tx = db.transaction(["books", "files", "positions"], "readwrite");
  await Promise.all([
    tx.objectStore("positions").delete(id),
    tx.objectStore("books").delete(id),
    tx.objectStore("files").delete(id),
    tx.done,
  ]);
  if (!navigator.storage?.getDirectory) return;
  try {
    const dir = await getBooksDir();
    await dir.removeEntry(id);
  } catch (err) {
    if (!isNotFoundError(err)) {
      throw err;
    }
  }
}

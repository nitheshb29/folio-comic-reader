import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { extractPages } from "../formats";
import type { Book } from "../types";

export type { Book };

const BOOKS_DIR_NAME = "books";
const PAGES_DIR_NAME = "pages";
const META_FILE_NAME = "book.json";
const TEMP_PREFIX = ".tmp-";

interface StoredBookRecord {
  id: string;
  title: string;
  coverUri: string;
  coverPath: string | null;
  page: number;
  pageCount: number;
  updatedAt: number;
  pages: string[];
  pagePaths: (string | null)[];
  rtl?: boolean;
  guided?: boolean;
}

const activeImports = new Map<string, number>();
const bookLocks = new Map<string, Promise<void>>();

function acquireImport(id: string): void {
  activeImports.set(id, (activeImports.get(id) ?? 0) + 1);
}

function releaseImport(id: string): void {
  const next = (activeImports.get(id) ?? 1) - 1;
  if (next <= 0) {
    activeImports.delete(id);
  } else {
    activeImports.set(id, next);
  }
}

async function withBookLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = bookLocks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain = previous.then(() => current);
  bookLocks.set(id, chain);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (bookLocks.get(id) === chain) {
      bookLocks.delete(id);
    }
  }
}

function getBooksDir(): Directory {
  return new Directory(Paths.document, BOOKS_DIR_NAME);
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

function clampPage(page: number, pageCount: number): number {
  const max = Math.max(0, Math.trunc(pageCount) - 1);
  if (!Number.isFinite(page)) return 0;
  return Math.max(0, Math.min(Math.trunc(page), max));
}

function titleFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return (
    stem.replace(/_+/g, " ").replace(/\s+/g, " ").trim() ||
    base.trim() ||
    "Untitled"
  );
}

function fileNameFromUri(uri: string): string {
  const clean = uri.split(/[?#]/)[0] ?? "";
  const raw = clean.split("/").pop() ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function makeNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function toRelativeSubpath(baseDirUri: string, targetUri: string): string | null {
  try {
    const basePath = decodeURIComponent(
      new URL(baseDirUri.endsWith("/") ? baseDirUri : `${baseDirUri}/`).pathname,
    );
    const targetPath = decodeURIComponent(new URL(targetUri).pathname);
    if (targetPath.startsWith(basePath)) {
      const rel = targetPath.slice(basePath.length);
      return rel.length > 0 ? rel : null;
    }
  } catch {
    // Fall back to direct string prefix check for non-URL URIs.
  }

  const normalizedBase = baseDirUri.endsWith("/")
    ? baseDirUri
    : `${baseDirUri}/`;
  if (targetUri.startsWith(normalizedBase)) {
    const rel = targetUri.slice(normalizedBase.length);
    if (rel.length === 0) return null;
    try {
      return decodeURIComponent(rel);
    } catch {
      return rel;
    }
  }
  return null;
}

function resolveStoredUri(
  pagesDir: Directory,
  relativePath: string | null | undefined,
  fallbackUri: string,
): string {
  if (typeof relativePath === "string" && relativePath.length > 0) {
    const segments = relativePath.split("/").filter(Boolean);
    if (
      segments.length > 0 &&
      segments.every((seg) => seg !== "." && seg !== "..")
    ) {
      return new File(pagesDir, ...segments).uri;
    }
  }
  return fallbackUri;
}

function deleteDirectoryBestEffort(dir: Directory): void {
  try {
    if (dir.exists) {
      dir.delete();
    }
  } catch {
    // Ignore secondary cleanup errors.
  }
}

function deleteFileBestEffort(file: File): void {
  try {
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Ignore secondary cleanup errors.
  }
}

function cleanupPickedCacheFile(uri: string): void {
  try {
    const cacheRoot = Paths.cache.uri.endsWith("/")
      ? Paths.cache.uri
      : `${Paths.cache.uri}/`;
    const inCache =
      uri.startsWith(cacheRoot) || toRelativeSubpath(cacheRoot, uri) !== null;
    if (!inCache) return;
    deleteFileBestEffort(new File(uri));
  } catch {
    // Cache cleanup is best-effort only.
  }
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0)
  );
}

function toStoredRecord(book: Book, pagesDir: Directory): StoredBookRecord {
  const pageCount =
    Number.isFinite(book.pageCount) && book.pageCount > 0
      ? Math.trunc(book.pageCount)
      : book.pages.length;
  const pages = [...book.pages];
  const coverUri = book.coverUri || pages[0] || "";
  return {
    id: book.id,
    title: book.title,
    coverUri,
    coverPath: coverUri ? toRelativeSubpath(pagesDir.uri, coverUri) : null,
    page: clampPage(book.page, pageCount),
    pageCount,
    updatedAt: Number.isFinite(book.updatedAt) ? book.updatedAt : Date.now(),
    pages,
    pagePaths: pages.map((pageUri) => toRelativeSubpath(pagesDir.uri, pageUri)),
    ...(book.rtl !== undefined ? { rtl: book.rtl } : {}),
    ...(book.guided !== undefined ? { guided: book.guided } : {}),
  };
}

function recordToBook(
  raw: unknown,
  expectedId: string,
  pagesDir: Directory,
): Book | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Partial<StoredBookRecord>;
  if (
    data.id !== expectedId ||
    typeof data.title !== "string" ||
    !isStringArray(data.pages) ||
    data.pages.length === 0
  ) {
    return null;
  }

  const pagePaths = Array.isArray(data.pagePaths) ? data.pagePaths : [];
  const pages = data.pages.map((uri, index) =>
    resolveStoredUri(pagesDir, pagePaths[index], uri),
  );
  const pageCount =
    typeof data.pageCount === "number" &&
    Number.isInteger(data.pageCount) &&
    data.pageCount > 0
      ? data.pageCount
      : pages.length;
  const fallbackCover =
    typeof data.coverUri === "string" && data.coverUri.length > 0
      ? data.coverUri
      : pages[0]!;
  const coverUri = resolveStoredUri(pagesDir, data.coverPath, fallbackCover);
  const page = clampPage(
    typeof data.page === "number" ? data.page : 0,
    pageCount,
  );
  const updatedAt =
    typeof data.updatedAt === "number" && Number.isFinite(data.updatedAt)
      ? data.updatedAt
      : 0;

  const book: Book = {
    id: data.id,
    title: data.title,
    coverUri,
    page,
    pageCount,
    updatedAt,
    pages,
  };
  if (typeof data.rtl === "boolean") {
    book.rtl = data.rtl;
  }
  if (typeof data.guided === "boolean") {
    book.guided = data.guided;
  }
  return book;
}

async function readCommittedBook(
  bookDir: Directory,
  expectedId: string,
): Promise<Book | null> {
  const metaFile = new File(bookDir, META_FILE_NAME);
  if (!metaFile.exists) return null;
  try {
    const raw: unknown = JSON.parse(await metaFile.text());
    return recordToBook(
      raw,
      expectedId,
      new Directory(bookDir, PAGES_DIR_NAME),
    );
  } catch {
    return null;
  }
}

async function writeCommittedBook(
  bookDir: Directory,
  book: Book,
): Promise<void> {
  const pagesDir = new Directory(bookDir, PAGES_DIR_NAME);
  const metaFile = new File(bookDir, META_FILE_NAME);
  const tempMeta = new File(bookDir, `${TEMP_PREFIX}book-${makeNonce()}.json`);
  const record = toStoredRecord(book, pagesDir);

  try {
    tempMeta.create({ intermediates: true, overwrite: true });
    await tempMeta.write(JSON.stringify(record));
    await tempMeta.move(metaFile, { overwrite: true });
  } catch (err) {
    deleteFileBestEffort(tempMeta);
    throw err;
  }
}

/**
 * Lists all durably stored books ordered by most recently updated,
 * pruning incomplete or orphaned directories not actively importing.
 */
export async function listBooks(): Promise<Book[]> {
  const booksDir = getBooksDir();
  if (!booksDir.exists) {
    return [];
  }

  const books: Book[] = [];
  for (const entry of booksDir.list()) {
    if (entry instanceof File) {
      if (!activeImports.has(entry.name)) {
        deleteFileBestEffort(entry);
      }
      continue;
    }

    const dirName = entry.name;
    if (!isValidBookId(dirName)) {
      if (!activeImports.has(dirName)) {
        deleteDirectoryBestEffort(entry);
      }
      continue;
    }

    const book = await readCommittedBook(entry, dirName);
    if (book === null) {
      if (!activeImports.has(dirName)) {
        deleteDirectoryBestEffort(entry);
      }
      continue;
    }

    books.push(book);
  }

  books.sort((a, b) => b.updatedAt - a.updatedAt);
  return books;
}

/**
 * Imports a comic file by URI and filename into durable document storage.
 * Deduplicates by SHA-256 content hash, preserving existing reading progress.
 */
export async function importFile(uri: string, name: string): Promise<Book> {
  const trimmedUri = uri.trim();
  if (!trimmedUri) {
    throw new Error("Opening file — No file URI was provided.");
  }

  let stage = "Reading file";
  try {
    const sourceFile = new File(trimmedUri);
    if (!sourceFile.exists) {
      throw new Error("Selected file could not be accessed.");
    }
    if (sourceFile.size === 0) {
      throw new Error("This file is empty.");
    }

    const id = await sourceFile.digest("SHA-256");
    if (!isValidBookId(id)) {
      throw new Error("Invalid content hash generated for file.");
    }

    acquireImport(id);
    try {
      return await withBookLock(id, async () => {
        stage = "Checking library";
        const booksDir = getBooksDir();
        booksDir.create({ idempotent: true, intermediates: true });

        const bookDir = new Directory(booksDir, id);
        if (bookDir.exists) {
          const existing = await readCommittedBook(bookDir, id);
          if (
            existing !== null &&
            existing.pages.length > 0 &&
            new File(existing.pages[0]!).exists
          ) {
            return existing;
          }
          deleteDirectoryBestEffort(bookDir);
        }

        const pagesDir = new Directory(bookDir, PAGES_DIR_NAME);
        pagesDir.create({ idempotent: true, intermediates: true });

        let committed = false;
        try {
          stage = "Extracting pages";
          const pages = await extractPages(trimmedUri, name, pagesDir.uri);
          if (!isStringArray(pages) || pages.length === 0) {
            throw new Error("This file has no readable pages.");
          }

          stage = "Saving to library";
          const book: Book = {
            id,
            title: titleFromFileName(name),
            coverUri: pages[0]!,
            page: 0,
            pageCount: pages.length,
            updatedAt: Date.now(),
            pages,
          };

          await writeCommittedBook(bookDir, book);
          committed = true;
          return book;
        } finally {
          if (!committed) {
            deleteDirectoryBestEffort(bookDir);
          }
        }
      });
    } finally {
      releaseImport(id);
    }
  } catch (err) {
    throw new Error(
      `${stage} \u2014 ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

/**
 * Opens the system document picker for one or more comics and imports them.
 * Returns the imported books, or an empty array if the picker was canceled.
 */
export async function pickBooks(): Promise<Book[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: "*/*",
    multiple: true,
    copyToCacheDirectory: true,
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return [];
  }

  const imported: Book[] = [];
  const failures: string[] = [];

  for (const asset of result.assets) {
    const fileName =
      asset.name?.trim() || fileNameFromUri(asset.uri) || "Untitled";
    try {
      const book = await importFile(asset.uri, fileName);
      imported.push(book);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(`${fileName} \u2014 ${message}`);
    } finally {
      cleanupPickedCacheFile(asset.uri);
    }
  }

  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }

  return imported;
}

/**
 * Persists updated reading position and reader settings for a stored book.
 */
export async function saveBook(book: Book): Promise<void> {
  if (!isValidBookId(book.id)) {
    throw new Error("Invalid book identifier.");
  }

  await withBookLock(book.id, async () => {
    const bookDir = new Directory(getBooksDir(), book.id);
    if (!bookDir.exists) {
      return;
    }

    const existing = await readCommittedBook(bookDir, book.id);
    if (existing === null) {
      return;
    }

    const pageCount =
      existing.pageCount > 0 ? existing.pageCount : existing.pages.length;
    const updated: Book = {
      ...existing,
      title: book.title.trim() || existing.title,
      page: clampPage(book.page, pageCount),
      updatedAt: Number.isFinite(book.updatedAt) ? book.updatedAt : Date.now(),
    };
    if (book.rtl !== undefined) {
      updated.rtl = book.rtl;
    }
    if (book.guided !== undefined) {
      updated.guided = book.guided;
    }

    await writeCommittedBook(bookDir, updated);
  });
}

/**
 * Removes a book and its extracted page files from durable storage.
 */
export async function removeBook(book: Book | string): Promise<void> {
  const id = typeof book === "string" ? book : book.id;
  if (!isValidBookId(id)) {
    return;
  }

  await withBookLock(id, async () => {
    deleteDirectoryBestEffort(new Directory(getBooksDir(), id));
  });
}

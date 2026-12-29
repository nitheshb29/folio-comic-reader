import { DEFAULT_READER_PREFERENCES, resolveBookPreferences } from "./helpers";
import type {
  Book,
  BookPreferences,
  BookPreferencesPatch,
  PreferencesStore,
  ReaderDefaultsPatch,
  ReaderPreferences,
  ResolvedBookPreferences,
  TextFileAdapter,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeBookPreferences(raw: unknown): BookPreferences | null {
  if (!isRecord(raw)) return null;
  const entry: BookPreferences = {
    updatedAt:
      typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : 0,
  };
  if (typeof raw.rtl === "boolean") {
    entry.rtl = raw.rtl;
  }
  if (typeof raw.guided === "boolean") {
    entry.guided = raw.guided;
  }
  if (entry.rtl === undefined && entry.guided === undefined) {
    return null;
  }
  return entry;
}

/**
 * Validates and normalizes persisted reader preferences JSON, falling back to safe defaults.
 */
export function sanitizeReaderPreferences(raw: unknown): ReaderPreferences {
  if (!isRecord(raw)) {
    return clonePreferences(DEFAULT_READER_PREFERENCES);
  }
  const books: Record<string, BookPreferences> = {};
  if (isRecord(raw.books)) {
    for (const [bookId, value] of Object.entries(raw.books)) {
      if (!bookId) continue;
      const sanitized = sanitizeBookPreferences(value);
      if (sanitized !== null) {
        books[bookId] = sanitized;
      }
    }
  }
  return {
    version: 1,
    defaultRtl:
      typeof raw.defaultRtl === "boolean"
        ? raw.defaultRtl
        : DEFAULT_READER_PREFERENCES.defaultRtl,
    defaultGuided:
      typeof raw.defaultGuided === "boolean"
        ? raw.defaultGuided
        : DEFAULT_READER_PREFERENCES.defaultGuided,
    books,
  };
}

export function clonePreferences(
  preferences: ReaderPreferences,
): ReaderPreferences {
  const books: Record<string, BookPreferences> = {};
  for (const [bookId, entry] of Object.entries(preferences.books)) {
    books[bookId] = { ...entry };
  }
  return {
    version: 1,
    defaultRtl: preferences.defaultRtl,
    defaultGuided: preferences.defaultGuided,
    books,
  };
}

/**
 * Pure helper to merge a per-book preference patch into a `ReaderPreferences` snapshot.
 */
export function withBookPreferences(
  preferences: ReaderPreferences,
  bookId: string,
  patch: BookPreferencesPatch,
  now: () => number = Date.now,
): ReaderPreferences {
  const next = clonePreferences(preferences);
  const existing = next.books[bookId] ?? { updatedAt: 0 };
  const merged: BookPreferences = {
    ...existing,
    updatedAt: now(),
  };
  if (patch.rtl !== undefined) {
    merged.rtl = patch.rtl;
  }
  if (patch.guided !== undefined) {
    merged.guided = patch.guided;
  }
  if (merged.rtl === undefined && merged.guided === undefined) {
    delete next.books[bookId];
  } else {
    next.books[bookId] = merged;
  }
  return next;
}

/**
 * Pure helper to toggle `rtl` on a `Book` and update `updatedAt`.
 */
export function toggleBookRtl(
  book: Book,
  preferences?: ReaderPreferences,
  now: () => number = Date.now,
): Book {
  const current = resolveBookPreferences(book, preferences);
  return {
    ...book,
    rtl: !current.rtl,
    updatedAt: now(),
  };
}

/**
 * Pure helper to toggle `guided` on a `Book` and update `updatedAt`.
 */
export function toggleBookGuided(
  book: Book,
  preferences?: ReaderPreferences,
  now: () => number = Date.now,
): Book {
  const current = resolveBookPreferences(book, preferences);
  return {
    ...book,
    guided: !current.guided,
    updatedAt: now(),
  };
}

/**
 * Creates a preferences store backed by a `TextFileAdapter` (e.g. `expo-file-system` or memory).
 * Serializes reads and writes so rapid preference toggles never race.
 */
export function createPreferencesStore(
  adapter: TextFileAdapter,
): PreferencesStore {
  let cache: ReaderPreferences | null = null;
  let queue: Promise<void> = Promise.resolve();

  const runSerialized = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const ensureLoaded = async (): Promise<ReaderPreferences> => {
    if (cache !== null) {
      return cache;
    }
    const text = await adapter.readText();
    if (text === null || text.trim() === "") {
      cache = clonePreferences(DEFAULT_READER_PREFERENCES);
      return cache;
    }
    try {
      cache = sanitizeReaderPreferences(JSON.parse(text));
    } catch {
      cache = clonePreferences(DEFAULT_READER_PREFERENCES);
    }
    return cache;
  };

  const persist = async (next: ReaderPreferences): Promise<void> => {
    const sanitized = sanitizeReaderPreferences(next);
    await adapter.writeText(JSON.stringify(sanitized, null, 2));
    cache = sanitized;
  };

  return {
    async load(): Promise<ReaderPreferences> {
      return runSerialized(async () => clonePreferences(await ensureLoaded()));
    },

    async save(preferences: ReaderPreferences): Promise<void> {
      return runSerialized(async () => {
        await persist(preferences);
      });
    },

    async getDefaults(): Promise<{
      defaultRtl: boolean;
      defaultGuided: boolean;
    }> {
      return runSerialized(async () => {
        const prefs = await ensureLoaded();
        return {
          defaultRtl: prefs.defaultRtl,
          defaultGuided: prefs.defaultGuided,
        };
      });
    },

    async setDefaults(patch: ReaderDefaultsPatch): Promise<ReaderPreferences> {
      return runSerialized(async () => {
        const current = await ensureLoaded();
        const next: ReaderPreferences = {
          ...clonePreferences(current),
          defaultRtl:
            patch.defaultRtl !== undefined
              ? patch.defaultRtl
              : current.defaultRtl,
          defaultGuided:
            patch.defaultGuided !== undefined
              ? patch.defaultGuided
              : current.defaultGuided,
        };
        await persist(next);
        return clonePreferences(next);
      });
    },

    async getBookPreferences(
      bookId: string,
    ): Promise<BookPreferences | undefined> {
      return runSerialized(async () => {
        const prefs = await ensureLoaded();
        const entry = prefs.books[bookId];
        return entry ? { ...entry } : undefined;
      });
    },

    async setBookPreferences(
      bookId: string,
      patch: BookPreferencesPatch,
      now: () => number = Date.now,
    ): Promise<BookPreferences> {
      return runSerialized(async () => {
        const current = await ensureLoaded();
        const next = withBookPreferences(current, bookId, patch, now);
        await persist(next);
        const saved = next.books[bookId];
        return saved ? { ...saved } : { updatedAt: now() };
      });
    },

    async resolveForBook(
      book: Pick<Book, "id" | "rtl" | "guided">,
    ): Promise<ResolvedBookPreferences> {
      return runSerialized(async () => {
        const prefs = await ensureLoaded();
        return resolveBookPreferences(book, prefs);
      });
    },

    async removeBookPreferences(bookId: string): Promise<void> {
      return runSerialized(async () => {
        const current = await ensureLoaded();
        if (!(bookId in current.books)) return;
        const next = clonePreferences(current);
        delete next.books[bookId];
        await persist(next);
      });
    },

    async clear(): Promise<void> {
      return runSerialized(async () => {
        if (adapter.delete) {
          await adapter.delete();
        } else {
          await adapter.writeText(
            JSON.stringify(DEFAULT_READER_PREFERENCES, null, 2),
          );
        }
        cache = clonePreferences(DEFAULT_READER_PREFERENCES);
      });
    },
  };
}

/**
 * Creates an in-memory `PreferencesStore` for unit tests and ephemeral contexts.
 */
export function createMemoryPreferencesStore(
  initial?: Partial<ReaderPreferences>,
): PreferencesStore {
  let content: string | null = initial
    ? JSON.stringify(sanitizeReaderPreferences(initial))
    : null;
  return createPreferencesStore({
    async readText() {
      return content;
    },
    async writeText(next) {
      content = next;
    },
    async delete() {
      content = null;
    },
  });
}

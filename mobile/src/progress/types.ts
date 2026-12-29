import type { Book } from "../types";

export type { Book };

export type ReadingDirection = "ltr" | "rtl";
export type ReaderMode = "full-page" | "guided";
export type TurnDelta = -1 | 1;

export interface BookPreferences {
  rtl?: boolean;
  guided?: boolean;
  updatedAt: number;
}

export interface ReaderPreferences {
  version: 1;
  defaultRtl: boolean;
  defaultGuided: boolean;
  books: Record<string, BookPreferences>;
}

export interface ResolvedBookPreferences {
  rtl: boolean;
  guided: boolean;
}

export type BookPreferencesPatch = {
  rtl?: boolean;
  guided?: boolean;
};

export type ReaderDefaultsPatch = {
  defaultRtl?: boolean;
  defaultGuided?: boolean;
};

export type TurnTarget =
  | { kind: "panel"; page: number; panelIndex: number }
  | { kind: "page"; page: number; fromEnd: boolean }
  | { kind: "none" };

export interface TurnState {
  page: number;
  pageCount: number;
  panelIndex?: number;
  panelCount?: number;
  guided?: boolean;
}

export interface ProgressSummary {
  /** Clamped zero-based page index. */
  page: number;
  /** One-based page number for display (0 when pageCount <= 0). */
  displayPage: number;
  pageCount: number;
  /** Reading completion ratio in [0, 1]. */
  ratio: number;
  /** Rounded percentage in [0, 100]. */
  percent: number;
  isComplete: boolean;
}

export interface ProgressBaseline {
  rev: number;
  /** Zero-based page index at `rev`. */
  page: number;
}

export interface RemotePageRecord {
  rev: number;
  value: string;
}

export type ProgressSyncStatus =
  | ""
  | "Progress pending"
  | "Progress pending · Return to library to reconcile"
  | "Progress synced"
  | "Progress pending · Will retry automatically";

export type ProgressConflictResolution = "local" | "remote" | "defer";

export interface ProgressConflict {
  book: Book;
  /** Zero-based page on this device. */
  localPage: number;
  /** Zero-based page on the remote device. */
  remotePage: number;
  /** One-based page on this device. */
  localDisplayPage: number;
  /** One-based page on the remote device. */
  remoteDisplayPage: number;
  /** Desktop-compatible confirmation prompt text. */
  message: string;
}

export type ProgressMergeDecision =
  | {
      action: "noop";
      finalPage: number;
      finalRev: number;
      nextBaseline: ProgressBaseline;
    }
  | {
      action: "push-local";
      finalPage: number;
      expectedRemoteRev: number;
    }
  | {
      action: "take-remote";
      finalPage: number;
      finalRev: number;
      nextBaseline: ProgressBaseline;
    }
  | {
      action: "defer";
    }
  | {
      action: "conflict";
      localPage: number;
      remotePage: number;
      remoteRev: number;
      message: string;
    };

/**
 * Storage worker boundary: owns reading/writing Book entities.
 */
export interface ProgressBookStorage {
  listBooks(): Promise<Book[]>;
  saveBook(book: Book): Promise<void>;
}

/**
 * Sync worker boundary: owns pairing state and encrypted mailbox network calls.
 */
export interface ProgressSyncTransport {
  getPairSecret(): string | undefined;
  readRemotePage(secret: string, bookId: string): Promise<RemotePageRecord>;
  writeRemotePage(
    secret: string,
    bookId: string,
    pageValue: string,
    expectedRev: number,
  ): Promise<RemotePageRecord>;
  digestSecret?(secret: string): Promise<string>;
  isOnline?(): boolean;
}

export interface TextFileAdapter {
  readText(): Promise<string | null>;
  writeText(content: string): Promise<void>;
  delete?(): Promise<void>;
}

export interface ProgressBaselineStore {
  get(key: string): Promise<ProgressBaseline | null>;
  set(key: string, baseline: ProgressBaseline): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface PreferencesStore {
  load(): Promise<ReaderPreferences>;
  save(preferences: ReaderPreferences): Promise<void>;
  getDefaults(): Promise<{ defaultRtl: boolean; defaultGuided: boolean }>;
  setDefaults(patch: ReaderDefaultsPatch): Promise<ReaderPreferences>;
  getBookPreferences(bookId: string): Promise<BookPreferences | undefined>;
  setBookPreferences(
    bookId: string,
    patch: BookPreferencesPatch,
    now?: () => number,
  ): Promise<BookPreferences>;
  resolveForBook(
    book: Pick<Book, "id" | "rtl" | "guided">,
  ): Promise<ResolvedBookPreferences>;
  removeBookPreferences(bookId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface ProgressSyncResult {
  status: ProgressSyncStatus;
  changed: boolean;
  pending: boolean;
  aborted: boolean;
  syncedBooks: number;
  deferredBookIds: string[];
}

export interface ProgressSyncControllerOptions {
  storage: ProgressBookStorage;
  transport: ProgressSyncTransport;
  baselines: ProgressBaselineStore;
  /** Returns the currently open reader book, if any (blocks conflict prompts for that book). */
  getCurrentBook?: () => Book | undefined;
  /** Returns true when a modal/dialog is open and conflict prompts should be deferred. */
  isDialogOpen?: () => boolean;
  /** Returns true when the app is backgrounded/hidden. */
  isBackground?: () => boolean;
  /** Called when remote progress updates one or more local books. */
  onBooksChanged?: () => Promise<void> | void;
  /** Called when sync status changes. */
  onStatusChange?: (status: ProgressSyncStatus) => void;
  /** Called when saving local progress fails. */
  onError?: (error: unknown) => void;
  /** Prompts the user to resolve a true two-way progress conflict. Defaults to `"defer"`. */
  resolveConflict?: (
    conflict: ProgressConflict,
  ) => Promise<ProgressConflictResolution> | ProgressConflictResolution;
  debounceMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
}

export interface ProgressSyncController {
  getStatus(): ProgressSyncStatus;
  isSyncing(): boolean;
  subscribe(listener: (status: ProgressSyncStatus) => void): () => void;
  schedule(): void;
  syncPages(): Promise<ProgressSyncResult | null>;
  saveBookProgress(book: Book, page?: number): Promise<void>;
  flushSaves(): Promise<void>;
  startPolling(): void;
  stopPolling(): void;
  dispose(): void;
}

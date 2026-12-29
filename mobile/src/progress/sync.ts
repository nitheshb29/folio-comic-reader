import { sha256Hex } from "./baselines";
import {
  PROGRESS_STATUS_MESSAGES,
  PROGRESS_SYNC_DEBOUNCE_MS,
  PROGRESS_SYNC_INTERVAL_MS,
  clampPage,
  updateBookProgress,
} from "./helpers";
import type {
  Book,
  ProgressBaseline,
  ProgressBaselineStore,
  ProgressBookStorage,
  ProgressConflict,
  ProgressConflictResolution,
  ProgressMergeDecision,
  ProgressSyncController,
  ProgressSyncControllerOptions,
  ProgressSyncResult,
  ProgressSyncStatus,
  ProgressSyncTransport,
  RemotePageRecord,
} from "./types";

const DEFAULT_BASELINE: ProgressBaseline = { rev: 0, page: 0 };

/**
 * Computes the baseline storage key matching desktop `src/progress.ts`:
 * `"folio-position-" + digest(secret).slice(0, 20) + bookId`.
 */
export function computeBaselineKey(
  secretDigestHex: string,
  bookId: string,
): string {
  return `folio-position-${secretDigestHex.slice(0, 20)}${bookId}`;
}

/**
 * Parses and validates the remote zero-based page index against `pageCount`.
 * Mirrors desktop `progress.ts` lines 59–61.
 */
export function parseRemotePage(
  remote: RemotePageRecord,
  pageCount: number,
): number {
  if (remote.rev !== 0 && remote.value.trim() === "") {
    throw new Error("Invalid remote progress payload.");
  }
  const page = remote.rev ? Number(remote.value) : 0;
  if (!Number.isInteger(page) || page < 0 || page >= pageCount) {
    throw new Error("Remote page out of bounds.");
  }
  return page;
}

/**
 * Formats the conflict prompt message matching desktop `src/progress.ts` lines 78–83.
 */
export function formatProgressConflictMessage(
  book: Pick<Book, "title" | "page">,
  remotePage: number,
): string {
  return (
    `${book.title} — Reading progress differs. ` +
    `OK keeps this device’s page ${book.page + 1}. ` +
    `Cancel uses the other device’s page ${remotePage + 1}.`
  );
}

/**
 * Pure three-way reconciliation preserving desktop `src/progress.ts` merge semantics.
 *
 * - Equal pages -> `"noop"` (update baseline to `{ page, rev: remote.rev }`)
 * - Remote rev === baseline.rev -> `"push-local"` (local device wins, push `book.page` to remote)
 * - Remote rev !== baseline.rev:
 *   - `isBlocked` (book currently open / dialog open / app hidden) -> `"defer"` (mark pending, skip)
 *   - `!localChanged` (`baseline.page === book.page`) -> `"take-remote"` (remote device wins automatically)
 *   - `localChanged` -> `"conflict"` (caller prompts user to pick `"local"`, `"remote"`, or `"defer"`)
 */
export function reconcileBookProgress(params: {
  book: Book;
  baseline: ProgressBaseline;
  remote: RemotePageRecord;
  isBlocked: boolean;
}): ProgressMergeDecision {
  const { book, baseline, remote, isBlocked } = params;
  const remotePage = parseRemotePage(remote, book.pageCount);
  const localPage = clampPage(book.page, book.pageCount);

  if (remotePage === localPage) {
    return {
      action: "noop",
      finalPage: localPage,
      finalRev: remote.rev,
      nextBaseline: { page: localPage, rev: remote.rev },
    };
  }

  const localChanged = baseline.page !== localPage;
  if (remote.rev !== baseline.rev) {
    if (isBlocked) {
      return { action: "defer" };
    }
    if (!localChanged) {
      return {
        action: "take-remote",
        finalPage: remotePage,
        finalRev: remote.rev,
        nextBaseline: { page: remotePage, rev: remote.rev },
      };
    }
    return {
      action: "conflict",
      localPage,
      remotePage,
      remoteRev: remote.rev,
      message: formatProgressConflictMessage(
        { title: book.title, page: localPage },
        remotePage,
      ),
    };
  }

  return {
    action: "push-local",
    finalPage: localPage,
    expectedRemoteRev: remote.rev,
  };
}

/**
 * Resolves a `"conflict"` decision using the user's choice (`"local" | "remote" | "defer"`).
 */
export function applyConflictResolution(params: {
  localPage: number;
  remotePage: number;
  remoteRev: number;
  resolution: ProgressConflictResolution;
}): Exclude<ProgressMergeDecision, { action: "conflict" | "noop" }> {
  const { localPage, remotePage, remoteRev, resolution } = params;
  if (resolution === "defer") {
    return { action: "defer" };
  }
  if (resolution === "remote") {
    return {
      action: "take-remote",
      finalPage: remotePage,
      finalRev: remoteRev,
      nextBaseline: { page: remotePage, rev: remoteRev },
    };
  }
  return {
    action: "push-local",
    finalPage: localPage,
    expectedRemoteRev: remoteRev,
  };
}

export interface SyncPagesOnceOptions {
  storage: ProgressBookStorage;
  transport: ProgressSyncTransport;
  baselines: ProgressBaselineStore;
  getCurrentBook?: () => Book | undefined;
  isDialogOpen?: () => boolean;
  isBackground?: () => boolean;
  resolveConflict?: (
    conflict: ProgressConflict,
  ) => Promise<ProgressConflictResolution> | ProgressConflictResolution;
  onStatusChange?: (status: ProgressSyncStatus) => void;
  now?: () => number;
}

/**
 * Executes a single sync pass across all books in `storage`, preserving desktop
 * `syncPages()` semantics from `src/progress.ts`.
 */
export async function syncPagesOnce(
  options: SyncPagesOnceOptions,
): Promise<ProgressSyncResult> {
  const {
    storage,
    transport,
    baselines,
    getCurrentBook,
    isDialogOpen,
    isBackground,
    resolveConflict,
    onStatusChange,
    now = Date.now,
  } = options;

  const secret = transport.getPairSecret();
  if (!secret) {
    const status = PROGRESS_STATUS_MESSAGES.IDLE;
    onStatusChange?.(status);
    return {
      status,
      changed: false,
      pending: false,
      aborted: false,
      syncedBooks: 0,
      deferredBookIds: [],
    };
  }

  let changed = false;
  let pending = false;
  let syncedBooks = 0;
  const deferredBookIds: string[] = [];

  try {
    if (transport.isOnline && !transport.isOnline()) {
      throw new Error("Offline");
    }

    const secretDigest = transport.digestSecret
      ? await transport.digestSecret(secret)
      : await sha256Hex(secret);

    const books = await storage.listBooks();
    for (const book of books) {
      if (transport.getPairSecret() !== secret) {
        return {
          status: PROGRESS_STATUS_MESSAGES.IDLE,
          changed,
          pending,
          aborted: true,
          syncedBooks,
          deferredBookIds,
        };
      }

      const key = computeBaselineKey(secretDigest, book.id);
      const baseline = (await baselines.get(key)) ?? DEFAULT_BASELINE;
      const remote = await transport.readRemotePage(secret, book.id);

      if (transport.getPairSecret() !== secret) {
        return {
          status: PROGRESS_STATUS_MESSAGES.IDLE,
          changed,
          pending,
          aborted: true,
          syncedBooks,
          deferredBookIds,
        };
      }

      const isBlocked = Boolean(
        getCurrentBook?.()?.id === book.id ||
          isDialogOpen?.() ||
          isBackground?.(),
      );

      let decision = reconcileBookProgress({
        book,
        baseline,
        remote,
        isBlocked,
      });

      if (decision.action === "conflict") {
        const resolution: ProgressConflictResolution = resolveConflict
          ? await resolveConflict({
              book,
              localPage: decision.localPage,
              remotePage: decision.remotePage,
              localDisplayPage: decision.localPage + 1,
              remoteDisplayPage: decision.remotePage + 1,
              message: decision.message,
            })
          : "defer";

        decision = applyConflictResolution({
          localPage: decision.localPage,
          remotePage: decision.remotePage,
          remoteRev: decision.remoteRev,
          resolution,
        });
      }

      if (decision.action === "defer") {
        pending = true;
        deferredBookIds.push(book.id);
        continue;
      }

      if (decision.action === "take-remote") {
        await storage.saveBook(
          updateBookProgress(book, decision.finalPage, now),
        );
        changed = true;
        await baselines.set(key, decision.nextBaseline);
        syncedBooks++;
        continue;
      }

      if (decision.action === "push-local") {
        const written = await transport.writeRemotePage(
          secret,
          book.id,
          String(decision.finalPage),
          decision.expectedRemoteRev,
        );
        await baselines.set(key, {
          page: decision.finalPage,
          rev: written.rev,
        });
        syncedBooks++;
        continue;
      }

      await baselines.set(key, decision.nextBaseline);
      syncedBooks++;
    }

    const status = pending
      ? PROGRESS_STATUS_MESSAGES.RECONCILE
      : PROGRESS_STATUS_MESSAGES.SYNCED;
    onStatusChange?.(status);
    return {
      status,
      changed,
      pending,
      aborted: false,
      syncedBooks,
      deferredBookIds,
    };
  } catch {
    const status = PROGRESS_STATUS_MESSAGES.RETRY;
    onStatusChange?.(status);
    return {
      status,
      changed,
      pending: true,
      aborted: false,
      syncedBooks,
      deferredBookIds,
    };
  }
}

/**
 * Stateful progress & sync coordinator porting `initProgress`, `schedule`,
 * `syncPages`, and serialized `save()` from desktop `progress.ts` and `main.ts`.
 */
export function createProgressSyncController(
  options: ProgressSyncControllerOptions,
): ProgressSyncController {
  const {
    storage,
    transport,
    baselines,
    getCurrentBook,
    isDialogOpen,
    isBackground,
    onBooksChanged,
    onStatusChange,
    onError,
    resolveConflict,
    debounceMs = PROGRESS_SYNC_DEBOUNCE_MS,
    pollIntervalMs = PROGRESS_SYNC_INTERVAL_MS,
    now = Date.now,
  } = options;

  let status: ProgressSyncStatus = PROGRESS_STATUS_MESSAGES.IDLE;
  let syncing = false;
  let again = false;
  let disposed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let saveQueue: Promise<void> = Promise.resolve();
  const listeners = new Set<(next: ProgressSyncStatus) => void>();

  const setStatus = (next: ProgressSyncStatus): void => {
    status = next;
    onStatusChange?.(next);
    for (const listener of listeners) {
      listener(next);
    }
  };

  const clearDebounce = (): void => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  };

  const schedule = (): void => {
    if (disposed) return;
    clearDebounce();
    if (transport.getPairSecret()) {
      setStatus(PROGRESS_STATUS_MESSAGES.PENDING);
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        void syncPages();
      }, debounceMs);
    }
  };

  const syncPages = async (): Promise<ProgressSyncResult | null> => {
    if (disposed) return null;
    const secret = transport.getPairSecret();
    if (!secret) {
      setStatus(PROGRESS_STATUS_MESSAGES.IDLE);
      return null;
    }
    if (syncing) {
      again = true;
      return null;
    }

    syncing = true;
    let result: ProgressSyncResult | null = null;
    try {
      result = await syncPagesOnce({
        storage,
        transport,
        baselines,
        getCurrentBook,
        isDialogOpen,
        isBackground,
        resolveConflict,
        onStatusChange: (next) => {
          if (!disposed) setStatus(next);
        },
        now,
      });
      return result;
    } finally {
      syncing = false;
      if (result?.changed) {
        await onBooksChanged?.();
      }
      if (again && !disposed) {
        again = false;
        schedule();
      }
    }
  };

  const saveBookProgress = (book: Book, page?: number): Promise<void> => {
    const snapshot = updateBookProgress(
      book,
      page !== undefined ? page : book.page,
      now,
    );
    const next = saveQueue
      .then(() => storage.saveBook(snapshot))
      .then(
        () => {
          schedule();
        },
        (err: unknown) => {
          onError?.(err);
        },
      );
    saveQueue = next;
    return next;
  };

  const flushSaves = (): Promise<void> => saveQueue;

  const startPolling = (): void => {
    if (disposed || pollTimer !== undefined) return;
    pollTimer = setInterval(() => {
      if (!isBackground?.()) {
        void syncPages();
      }
    }, pollIntervalMs);
  };

  const stopPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const dispose = (): void => {
    disposed = true;
    again = false;
    clearDebounce();
    stopPolling();
    listeners.clear();
  };

  return {
    getStatus: () => status,
    isSyncing: () => syncing,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    schedule,
    syncPages,
    saveBookProgress,
    flushSaves,
    startPolling,
    stopPolling,
    dispose,
  };
}

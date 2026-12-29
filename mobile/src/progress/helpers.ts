import type {
  Book,
  ProgressSummary,
  ReaderMode,
  ReaderPreferences,
  ReadingDirection,
  ResolvedBookPreferences,
  TurnDelta,
  TurnState,
  TurnTarget,
} from "./types";

export const PROGRESS_SYNC_DEBOUNCE_MS = 900;
export const PROGRESS_SYNC_INTERVAL_MS = 45_000;

export const PROGRESS_STATUS_MESSAGES = {
  IDLE: "",
  PENDING: "Progress pending",
  RECONCILE: "Progress pending · Return to library to reconcile",
  SYNCED: "Progress synced",
  RETRY: "Progress pending · Will retry automatically",
} as const;

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  version: 1,
  defaultRtl: false,
  defaultGuided: false,
  books: {},
};

/**
 * Clamps a zero-based page index into `[0, max(0, trunc(pageCount) - 1)]`.
 * Matches desktop `clampIndex` in `src/storage.ts`.
 */
export function clampPage(page: number, pageCount: number): number {
  const safeCount = Number.isFinite(pageCount) ? Math.trunc(pageCount) : 0;
  const max = Math.max(0, safeCount - 1);
  if (!Number.isFinite(page)) return 0;
  return Math.max(0, Math.min(Math.trunc(page), max));
}

/**
 * Converts a zero-based page index to a one-based display page number.
 * Returns `0` when `pageCount <= 0`.
 */
export function toDisplayPage(page: number, pageCount: number): number {
  const safeCount = Number.isFinite(pageCount) ? Math.trunc(pageCount) : 0;
  if (safeCount <= 0) return 0;
  return clampPage(page, safeCount) + 1;
}

/**
 * Converts a one-based page number (e.g. from a page jump picker) into a clamped zero-based page.
 */
export function fromDisplayPage(displayPage: number, pageCount: number): number {
  if (!Number.isFinite(displayPage)) return 0;
  return clampPage(Math.trunc(displayPage) - 1, pageCount);
}

/**
 * Computes normalized progress summary for a book or reader position.
 */
export function getProgressSummary(
  page: number,
  pageCount: number,
): ProgressSummary {
  const safeCount = Number.isFinite(pageCount)
    ? Math.max(0, Math.trunc(pageCount))
    : 0;
  if (safeCount <= 0) {
    return {
      page: 0,
      displayPage: 0,
      pageCount: 0,
      ratio: 0,
      percent: 0,
      isComplete: false,
    };
  }
  const clamped = clampPage(page, safeCount);
  const displayPage = clamped + 1;
  const ratio = displayPage / safeCount;
  return {
    page: clamped,
    displayPage,
    pageCount: safeCount,
    ratio,
    percent: Math.round(ratio * 100),
    isComplete: clamped >= safeCount - 1,
  };
}

/**
 * Formats reader page indicator (`"Page 3 / 24"`).
 */
export function formatPageLabel(page: number, pageCount: number): string {
  const safeCount = Number.isFinite(pageCount)
    ? Math.max(0, Math.trunc(pageCount))
    : 0;
  return `Page ${toDisplayPage(page, safeCount)} / ${safeCount}`;
}

/**
 * Formats reader page picker accessibility label (`"Page 3 / 24. Go to page"`).
 */
export function formatPagePickerAccessibilityLabel(
  page: number,
  pageCount: number,
): string {
  return `${formatPageLabel(page, pageCount)}. Go to page`;
}

/**
 * Formats library card subtitle (`"3 / 24"` or `"CBZ · 3 / 24"` when prefix is provided).
 */
export function formatBookProgressSubtitle(
  page: number,
  pageCount: number,
  prefix?: string,
): string {
  const safeCount = Number.isFinite(pageCount)
    ? Math.max(0, Math.trunc(pageCount))
    : 0;
  const counts = `${toDisplayPage(page, safeCount)} / ${safeCount}`;
  return prefix ? `${prefix} · ${counts}` : counts;
}

/**
 * Returns books sorted by most recently updated first (`updatedAt` descending).
 */
export function sortBooksByRecent(books: readonly Book[]): Book[] {
  return [...books].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Returns a new Book snapshot with clamped `page` and refreshed `updatedAt`.
 */
export function updateBookProgress(
  book: Book,
  page: number,
  now: () => number = Date.now,
): Book {
  return {
    ...book,
    page: clampPage(page, book.pageCount),
    updatedAt: now(),
  };
}

/**
 * Resolves effective `rtl` and `guided` settings for a book.
 * Precedence: explicit `book` property -> per-book stored preference -> global defaults -> `false`.
 */
export function resolveBookPreferences(
  book: Pick<Book, "id" | "rtl" | "guided">,
  preferences?: ReaderPreferences,
): ResolvedBookPreferences {
  const saved = preferences?.books[book.id];
  return {
    rtl: book.rtl ?? saved?.rtl ?? preferences?.defaultRtl ?? false,
    guided: book.guided ?? saved?.guided ?? preferences?.defaultGuided ?? false,
  };
}

/**
 * Returns a copy of `book` with `rtl` and `guided` populated from resolved preferences.
 */
export function applyPreferencesToBook(
  book: Book,
  preferences?: ReaderPreferences,
): Book {
  const resolved = resolveBookPreferences(book, preferences);
  return {
    ...book,
    rtl: resolved.rtl,
    guided: resolved.guided,
  };
}

export function getReadingDirection(rtl: boolean): ReadingDirection {
  return rtl ? "rtl" : "ltr";
}

export function getReaderMode(guided: boolean): ReaderMode {
  return guided ? "guided" : "full-page";
}

export function formatDirectionLabel(rtl: boolean): string {
  return rtl ? "Right to left" : "Left to right";
}

export function formatDirectionHint(rtl: boolean): string {
  return rtl
    ? "Right to left. Change to left to right"
    : "Left to right. Change to right to left";
}

export function formatGuidedModeLabel(guided: boolean): string {
  return guided ? "Full page" : "Guided";
}

export function formatPanelLabel(
  panelIndex: number,
  panelCount: number,
  scanning = false,
): string {
  if (scanning) return "Finding panels…";
  if (panelCount > 0) {
    return `Panel ${clampPage(panelIndex, panelCount) + 1} / ${panelCount}`;
  }
  return "No clear panels";
}

/**
 * Computes turn direction (`+1` next, `-1` previous) from horizontal swipe delta `dx`.
 * Matches desktop `turn(dx < 0 !== active.rtl ? 1 : -1)`.
 */
export function getTurnDeltaFromSwipe(dx: number, rtl: boolean): TurnDelta {
  return dx < 0 !== rtl ? 1 : -1;
}

/**
 * Computes turn direction (`+1` next, `-1` previous) from horizontal arrow/button direction.
 * Matches desktop `turn((e.key === "ArrowRight") !== active.rtl ? 1 : -1)`.
 */
export function getTurnDeltaFromHorizontalKey(
  direction: "left" | "right",
  rtl: boolean,
): TurnDelta {
  return (direction === "right") !== rtl ? 1 : -1;
}

/**
 * Resolves the next panel or page target for a turn gesture/action.
 * Preserves desktop `turn()` behavior: advances through panels before turning the page,
 * and sets `fromEnd: true` when stepping backward onto the previous page.
 */
export function stepTurn(state: TurnState, delta: TurnDelta): TurnTarget {
  const safeCount = Number.isFinite(state.pageCount)
    ? Math.max(0, Math.trunc(state.pageCount))
    : 0;
  if (safeCount <= 0) return { kind: "none" };

  const currentPage = clampPage(state.page, safeCount);
  const panelCount = state.guided ? Math.max(0, Math.trunc(state.panelCount ?? 0)) : 0;
  const panelIndex = state.panelIndex ?? 0;

  if (panelCount > 0) {
    const step = panelIndex + delta;
    if (step >= 0 && step < panelCount) {
      return {
        kind: "panel",
        page: currentPage,
        panelIndex: step,
      };
    }
  }

  const nextPage = currentPage + delta;
  if (nextPage < 0 || nextPage >= safeCount) {
    return { kind: "none" };
  }

  return {
    kind: "page",
    page: nextPage,
    fromEnd: delta < 0,
  };
}

/**
 * Returns whether stepping by `delta` can move to another panel or page.
 */
export function canTurn(state: TurnState, delta: TurnDelta): boolean {
  return stepTurn(state, delta).kind !== "none";
}

/**
 * Formats accessibility label for previous/next controls (`"Next panel"`, `"Previous page"`, etc.).
 */
export function formatTurnAccessibilityLabel(
  state: Pick<TurnState, "panelIndex" | "panelCount" | "guided">,
  delta: TurnDelta,
): string {
  const panelCount = state.guided ? Math.max(0, Math.trunc(state.panelCount ?? 0)) : 0;
  const step = (state.panelIndex ?? 0) + delta;
  const hasPanel = panelCount > 0 && step >= 0 && step < panelCount;
  return `${delta === 1 ? "Next" : "Previous"} ${hasPanel ? "panel" : "page"}`;
}

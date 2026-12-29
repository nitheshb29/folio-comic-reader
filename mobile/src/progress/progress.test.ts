/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  createBaselineStore,
  createMemoryBaselineStore,
  sanitizeBaselinesMap,
  sha256Hex,
} from "./baselines";
import {
  DEFAULT_READER_PREFERENCES,
  PROGRESS_STATUS_MESSAGES,
  applyPreferencesToBook,
  canTurn,
  clampPage,
  formatBookProgressSubtitle,
  formatDirectionHint,
  formatDirectionLabel,
  formatGuidedModeLabel,
  formatPageLabel,
  formatPagePickerAccessibilityLabel,
  formatPanelLabel,
  formatTurnAccessibilityLabel,
  fromDisplayPage,
  getProgressSummary,
  getTurnDeltaFromHorizontalKey,
  getTurnDeltaFromSwipe,
  resolveBookPreferences,
  sortBooksByRecent,
  stepTurn,
  toDisplayPage,
  updateBookProgress,
} from "./helpers";
import {
  createMemoryPreferencesStore,
  createPreferencesStore,
  sanitizeReaderPreferences,
  toggleBookGuided,
  toggleBookRtl,
} from "./preferences";
import {
  applyConflictResolution,
  computeBaselineKey,
  createProgressSyncController,
  formatProgressConflictMessage,
  parseRemotePage,
  reconcileBookProgress,
  syncPagesOnce,
} from "./sync";
import type {
  Book,
  ProgressConflict,
  ProgressSyncStatus,
  ProgressSyncTransport,
  RemotePageRecord,
} from "./types";

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    id: "book-1",
    title: "Issue #1",
    coverUri: "file:///covers/book-1.jpg",
    page: 0,
    pageCount: 10,
    updatedAt: 1000,
    pages: Array.from({ length: 10 }, (_, i) => `file:///pages/${i}.jpg`),
    ...overrides,
  };
}

test("page clamping and display conversion helpers", () => {
  assert.equal(clampPage(-3, 10), 0);
  assert.equal(clampPage(0, 10), 0);
  assert.equal(clampPage(4.9, 10), 4);
  assert.equal(clampPage(10, 10), 9);
  assert.equal(clampPage(Number.NaN, 10), 0);
  assert.equal(clampPage(5, 0), 0);

  assert.equal(toDisplayPage(0, 10), 1);
  assert.equal(toDisplayPage(9, 10), 10);
  assert.equal(toDisplayPage(0, 0), 0);

  assert.equal(fromDisplayPage(1, 10), 0);
  assert.equal(fromDisplayPage(10, 10), 9);
  assert.equal(fromDisplayPage(99, 10), 9);
  assert.equal(fromDisplayPage(0, 10), 0);
  assert.equal(fromDisplayPage(Number.NaN, 10), 0);
});

test("progress summary, labels, and book sorting", () => {
  assert.deepEqual(getProgressSummary(0, 10), {
    page: 0,
    displayPage: 1,
    pageCount: 10,
    ratio: 0.1,
    percent: 10,
    isComplete: false,
  });
  assert.deepEqual(getProgressSummary(9, 10), {
    page: 9,
    displayPage: 10,
    pageCount: 10,
    ratio: 1,
    percent: 100,
    isComplete: true,
  });
  assert.deepEqual(getProgressSummary(0, 0), {
    page: 0,
    displayPage: 0,
    pageCount: 0,
    ratio: 0,
    percent: 0,
    isComplete: false,
  });

  assert.equal(formatPageLabel(2, 10), "Page 3 / 10");
  assert.equal(
    formatPagePickerAccessibilityLabel(2, 10),
    "Page 3 / 10. Go to page",
  );
  assert.equal(formatBookProgressSubtitle(2, 10), "3 / 10");
  assert.equal(formatBookProgressSubtitle(2, 10, "CBZ"), "CBZ · 3 / 10");

  const sorted = sortBooksByRecent([
    makeBook({ id: "a", updatedAt: 100 }),
    makeBook({ id: "b", updatedAt: 300 }),
    makeBook({ id: "c", updatedAt: 200 }),
  ]);
  assert.deepEqual(
    sorted.map((b) => b.id),
    ["b", "c", "a"],
  );

  const updated = updateBookProgress(makeBook({ page: 0 }), 42, () => 9999);
  assert.equal(updated.page, 9);
  assert.equal(updated.updatedAt, 9999);
});

test("direction, guided mode, and turn helpers preserve desktop semantics", () => {
  assert.equal(formatDirectionLabel(false), "Left to right");
  assert.equal(formatDirectionLabel(true), "Right to left");
  assert.equal(
    formatDirectionHint(false),
    "Left to right. Change to right to left",
  );
  assert.equal(
    formatDirectionHint(true),
    "Right to left. Change to left to right",
  );
  assert.equal(formatGuidedModeLabel(false), "Guided");
  assert.equal(formatGuidedModeLabel(true), "Full page");
  assert.equal(formatPanelLabel(0, 0, true), "Finding panels…");
  assert.equal(formatPanelLabel(1, 4, false), "Panel 2 / 4");
  assert.equal(formatPanelLabel(0, 0, false), "No clear panels");

  // Swipe left (dx < 0) advances in LTR, goes back in RTL.
  assert.equal(getTurnDeltaFromSwipe(-80, false), 1);
  assert.equal(getTurnDeltaFromSwipe(80, false), -1);
  assert.equal(getTurnDeltaFromSwipe(-80, true), -1);
  assert.equal(getTurnDeltaFromSwipe(80, true), 1);

  // Horizontal keys match desktop `(key === "ArrowRight") !== rtl ? 1 : -1`.
  assert.equal(getTurnDeltaFromHorizontalKey("right", false), 1);
  assert.equal(getTurnDeltaFromHorizontalKey("left", false), -1);
  assert.equal(getTurnDeltaFromHorizontalKey("right", true), -1);
  assert.equal(getTurnDeltaFromHorizontalKey("left", true), 1);

  // Guided mode steps through panels first, then turns page with `fromEnd`.
  assert.deepEqual(
    stepTurn({ page: 2, pageCount: 5, guided: true, panelIndex: 0, panelCount: 3 }, 1),
    { kind: "panel", page: 2, panelIndex: 1 },
  );
  assert.deepEqual(
    stepTurn({ page: 2, pageCount: 5, guided: true, panelIndex: 2, panelCount: 3 }, 1),
    { kind: "page", page: 3, fromEnd: false },
  );
  assert.deepEqual(
    stepTurn({ page: 2, pageCount: 5, guided: true, panelIndex: 0, panelCount: 3 }, -1),
    { kind: "page", page: 1, fromEnd: true },
  );
  assert.deepEqual(
    stepTurn({ page: 0, pageCount: 5, guided: true, panelIndex: 0, panelCount: 3 }, -1),
    { kind: "none" },
  );
  assert.equal(
    canTurn({ page: 0, pageCount: 5, guided: true, panelIndex: 0, panelCount: 3 }, -1),
    false,
  );
  assert.equal(
    canTurn({ page: 0, pageCount: 5, guided: true, panelIndex: 1, panelCount: 3 }, -1),
    true,
  );
  assert.equal(
    formatTurnAccessibilityLabel({ guided: true, panelIndex: 1, panelCount: 3 }, 1),
    "Next panel",
  );
  assert.equal(
    formatTurnAccessibilityLabel({ guided: true, panelIndex: 2, panelCount: 3 }, 1),
    "Next page",
  );
});

test("preferences resolution, sanitization, and serialized file store", async () => {
  const sanitized = sanitizeReaderPreferences({
    defaultRtl: true,
    defaultGuided: "bad",
    books: {
      "": { rtl: true, updatedAt: 10 },
      b1: { rtl: false, guided: true, updatedAt: 42 },
      b2: { updatedAt: 10 },
    },
  });
  assert.deepEqual(sanitized, {
    version: 1,
    defaultRtl: true,
    defaultGuided: false,
    books: {
      b1: { rtl: false, guided: true, updatedAt: 42 },
    },
  });

  let storedText: string | null = "{not valid json";
  let writes = 0;
  const store = createPreferencesStore({
    async readText() {
      return storedText;
    },
    async writeText(content) {
      writes++;
      storedText = content;
    },
    async delete() {
      storedText = null;
    },
  });

  assert.deepEqual(await store.load(), DEFAULT_READER_PREFERENCES);

  await Promise.all([
    store.setDefaults({ defaultRtl: true }),
    store.setBookPreferences("b1", { guided: true }, () => 500),
    store.setBookPreferences("b2", { rtl: false }, () => 600),
  ]);
  assert.equal(writes, 3);

  const loaded = await store.load();
  assert.equal(loaded.defaultRtl, true);
  assert.equal(loaded.defaultGuided, false);
  assert.deepEqual(loaded.books.b1, { guided: true, updatedAt: 500 });
  assert.deepEqual(loaded.books.b2, { rtl: false, updatedAt: 600 });

  assert.deepEqual(await store.resolveForBook({ id: "b1" }), {
    rtl: true,
    guided: true,
  });
  assert.deepEqual(
    await store.resolveForBook({ id: "b1", rtl: false, guided: false }),
    { rtl: false, guided: false },
  );

  const book = makeBook({ id: "b1" });
  const applied = applyPreferencesToBook(book, loaded);
  assert.equal(applied.rtl, true);
  assert.equal(applied.guided, true);

  const toggledRtl = toggleBookRtl(applied, loaded, () => 700);
  assert.equal(toggledRtl.rtl, false);
  assert.equal(toggledRtl.updatedAt, 700);

  const toggledGuided = toggleBookGuided(applied, loaded, () => 800);
  assert.equal(toggledGuided.guided, false);
  assert.equal(toggledGuided.updatedAt, 800);

  await store.removeBookPreferences("b1");
  assert.equal(await store.getBookPreferences("b1"), undefined);

  await store.clear();
  assert.equal(storedText, null);
  assert.deepEqual(await store.load(), DEFAULT_READER_PREFERENCES);

  const mem = createMemoryPreferencesStore({ defaultGuided: true });
  assert.deepEqual(resolveBookPreferences({ id: "x" }, await mem.load()), {
    rtl: false,
    guided: true,
  });
});

test("baselines store and sha256Hex", async () => {
  const hash = await sha256Hex("abc");
  assert.equal(
    hash,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );

  assert.deepEqual(
    sanitizeBaselinesMap({
      ok: { rev: 2, page: 5 },
      negRev: { rev: -1, page: 0 },
      floatPage: { rev: 1, page: 1.5 },
    }),
    { ok: { rev: 2, page: 5 } },
  );

  const baselines = createMemoryBaselineStore();
  await baselines.set("k1", { rev: 3, page: 7 });
  assert.deepEqual(await baselines.get("k1"), { rev: 3, page: 7 });
  await baselines.delete?.("k1");
  assert.equal(await baselines.get("k1"), null);

  const fallbackStore = createBaselineStore({
    async readText() {
      return "bad";
    },
    async writeText() {},
  });
  assert.deepEqual(await fallbackStore.getAll(), {});
});

test("parseRemotePage and reconcileBookProgress preserve desktop merge semantics", () => {
  assert.equal(parseRemotePage({ rev: 0, value: "" }, 10), 0);
  assert.equal(parseRemotePage({ rev: 2, value: "4" }, 10), 4);
  assert.throws(() => parseRemotePage({ rev: 1, value: "" }, 10));
  assert.throws(() => parseRemotePage({ rev: 1, value: "-1" }, 10));
  assert.throws(() => parseRemotePage({ rev: 1, value: "10" }, 10));
  assert.throws(() => parseRemotePage({ rev: 1, value: "2.5" }, 10));
  assert.throws(() => parseRemotePage({ rev: 0, value: "" }, 0));

  const book = makeBook({ page: 3, pageCount: 10 });

  // 1. Equal local & remote -> noop, update baseline rev
  assert.deepEqual(
    reconcileBookProgress({
      book,
      baseline: { rev: 1, page: 1 },
      remote: { rev: 4, value: "3" },
      isBlocked: true,
    }),
    {
      action: "noop",
      finalPage: 3,
      finalRev: 4,
      nextBaseline: { page: 3, rev: 4 },
    },
  );

  // 2. Remote rev unchanged since baseline -> push local
  assert.deepEqual(
    reconcileBookProgress({
      book,
      baseline: { rev: 2, page: 1 },
      remote: { rev: 2, value: "1" },
      isBlocked: true,
    }),
    {
      action: "push-local",
      finalPage: 3,
      expectedRemoteRev: 2,
    },
  );

  // 3. Remote changed, local unchanged, not blocked -> take remote
  assert.deepEqual(
    reconcileBookProgress({
      book: makeBook({ page: 2 }),
      baseline: { rev: 1, page: 2 },
      remote: { rev: 3, value: "6" },
      isBlocked: false,
    }),
    {
      action: "take-remote",
      finalPage: 6,
      finalRev: 3,
      nextBaseline: { page: 6, rev: 3 },
    },
  );

  // 4. Remote changed while blocked -> defer (even if local unchanged, matching desktop!)
  assert.deepEqual(
    reconcileBookProgress({
      book: makeBook({ page: 2 }),
      baseline: { rev: 1, page: 2 },
      remote: { rev: 3, value: "6" },
      isBlocked: true,
    }),
    { action: "defer" },
  );

  // 5. Two-way divergence when unblocked -> conflict with exact desktop message
  const conflict = reconcileBookProgress({
    book: makeBook({ title: "Saga", page: 4 }),
    baseline: { rev: 1, page: 2 },
    remote: { rev: 3, value: "7" },
    isBlocked: false,
  });
  assert.deepEqual(conflict, {
    action: "conflict",
    localPage: 4,
    remotePage: 7,
    remoteRev: 3,
    message:
      "Saga — Reading progress differs. OK keeps this device’s page 5. Cancel uses the other device’s page 8.",
  });
  assert.equal(
    formatProgressConflictMessage({ title: "Saga", page: 4 }, 7),
    "Saga — Reading progress differs. OK keeps this device’s page 5. Cancel uses the other device’s page 8.",
  );

  assert.deepEqual(
    applyConflictResolution({
      localPage: 4,
      remotePage: 7,
      remoteRev: 3,
      resolution: "local",
    }),
    { action: "push-local", finalPage: 4, expectedRemoteRev: 3 },
  );
  assert.deepEqual(
    applyConflictResolution({
      localPage: 4,
      remotePage: 7,
      remoteRev: 3,
      resolution: "remote",
    }),
    {
      action: "take-remote",
      finalPage: 7,
      finalRev: 3,
      nextBaseline: { page: 7, rev: 3 },
    },
  );
  assert.deepEqual(
    applyConflictResolution({
      localPage: 4,
      remotePage: 7,
      remoteRev: 3,
      resolution: "defer",
    }),
    { action: "defer" },
  );
});

test("syncPagesOnce handles unpaired, offline, push, pull, conflict, and abort-on-unpair", async () => {
  let books: Book[] = [
    makeBook({ id: "b1", title: "Book 1", page: 4, rtl: true, guided: true }),
  ];
  const remoteMap = new Map<string, RemotePageRecord>([
    ["b1", { rev: 0, value: "" }],
  ]);
  let secret: string | undefined = undefined;
  let online = true;
  const savedBooks: Book[] = [];

  const storage = {
    async listBooks() {
      return books.map((b) => ({ ...b }));
    },
    async saveBook(book: Book) {
      savedBooks.push(book);
      books = books.map((b) => (b.id === book.id ? book : b));
    },
  };

  const transport: ProgressSyncTransport = {
    getPairSecret: () => secret,
    isOnline: () => online,
    async readRemotePage(_s, bookId) {
      return remoteMap.get(bookId) ?? { rev: 0, value: "" };
    },
    async writeRemotePage(_s, bookId, value, expectedRev) {
      const current = remoteMap.get(bookId) ?? { rev: 0, value: "" };
      if (current.rev !== expectedRev) {
        throw new Error("Changed on other device");
      }
      const next = { rev: current.rev + 1, value };
      remoteMap.set(bookId, next);
      return next;
    },
  };

  const baselines = createMemoryBaselineStore();

  // Unpaired
  const idleRes = await syncPagesOnce({ storage, transport, baselines });
  assert.equal(idleRes.status, PROGRESS_STATUS_MESSAGES.IDLE);

  // Offline
  secret = "pair-secret";
  online = false;
  const offlineRes = await syncPagesOnce({ storage, transport, baselines });
  assert.equal(offlineRes.status, PROGRESS_STATUS_MESSAGES.RETRY);

  // Online push local (page 4 -> remote rev 1)
  online = true;
  const pushRes = await syncPagesOnce({
    storage,
    transport,
    baselines,
    now: () => 2000,
  });
  assert.equal(pushRes.status, PROGRESS_STATUS_MESSAGES.SYNCED);
  assert.equal(pushRes.changed, false);
  assert.deepEqual(remoteMap.get("b1"), { rev: 1, value: "4" });

  const digest = await sha256Hex("pair-secret");
  const key = computeBaselineKey(digest, "b1");
  assert.deepEqual(await baselines.get(key), { rev: 1, page: 4 });

  // Remote advances to page 7 rev 2 while local is still 4 -> take remote & preserve rtl/guided
  remoteMap.set("b1", { rev: 2, value: "7" });
  const pullRes = await syncPagesOnce({
    storage,
    transport,
    baselines,
    now: () => 3000,
  });
  assert.equal(pullRes.status, PROGRESS_STATUS_MESSAGES.SYNCED);
  assert.equal(pullRes.changed, true);
  assert.equal(books[0].page, 7);
  assert.equal(books[0].rtl, true);
  assert.equal(books[0].guided, true);
  assert.equal(books[0].updatedAt, 3000);
  assert.deepEqual(await baselines.get(key), { rev: 2, page: 7 });

  // Two-way conflict while book is open -> deferred
  books[0] = { ...books[0], page: 8 };
  remoteMap.set("b1", { rev: 3, value: "2" });
  const capturedPrompts: ProgressConflict[] = [];
  const blockedRes = await syncPagesOnce({
    storage,
    transport,
    baselines,
    getCurrentBook: () => books[0],
    resolveConflict: (c) => {
      capturedPrompts.push(c);
      return "local";
    },
  });
  assert.equal(blockedRes.status, PROGRESS_STATUS_MESSAGES.RECONCILE);
  assert.equal(blockedRes.pending, true);
  assert.deepEqual(blockedRes.deferredBookIds, ["b1"]);
  assert.equal(capturedPrompts.length, 0);

  // Return to library -> conflict resolved keeping local
  const resolvedRes = await syncPagesOnce({
    storage,
    transport,
    baselines,
    resolveConflict: (c) => {
      capturedPrompts.push(c);
      return "local";
    },
  });
  assert.equal(resolvedRes.status, PROGRESS_STATUS_MESSAGES.SYNCED);
  assert.equal(capturedPrompts.length, 1);
  assert.equal(capturedPrompts[0].localDisplayPage, 9);
  assert.equal(capturedPrompts[0].remoteDisplayPage, 3);
  assert.deepEqual(remoteMap.get("b1"), { rev: 4, value: "8" });
  assert.deepEqual(await baselines.get(key), { rev: 4, page: 8 });

  // Unpaired mid-flight aborts cleanly
  const abortTransport: ProgressSyncTransport = {
    ...transport,
    async readRemotePage(s, bookId) {
      secret = undefined;
      return transport.readRemotePage(s, bookId);
    },
  };
  const abortedRes = await syncPagesOnce({
    storage,
    transport: abortTransport,
    baselines,
  });
  assert.equal(abortedRes.aborted, true);
  assert.equal(abortedRes.status, PROGRESS_STATUS_MESSAGES.IDLE);
});

test("createProgressSyncController serializes saves, debounces, and coalesces syncs", async () => {
  const order: string[] = [];
  let book = makeBook({ id: "b1", page: 0, pageCount: 10 });
  const remote: RemotePageRecord = { rev: 0, value: "" };
  const statuses: ProgressSyncStatus[] = [];

  let releaseFirstRead!: () => void;
  const firstReadGate = new Promise<void>((resolve) => {
    releaseFirstRead = resolve;
  });
  let readCount = 0;

  const controller = createProgressSyncController({
    debounceMs: 15,
    pollIntervalMs: 1000,
    now: () => 5555,
    storage: {
      async listBooks() {
        return [{ ...book }];
      },
      async saveBook(next) {
        order.push(`save:${next.page}`);
        await new Promise((r) => setTimeout(r, 5));
        book = next;
      },
    },
    transport: {
      getPairSecret: () => "secret-123",
      async readRemotePage() {
        readCount++;
        if (readCount === 1) {
          await firstReadGate;
        }
        return { ...remote };
      },
      async writeRemotePage(_s, _id, val, expectedRev) {
        remote.rev = expectedRev + 1;
        remote.value = val;
        return { ...remote };
      },
    },
    baselines: createMemoryBaselineStore(),
    onStatusChange: (s) => statuses.push(s),
  });

  // Serialized saves preserve order and schedule sync
  const s1 = controller.saveBookProgress(book, 1);
  const s2 = controller.saveBookProgress(book, 2);
  await controller.flushSaves();
  await Promise.all([s1, s2]);
  assert.deepEqual(order, ["save:1", "save:2"]);
  assert.equal(book.page, 2);
  assert.equal(book.updatedAt, 5555);
  assert.equal(controller.getStatus(), PROGRESS_STATUS_MESSAGES.PENDING);

  // Coalescing: calling syncPages while syncing sets `again` and schedules follow-up
  const firstSync = controller.syncPages();
  assert.equal(controller.isSyncing(), true);
  const secondSync = await controller.syncPages();
  assert.equal(secondSync, null);

  book = { ...book, page: 5 };
  releaseFirstRead();
  await firstSync;

  // Wait for debounced follow-up sync to flush page 5
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(remote.value, "5");
  assert.equal(controller.getStatus(), PROGRESS_STATUS_MESSAGES.SYNCED);
  assert.ok(statuses.includes(PROGRESS_STATUS_MESSAGES.PENDING));
  assert.ok(statuses.includes(PROGRESS_STATUS_MESSAGES.SYNCED));

  controller.dispose();
});

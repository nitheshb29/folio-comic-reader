import {
  DriveApi,
  driveBookId,
  driveEndpoint,
  driveSession,
  latestPosition,
  type DriveFile,
  type DrivePosition,
} from "./drive-api";
import {
  withBrowserLock,
  getFile,
  importBook,
  listBooks,
  saveBook,
  type Book,
} from "./storage";
import { createReceiveSink } from "./transfer";

const accountKey = "folio-drive-account";
const deviceKey = "folio-drive-device";
const pendingPrefix = "folio-drive-pending:";
let connection: { api: DriveApi; account: string; until: number } | undefined;
let checking: Promise<boolean> | undefined;
let syncTimer = 0;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function plural(count: number, word = "comic"): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

function createAbortError(message = "Request canceled."): DOMException {
  return new DOMException(message, "AbortError");
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function clearPendingForAccount(account: string): void {
  const prefix = pendingKey(account, "");
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
}

function positionKey() {
  let device = localStorage.getItem(deviceKey);
  if (!device) {
    device =
      crypto.randomUUID?.() ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    localStorage.setItem(deviceKey, device);
  }
  return `page_${device}`;
}

function pendingKey(account: string, id: string) {
  return `${pendingPrefix}${account}:${id}`;
}

async function connect() {
  if (connection && connection.until > Date.now()) return true;
  if (checking) return checking;
  checking = (async () => {
    connection = undefined;
    const { configured, token, expiresIn } = await driveSession();
    if (token && expiresIn) {
      const api = new DriveApi(token);
      const account = await api.account();
      localStorage.setItem(accountKey, account);
      connection = {
        api,
        account,
        until: Date.now() + expiresIn * 1000 - 60000,
      };
    }
    return configured;
  })();
  try {
    return await checking;
  } finally {
    checking = undefined;
  }
}

export function recordDrivePosition(book: Book) {
  const account = localStorage.getItem(accountKey);
  if (!account) return;
  const key = pendingKey(account, book.id);
  const position: DrivePosition = { index: book.index, updated: book.updated };
  localStorage.setItem(key, JSON.stringify(position));
  scheduleSync();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => void flushDrivePositions(), 700);
}

export async function flushDrivePositions() {
  if (!navigator.onLine || !localStorage.getItem(accountKey)) return;
  try {
    await withBrowserLock("folio-drive-progress", async () => {
      await connect();
      if (!connection) return;
      const { api, account } = connection;
      const prefix = pendingKey(account, "");
      const keys = Object.keys(localStorage).filter((key) =>
        key.startsWith(prefix),
      );
      if (!keys.length) return;

      const signal = AbortSignal.timeout(15000);
      const files = await api.books(signal);
      for (const key of keys) {
        if (connection?.account !== account) return;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const position: DrivePosition = JSON.parse(raw);
        const matches = files.filter(
          (file) => driveBookId(file) === key.slice(prefix.length),
        );
        const previous = latestPosition(matches);
        if (
          matches.length &&
          (!previous || previous.updated <= position.updated)
        )
          await api.savePosition(
            matches[0].id,
            positionKey(),
            position,
            signal,
          );
        if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
      }
    });
  } catch {
    // Keep failed writes queued for the next online, focus, or sync event.
  }
}

async function applyPosition(book: Book, files: DriveFile[]) {
  const remote = latestPosition(files);
  const account = connection?.account;
  if (!account || !remote || remote.index >= book.count) return book;
  const cached = localStorage.getItem(pendingKey(account, book.id));
  const pending: DrivePosition | undefined = cached
    ? JSON.parse(cached)
    : undefined;
  if (pending && pending.updated > remote.updated) return book;
  const resumed = { ...book, index: remote.index, updated: remote.updated };
  if (book.index !== remote.index) await saveBook(resumed);
  return resumed;
}

export async function resumeFromDrive(book: Book) {
  if (!navigator.onLine || !localStorage.getItem(accountKey)) return book;
  try {
    await connect();
    if (!connection) return book;
    const files = await connection.api.books(
      AbortSignal.timeout(3000),
      book.id,
    );
    return await applyPosition(book, files);
  } catch {
    return book;
  }
}

export function initDrive(
  refresh: () => Promise<void>,
  read: (book: Book, checkDrive?: boolean) => Promise<void>,
  busy: () => boolean,
) {
  const element = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
    document.getElementById(`drive-${id}`) as T;
  const dialog = document.getElementById("drive") as HTMLDialogElement;
  dialog.setAttribute("aria-labelledby", "drive-title");
  const status = element("status");
  status.setAttribute("aria-live", "polite");
  const list = element<HTMLUListElement>("books");
  const connectButton = element("connect");
  const actions = element("actions");
  const uploadButton = element("upload");
  const disconnectButton = element("disconnect");
  const cancel = element("cancel");
  const close = element("close");

  let summaryNote = document.getElementById("drive-summary");
  if (!summaryNote) {
    summaryNote = document.createElement("p");
    summaryNote.id = "drive-summary";
    summaryNote.style.fontSize = "14px";
    summaryNote.style.margin = "8px 0 0";
    summaryNote.textContent =
      "Backs up comics to a private Folio Comics folder in your Google Drive and syncs reading progress between browsers using the same account. Local copies stay available offline.";
    status.before(summaryNote);
  }

  let retryButton = document.getElementById(
    "drive-retry",
  ) as HTMLButtonElement | null;
  if (!retryButton) {
    retryButton = document.createElement("button");
    retryButton.id = "drive-retry";
    retryButton.textContent = "Retry";
    retryButton.hidden = true;
    cancel.before(retryButton);
  }

  let reviewPanel = document.getElementById("drive-review");
  if (!reviewPanel) {
    reviewPanel = document.createElement("div");
    reviewPanel.id = "drive-review";
    reviewPanel.hidden = true;
    reviewPanel.style.marginTop = "12px";

    const heading = document.createElement("h3");
    heading.id = "drive-review-title";
    heading.style.margin = "0 0 6px";
    heading.style.fontSize = "16px";
    heading.textContent = "Review comics to upload";

    const meta = document.createElement("p");
    meta.id = "drive-review-meta";
    meta.style.fontSize = "14px";
    meta.style.margin = "0 0 8px";

    const toggleRow = document.createElement("div");
    toggleRow.style.display = "flex";
    toggleRow.style.gap = "8px";
    toggleRow.style.marginBottom = "6px";

    const toggleAll = document.createElement("button");
    toggleAll.id = "drive-review-toggle";
    toggleAll.type = "button";
    toggleAll.textContent = "Clear all";
    toggleAll.style.fontSize = "13px";
    toggleAll.style.paddingInline = "10px";
    toggleRow.append(toggleAll);

    const reviewList = document.createElement("ul");
    reviewList.id = "drive-review-list";
    reviewList.setAttribute("aria-label", "Comics to upload");
    reviewList.style.listStyle = "none";
    reviewList.style.padding = "0";
    reviewList.style.margin = "0 0 12px";
    reviewList.style.maxHeight = "180px";
    reviewList.style.overflow = "auto";

    const reviewActions = document.createElement("div");
    reviewActions.style.display = "flex";
    reviewActions.style.flexWrap = "wrap";
    reviewActions.style.gap = "8px";

    const confirmUpload = document.createElement("button");
    confirmUpload.id = "drive-confirm-upload";
    confirmUpload.className = "primary";
    confirmUpload.type = "button";

    const backButton = document.createElement("button");
    backButton.id = "drive-cancel-upload";
    backButton.type = "button";
    backButton.textContent = "Back";

    reviewActions.append(confirmUpload, backButton);
    reviewPanel.append(heading, meta, toggleRow, reviewList, reviewActions);
    list.before(reviewPanel);
  }

  let privacyNote = document.getElementById("drive-privacy");
  if (!privacyNote) {
    privacyNote = document.createElement("p");
    privacyNote.id = "drive-privacy";
    privacyNote.style.fontSize = "13px";
    privacyNote.style.margin = "14px 0 0";
    privacyNote.textContent =
      "Folio only accesses files it creates inside your Folio Comics folder. Disconnecting keeps your local and Drive copies intact.";
    list.after(privacyNote);
  }

  const reviewMeta = document.getElementById("drive-review-meta")!;
  const reviewList = document.getElementById(
    "drive-review-list",
  ) as HTMLUListElement;
  const reviewToggle = document.getElementById(
    "drive-review-toggle",
  ) as HTMLButtonElement;
  const confirmUpload = document.getElementById(
    "drive-confirm-upload",
  ) as HTMLButtonElement;
  const cancelUpload = document.getElementById(
    "drive-cancel-upload",
  ) as HTMLButtonElement;

  let working = false;
  let activeController: AbortController | undefined;
  let requestEpoch = 0;
  let lastAction: (() => Promise<void>) | undefined;
  let pendingUploadBooks: Book[] = [];

  function hideReview() {
    reviewPanel!.hidden = true;
    reviewList.replaceChildren();
    pendingUploadBooks = [];
  }

  function updateReviewSelection() {
    const checkboxes = Array.from(
      reviewList.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    const selected = checkboxes
      .filter((box) => box.checked)
      .map((box) => pendingUploadBooks.find((book) => book.id === box.value))
      .filter((book): book is Book => !!book);
    const totalBytes = selected.reduce((sum, book) => sum + book.size, 0);
    reviewMeta.textContent =
      selected.length > 0
        ? `Destination: Folio Comics folder in Google Drive. ${plural(selected.length)} (${formatBytes(totalBytes)}) selected. Local copies stay available offline.`
        : "Destination: Folio Comics folder in Google Drive. Select at least one comic to upload.";
    confirmUpload.textContent =
      selected.length > 0
        ? `Upload ${plural(selected.length)}`
        : "Upload selected";
    confirmUpload.disabled = selected.length === 0;
    reviewToggle.textContent =
      selected.length === checkboxes.length ? "Clear all" : "Select all";
  }

  function showUploadReview(missing: Book[]) {
    pendingUploadBooks = missing;
    reviewList.replaceChildren();
    for (const book of missing) {
      const item = document.createElement("li");
      item.style.borderTop = "1px solid var(--border-subtle)";
      item.style.padding = "6px 0";

      const label = document.createElement("label");
      label.style.display = "flex";
      label.style.alignItems = "center";
      label.style.gap = "10px";
      label.style.minHeight = "44px";
      label.style.cursor = "pointer";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = book.id;
      checkbox.checked = true;
      checkbox.style.width = "18px";
      checkbox.style.height = "18px";
      checkbox.onchange = updateReviewSelection;

      const text = document.createElement("span");
      text.style.fontSize = "14px";
      text.textContent = `${book.title} · ${book.format.toUpperCase()} · ${formatBytes(book.size)}`;

      label.append(checkbox, text);
      item.append(label);
      reviewList.append(item);
    }
    actions.hidden = true;
    list.hidden = true;
    reviewPanel!.hidden = false;
    updateReviewSelection();
    status.textContent = `Review ${plural(missing.length)} before uploading to Drive.`;
  }

  function cancelActive() {
    requestEpoch++;
    activeController?.abort(createAbortError());
    activeController = undefined;
    working = false;
    cancel.hidden = true;
  }

  function renderBooks(files: DriveFile[], books: Book[]) {
    const groups = new Map<string, DriveFile[]>();
    for (const file of files) {
      const id = driveBookId(file);
      if (!id) continue;
      const group = groups.get(id);
      if (group) group.push(file);
      else groups.set(id, [file]);
    }
    list.hidden = false;
    list.replaceChildren();
    for (const [id, matches] of groups) {
      const [file] = matches;
      const local = books.find((book) => book.id === id);
      const item = document.createElement("li");
      const title = document.createElement("span");
      const page = latestPosition(matches);
      title.textContent = page
        ? `${file.name} · Page ${page.index + 1}`
        : file.name;
      const button = document.createElement("button");
      button.textContent = local ? "Read" : "Download";
      button.setAttribute("aria-label", `${button.textContent} ${file.name}`);
      button.onclick = () =>
        void run(async (signal, isCurrent) => {
          if (!connection) return;
          let book = local;
          if (!book) {
            cancel.textContent = "Cancel transfer";
            cancel.hidden = false;
            status.textContent = `Downloading ${file.name} to this device for offline reading…`;
            const response = await connection.api.download(file, signal);
            if (!isCurrent()) return;
            if (!response.body)
              throw new Error("Google Drive returned an empty download.");
            const reader = response.body.getReader();
            const sink = await createReceiveSink(id);
            try {
              for (;;) {
                if (!isCurrent()) {
                  await reader.cancel().catch(() => undefined);
                  return;
                }
                const chunk = await raceAbort(reader.read(), signal);
                if (chunk.done) break;
                await sink.write(new Uint8Array(chunk.value));
              }
              if (!isCurrent()) return;
              const download = await sink.finalize(
                file.name,
                "application/octet-stream",
              );
              book = await importBook(download, signal, file.name, id);
            } finally {
              await reader.cancel().catch(() => undefined);
              await sink.dispose();
            }
            if (!isCurrent()) return;
            await refresh();
          }
          const resumed = await raceAbort(resumeFromDrive(book), signal);
          if (!isCurrent()) return;
          dialog.close();
          await read(resumed, false);
        }, "Cancel transfer");
      item.append(title, button);
      list.append(item);
    }
    return groups.size;
  }

  async function load(
    signal: AbortSignal,
    isCurrent: () => boolean,
    message?: string,
  ) {
    hideReview();
    list.replaceChildren();
    list.hidden = false;
    connectButton.hidden = actions.hidden = true;
    retryButton!.hidden = true;
    if (!navigator.onLine) {
      status.textContent =
        "You’re offline. Downloaded comics are available in My library.";
      retryButton!.hidden = false;
      return;
    }
    const configured = await raceAbort(connect(), signal);
    if (!isCurrent()) return;
    if (!configured) {
      status.textContent =
        "Google Drive hasn’t been configured for this Folio site.";
      return;
    }
    if (!connection) {
      connectButton.hidden = false;
      status.textContent =
        message ??
        "Sign in with the same Google account in each browser to back up comics and sync progress.";
      return;
    }

    actions.hidden = false;
    const [files, books] = await Promise.all([
      connection.api.books(
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ),
      listBooks(),
    ]);
    if (!isCurrent()) return;
    const count = renderBooks(files, books);
    const missingCount = books.filter(
      (book) => !files.some((file) => driveBookId(file) === book.id),
    ).length;
    uploadButton.disabled = missingCount === 0;
    uploadButton.textContent =
      missingCount > 0
        ? `Upload local comics (${missingCount})`
        : "Upload local comics";
    status.textContent =
      message ??
      (count
        ? `${plural(count)} in Drive.`
        : "Your Drive library is empty. Import comics into Folio, then upload them here.");
  }

  async function run(
    action: (signal: AbortSignal, isCurrent: () => boolean) => Promise<void>,
    cancelLabel = "Cancel check",
  ) {
    if (working) return;
    const epoch = ++requestEpoch;
    const controller = new AbortController();
    activeController = controller;
    const isCurrent = () =>
      epoch === requestEpoch && !controller.signal.aborted && dialog.open;
    lastAction = () => run(action, cancelLabel);
    working = true;
    retryButton!.hidden = true;
    cancel.textContent = cancelLabel;
    cancel.hidden = false;
    try {
      await action(controller.signal, isCurrent);
    } catch (error) {
      if (epoch !== requestEpoch || !dialog.open) return;
      if (controller.signal.aborted) {
        status.textContent =
          cancelLabel === "Cancel check"
            ? "Check canceled. Try again whenever you’re ready."
            : "Transfer canceled. You can try again.";
      } else {
        status.textContent =
          error instanceof Error
            ? error.message
            : "Google Drive request failed.";
      }
      retryButton!.hidden = false;
    } finally {
      if (epoch === requestEpoch) {
        working = false;
        activeController = undefined;
        cancel.hidden = true;
      }
    }
  }

  function open(message?: string) {
    if (busy() || dialog.open) return;
    hideReview();
    dialog.showModal();
    status.textContent = "Checking Google Drive…";
    void run((signal, isCurrent) => load(signal, isCurrent, message));
  }

  element("open").onclick = () => open();
  close.onclick = () => dialog.close();
  cancel.onclick = () => {
    const wasCheck = cancel.textContent === "Cancel check";
    cancelActive();
    status.textContent = wasCheck
      ? "Check canceled. Try again whenever you’re ready."
      : "Transfer canceled. You can try again.";
    retryButton!.hidden = false;
    lastAction = () => run((signal, isCurrent) => load(signal, isCurrent));
  };
  retryButton.onclick = () => {
    if (lastAction) void lastAction();
    else void run((signal, isCurrent) => load(signal, isCurrent));
  };
  dialog.onclose = () => {
    cancelActive();
    hideReview();
  };
  connectButton.onclick = () =>
    location.assign(`${driveEndpoint}?action=connect`);
  disconnectButton.onclick = () =>
    void run(async (signal, isCurrent) => {
      const previousAccount = localStorage.getItem(accountKey);
      await raceAbort(driveSession("disconnect"), signal);
      if (!isCurrent()) return;
      connection = undefined;
      localStorage.removeItem(accountKey);
      if (previousAccount) clearPendingForAccount(previousAccount);
      await load(
        signal,
        isCurrent,
        "Disconnected. Your local and Drive copies are still available.",
      );
    }, "Cancel check");

  uploadButton.onclick = () =>
    void run(async (signal, isCurrent) => {
      await raceAbort(connect(), signal);
      if (!isCurrent()) return;
      if (!connection)
        return load(signal, isCurrent, "Reconnect Google Drive to upload.");
      const [files, books] = await Promise.all([
        connection.api.books(
          AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        ),
        listBooks(),
      ]);
      if (!isCurrent()) return;
      const uploaded = new Set(files.map(driveBookId));
      const missing = books.filter((book) => !uploaded.has(book.id));
      if (!missing.length)
        return load(
          signal,
          isCurrent,
          "All local comics are already in Drive.",
        );
      showUploadReview(missing);
    }, "Cancel check");

  reviewToggle.onclick = () => {
    const checkboxes = Array.from(
      reviewList.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    const shouldCheck = checkboxes.some((box) => !box.checked);
    for (const box of checkboxes) box.checked = shouldCheck;
    updateReviewSelection();
  };

  cancelUpload.onclick = () => {
    hideReview();
    actions.hidden = false;
    list.hidden = false;
    status.textContent = "Upload canceled. No files were copied.";
  };

  confirmUpload.onclick = () => {
    const selectedIds = new Set(
      Array.from(
        reviewList.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"]:checked',
        ),
      ).map((box) => box.value),
    );
    const selected = pendingUploadBooks.filter((book) =>
      selectedIds.has(book.id),
    );
    if (!selected.length) return;
    hideReview();
    actions.hidden = false;
    list.hidden = false;
    void run(async (signal, isCurrent) => {
      await raceAbort(connect(), signal);
      if (!isCurrent()) return;
      if (!connection)
        return load(signal, isCurrent, "Reconnect Google Drive to upload.");
      const { api } = connection;
      const folder = await api.folder(signal);
      if (!isCurrent()) return;
      for (const book of selected) {
        if (!isCurrent()) return;
        const name = `${book.title}.${book.format.toLowerCase()}`;
        const update = (percent: number) => {
          if (isCurrent())
            status.textContent = `Uploading ${name} · ${percent}%`;
        };
        update(0);
        await api.upload(
          await getFile(book.id),
          name,
          folder,
          {
            folioKind: "comic-v1",
            folioBook: book.id,
            [positionKey()]: `${book.updated}:${book.index}`,
          },
          signal,
          update,
        );
      }
      await load(
        signal,
        isCurrent,
        `Uploaded ${plural(selected.length)} to Drive.`,
      );
    }, "Cancel transfer");
  };

  window.addEventListener("online", scheduleSync);
  window.addEventListener("focus", scheduleSync);
  window.setInterval(() => {
    if (!document.hidden) void flushDrivePositions();
  }, 45000);
  scheduleSync();

  const url = new URL(location.href);
  const result = url.searchParams.get("drive");
  if (result) {
    url.searchParams.delete("drive");
    history.replaceState(null, "", url);
    open(
      result === "failed"
        ? "Google Drive wasn’t connected. Try signing in again."
        : undefined,
    );
  }
}

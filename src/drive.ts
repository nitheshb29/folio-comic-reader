import {
  DriveApi,
  driveBookId,
  driveEndpoint,
  driveSession,
  latestPosition,
  type DriveFile,
  type DrivePosition,
} from "./drive-api";
import { getFile, importBook, listBooks, saveBook, type Book } from "./storage";
import { createReceiveSink } from "./transfer";

const accountKey = "folio-drive-account";
const deviceKey = "folio-drive-device";
const pendingPrefix = "folio-drive-pending:";
let connection: { api: DriveApi; account: string; until: number } | undefined;
let checking: Promise<boolean> | undefined;
let syncTimer = 0;

function positionKey() {
  let device = localStorage.getItem(deviceKey);
  if (!device) {
    device = crypto.randomUUID();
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
    await navigator.locks.request(
      "folio-drive-progress",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return;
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
      },
    );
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
  const status = element("status");
  const list = element<HTMLUListElement>("books");
  const connectButton = element("connect");
  const actions = element("actions");
  const cancel = element("cancel");
  const close = element("close");
  let working = false;
  let transfer: AbortController | undefined;

  function renderBooks(files: DriveFile[], books: Book[]) {
    const groups = new Map<string, DriveFile[]>();
    for (const file of files) {
      const id = driveBookId(file);
      if (!id) continue;
      const group = groups.get(id);
      if (group) group.push(file);
      else groups.set(id, [file]);
    }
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
        void run(async () => {
          if (!connection) return;
          let book = local;
          if (!book) {
            transfer = new AbortController();
            cancel.hidden = false;
            status.textContent = `Downloading ${file.name}…`;
            const signal = transfer.signal;
            const response = await connection.api.download(file, signal);
            if (!response.body)
              throw new Error("Google Drive returned an empty download.");
            const reader = response.body.getReader();
            const sink = await createReceiveSink(id);
            try {
              for (;;) {
                const chunk = await reader.read();
                if (chunk.done) break;
                await sink.write(new Uint8Array(chunk.value));
              }
              const download = await sink.finalize(
                file.name,
                "application/octet-stream",
              );
              book = await importBook(download, signal, file.name, id);
            } finally {
              await reader.cancel().catch(() => undefined);
              await sink.dispose();
            }
            await refresh();
          }
          const resumed = await resumeFromDrive(book);
          dialog.close();
          await read(resumed, false);
        });
      item.append(title, button);
      list.append(item);
    }
    return groups.size;
  }

  async function load(message?: string) {
    list.replaceChildren();
    connectButton.hidden = actions.hidden = true;
    if (!navigator.onLine) {
      status.textContent =
        "You’re offline. Downloaded comics are available in My library.";
      return;
    }
    const configured = await connect();
    if (!configured) {
      status.textContent =
        "Google Drive hasn’t been configured for this Folio site.";
      return;
    }
    if (!connection) {
      connectButton.hidden = false;
      status.textContent =
        message ??
        "Use the same Google account in each browser. Comics you upload go in a Folio Comics folder in your Drive.";
      return;
    }

    actions.hidden = false;
    const [files, books] = await Promise.all([
      connection.api.books(AbortSignal.timeout(10000)),
      listBooks(),
    ]);
    const count = renderBooks(files, books);
    element("upload").disabled = !books.some(
      (book) => !files.some((file) => driveBookId(file) === book.id),
    );
    status.textContent =
      message ??
      (count
        ? `${count} ${count === 1 ? "comic" : "comics"} in Drive`
        : "Your Drive library is empty. Import comics into Folio, then upload them here.");
  }

  async function run(action: () => Promise<void>) {
    if (working) return;
    working = true;
    close.disabled = true;
    try {
      await action();
    } catch (error) {
      status.textContent = transfer?.signal.aborted
        ? "Transfer canceled. You can try again."
        : error instanceof Error
          ? error.message
          : "Google Drive request failed.";
    } finally {
      working = false;
      close.disabled = false;
      transfer = undefined;
      cancel.hidden = true;
    }
  }

  function open(message?: string) {
    if (busy() || dialog.open) return;
    dialog.showModal();
    status.textContent = "Checking Google Drive…";
    void run(() => load(message));
  }

  element("open").onclick = () => open();
  close.onclick = () => dialog.close();
  cancel.onclick = () => transfer?.abort();
  dialog.oncancel = (event) => {
    if (working) {
      event.preventDefault();
      transfer?.abort();
    }
  };
  connectButton.onclick = () =>
    location.assign(`${driveEndpoint}?action=connect`);
  element("disconnect").onclick = () =>
    void run(async () => {
      await driveSession("disconnect");
      connection = undefined;
      localStorage.removeItem(accountKey);
      await load(
        "Disconnected. Your local and Drive copies are still available.",
      );
    });

  element("upload").onclick = () =>
    void run(async () => {
      await connect();
      if (!connection) return load("Reconnect Google Drive to upload.");
      const { api } = connection;
      transfer = new AbortController();
      cancel.hidden = false;
      const signal = transfer.signal;
      const [files, books] = await Promise.all([
        api.books(signal),
        listBooks(),
      ]);
      const uploaded = new Set(files.map(driveBookId));
      const missing = books.filter((book) => !uploaded.has(book.id));
      if (!missing.length)
        return load("All local comics are already in Drive.");
      const folder = await api.folder(signal);
      for (const book of missing) {
        const name = `${book.title}.${book.format.toLowerCase()}`;
        const update = (percent: number) => {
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
        `Uploaded ${missing.length} ${missing.length === 1 ? "comic" : "comics"} to Drive.`,
      );
    });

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

import { paired } from "./pair";
import { listBooks, saveBook, type Book } from "./storage";
import { mailbox, digest } from "./mailbox";

let update: () => Promise<void>, open: () => Book | undefined;
const deferred = new Map<string, number>();
let syncing = false,
  again = false,
  timer = 0;
const label = (s: string) => {
  document.getElementById("progressState")!.textContent = s;
};
export function initProgress(
  refresh: () => Promise<void>,
  current: () => Book | undefined,
) {
  update = refresh;
  open = current;
  window.addEventListener("online", syncPages);
  window.addEventListener("focus", syncPages);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void syncPages();
  });
  setInterval(() => {
    if (!document.hidden) void syncPages();
  }, 45000);
  void syncPages();
}
export function schedule() {
  clearTimeout(timer);
  if (paired()) {
    label("Progress pending");
    timer = window.setTimeout(syncPages, 900);
  }
}
export async function syncPages() {
  const secret = paired();
  if (!secret) {
    label("");
    return;
  }
  if (syncing) {
    again = true;
    return;
  }
  syncing = true;
  let changed = false,
    pending = false;
  try {
    if (!navigator.onLine) throw Error();
    const prefix = "folio-position-" + (await digest(secret)).slice(0, 20);
    for (const book of await listBooks()) {
      if (paired() !== secret) return;
      const key = prefix + book.id;
      const base = JSON.parse(
        localStorage.getItem(key) || '{"rev":0,"index":0}',
      );
      const remote = await mailbox(secret, "page", book.id);
      if (paired() !== secret) return;
      const index = remote.rev ? Number(remote.value) : 0;
      if (!Number.isInteger(index) || index < 0 || index >= book.count)
        throw Error();
      let final = book.index,
        rev = remote.rev;
      if (index !== book.index) {
        const localChanged = base.index !== book.index;
        if (remote.rev !== base.rev) {
          if (
            open()?.id === book.id ||
            document.querySelector("dialog[open]") ||
            document.hidden
          ) {
            pending = true;
            continue;
          }
          if (localChanged && deferred.get(key) === remote.rev) {
            pending = true;
            continue;
          }
          const choice = localChanged
            ? await choosePage(book, index)
            : "remote";
          if (paired() !== secret) return;
          if (choice === "later") {
            deferred.set(key, remote.rev);
            pending = true;
            continue;
          }
          if (choice === "remote") {
            final = index;
            await saveBook({ ...book, index, updated: Date.now() });
            changed = true;
          }
        }
        if (final !== index) {
          rev = (
            await mailbox(secret, "page", book.id, String(final), remote.rev)
          ).rev;
        }
      }
      deferred.delete(key);
      localStorage.setItem(key, JSON.stringify({ index: final, rev }));
    }
    label(
      pending
        ? deferred.size
          ? "Progress paused · Reload to review saved pages"
          : "Progress pending · Return to the library to review"
        : "Progress synced",
    );
  } catch {
    label("Progress pending · Will retry automatically");
  } finally {
    syncing = false;
    if (changed) await update();
    if (again) {
      again = false;
      schedule();
    }
  }
}

function choosePage(book: Book, remote: number) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-labelledby", "progress-title");
  const title = document.createElement("h2");
  title.id = "progress-title";
  title.textContent = "Choose a page for " + book.title;
  const detail = document.createElement("p");
  detail.textContent =
    "Your devices saved different pages. Your choice will sync to both.";
  const form = document.createElement("form");
  form.method = "dialog";
  for (const [value, label] of [
    ["later", "Decide later"],
    ["remote", "Use page " + (remote + 1) + " from the other device"],
    ["local", "Keep page " + (book.index + 1) + " on this device"],
  ]) {
    const button = document.createElement("button");
    button.value = value;
    button.textContent = label;
    form.append(button);
  }
  dialog.append(title, detail, form);
  document.body.append(dialog);
  return new Promise<string>((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue || "later");
    };
    dialog.showModal();
  });
}

import { paired } from "./pair";
import { listBooks, saveBook, type Book } from "./storage";
import { mailbox, digest } from "./mailbox";

let update: () => Promise<void>, open: () => Book | undefined;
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
          if (
            !localChanged ||
            !confirm(
              book.title +
                " — Reading progress differs. OK keeps this device’s page " +
                (book.index + 1) +
                ". Cancel uses the other device’s page " +
                (index + 1) +
                ".",
            )
          ) {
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
      localStorage.setItem(key, JSON.stringify({ index: final, rev }));
    }
    label(
      pending
        ? "Progress pending · Return to library to reconcile"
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

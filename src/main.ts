import { App } from "@capacitor/app";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { isAndroidApp } from "./platform";
import "./style.css";
import { initPair, announce } from "./pair";
import { initProgress, schedule, syncPages } from "./progress";
import {
  flushDrivePositions,
  initDrive,
  recordDrivePosition,
  resumeFromDrive,
} from "./drive";
import {
  createIcons,
  Plus,
  Minus,
  CircleHelp,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Trash2,
} from "lucide";
import {
  listBooks,
  importBook,
  compatibilityMode,
  removeBook,
  getFile,
  saveBook,
  type Book,
} from "./storage";
import { openComic } from "./formats";
import {
  orderPanels,
  PANEL_SAMPLE_SIDE,
  type Panel,
  type PanelLayout,
} from "./panel-detector";

const libraryTitle = document.title;
const buildVersion = "0.4.6";
if (isAndroidApp) document.documentElement.classList.add("folio-android");
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const icons = () =>
  createIcons({
    icons: {
      Plus,
      Minus,
      CircleHelp,
      ArrowLeft,
      ChevronDown,
      ChevronLeft,
      ChevronRight,
      Trash2,
    },
  });
icons();

const dialog = $<HTMLDialogElement>("confirm");
function promptUser(
  title: string,
  message: string,
  action?: () => void,
  options?: { okLabel?: string; onCancel?: () => void; sections?: boolean },
) {
  $("heading").textContent = title;
  $("message").replaceChildren(
    ...message.split("\n\n").map((text) => {
      const paragraph = document.createElement("p");
      if (options?.sections) {
        const [label, detail] = text.split("\n");
        const heading = document.createElement("b");
        heading.textContent = label;
        paragraph.append(heading, document.createElement("br"), detail);
      } else paragraph.textContent = text;
      return paragraph;
    }),
  );
  const cancelBtn = $("cancel");
  const okBtn = $("ok");
  cancelBtn.hidden = !action;
  okBtn.textContent = action ? (options?.okLabel ?? "Remove") : "Got it";
  let confirmed = false;
  cancelBtn.onclick = () => dialog.close();
  okBtn.onclick = () => {
    confirmed = true;
    dialog.close();
    action?.();
  };
  dialog.onclose = () => {
    dialog.onclose = null;
    if (!confirmed) options?.onCancel?.();
  };
  dialog.showModal();
}

$("help").onclick = () =>
  promptUser(
    "Reading offline",
    "Prepare for offline reading\nWait for Reader ready offline above the shelf. Open each imported comic once before going offline. Keep the originals in case your browser clears its storage.\n\nInstall on iPhone\nIn Safari, choose Share, then Add to Home Screen. Launch Folio from that icon before importing.\n\nMove books between devices\nDrive backs up selected books to your Google account. Pair devices copies missing books both ways and syncs progress. Between browsers, scan a QR code or enter six digits. In the Windows and mobile apps, scan a QR code or paste the full pairing code from the other app.\n\nFind reader controls\nOpen a comic and select the question mark for gestures, keyboard shortcuts and reading modes.",
    undefined,
    { sections: true },
  );

const notice = $("notice");
const noticeText = notice.querySelector("span")!;
const noticeAction = $<HTMLButtonElement>("notice-action");
const noticeStop = $<HTMLButtonElement>("stop");
const noticeDismiss = $<HTMLButtonElement>("dismiss-notice");
let timer = 0;

type StatusOptions = {
  cancel?: () => void;
  kind?: "info" | "error";
  persistent?: boolean;
  actionLabel?: string;
  action?: () => void;
};

function hideNotice() {
  clearTimeout(timer);
  notice.hidden = true;
  delete notice.dataset.kind;
  noticeStop.hidden = true;
  noticeStop.onclick = null;
  noticeAction.hidden = true;
  noticeAction.onclick = null;
  noticeDismiss.hidden = true;
}

noticeDismiss.onclick = hideNotice;

function status(message = "", options?: StatusOptions | (() => void)) {
  clearTimeout(timer);
  if (!message) {
    hideNotice();
    return;
  }
  const opts: StatusOptions =
    typeof options === "function" ? { cancel: options } : (options ?? {});
  const isError = opts.kind === "error";
  const persistent = Boolean(opts.persistent || isError || opts.cancel);
  notice.hidden = false;
  notice.dataset.kind = isError ? "error" : "info";
  noticeText.textContent = message;
  noticeStop.hidden = !opts.cancel;
  noticeStop.onclick = opts.cancel ?? null;
  noticeAction.hidden = !(opts.actionLabel && opts.action);
  noticeAction.textContent = opts.actionLabel ?? "";
  noticeAction.onclick = opts.action
    ? () => {
        const fn = opts.action;
        hideNotice();
        fn?.();
      }
    : null;
  noticeDismiss.hidden = !persistent || Boolean(opts.cancel);
  if (!persistent) {
    timer = window.setTimeout(hideNotice, 5500);
  }
}

function error(e: unknown, recovery?: { label: string; action: () => void }) {
  console.error(e);
  status(e instanceof Error ? e.message : String(e), {
    kind: "error",
    persistent: true,
    actionLabel: recovery?.label,
    action: recovery?.action,
  });
}

function announceReader(message: string) {
  const region = $("reader-status");
  region.textContent = "";
  window.setTimeout(() => {
    region.textContent = message;
  }, 20);
}

$("build").textContent = compatibilityMode
  ? `Folio ${buildVersion} · Compatibility mode`
  : `Folio ${buildVersion}`;

if (import.meta.env.PROD && navigator.serviceWorker?.register) {
  $("offline").textContent = "Preparing offline reading…";
  navigator.serviceWorker
    .register("/sw.js")
    .then(async (reg) => {
      const worker = reg.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "redundant" && !reg.active)
          $("offline").textContent =
            "Offline setup failed. Reconnect and reload.";
      });
      await navigator.serviceWorker.ready;
      const ready = () => {
        $("offline").textContent = reg.waiting
          ? "Reader ready offline · Close all Folio tabs to finish updating."
          : "Reader ready offline";
      };
      ready();
      reg.addEventListener("updatefound", () =>
        reg.installing?.addEventListener("statechange", ready),
      );
      worker?.addEventListener("statechange", ready);
    })
    .catch(() => ($("offline").textContent = "Offline setup unavailable"));
}

// Per-book reading mode (persisted locally).
function getSavedMode(bookId: string): "page" | "panels" {
  try {
    return localStorage.getItem(`folio-mode:${bookId}`) === "panels"
      ? "panels"
      : "page";
  } catch {
    return "page";
  }
}

function setSavedMode(bookId: string, mode: "page" | "panels") {
  try {
    localStorage.setItem(`folio-mode:${bookId}`, mode);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function deleteSavedBookMeta(bookId: string) {
  try {
    localStorage.removeItem(`folio-mode:${bookId}`);
  } catch {
    // Ignore storage errors.
  }
}

function formatBookMeta(book: Book): string {
  if (book.count <= 1) return `1 page · ${book.format}`;
  if (book.index >= book.count - 1)
    return `Finished · ${book.count} pages · ${book.format}`;
  return `Page ${book.index + 1} of ${book.count} · ${book.format}`;
}

function formatContinueAction(book: Book): string {
  if (book.count <= 1) return "Open";
  if (book.index >= book.count - 1) return "Read again";
  if (book.index <= 0) return "Start reading";
  return `Resume at page ${book.index + 1}`;
}

type ShelfCard = {
  el: HTMLElement;
  coverUrl: string;
  book: Book;
  img: HTMLImageElement;
  titleEl: HTMLElement;
  metaEl: HTMLElement;
  openBtn: HTMLButtonElement;
  removeBtn: HTMLButtonElement;
};

const cardMap = new Map<string, ShelfCard>();
let cachedBooks: Book[] = [];
let continueBookId: string | undefined;
let continueCoverUrl = "";
let openingBookId: string | undefined;
let busy = false;

const searchInput = $<HTMLInputElement>("search");
const sortSelect = $<HTMLSelectElement>("sort");
const clearSearchBtn = $<HTMLButtonElement>("clear-search");

function setOpeningVisual(book?: Book) {
  openingBookId = book?.id;
  for (const [id, card] of cardMap) {
    const isOpening = id === openingBookId;
    card.el.toggleAttribute("data-opening", isOpening);
    card.el.setAttribute("aria-busy", String(isOpening));
    card.metaEl.textContent = isOpening
      ? `Opening ${card.book.title}…`
      : formatBookMeta(card.book);
  }
  const continueEl = $("continue-reading");
  const continueBtn = $<HTMLButtonElement>("continue-button");
  const continuePos = $("continue-position");
  const isContinueOpening = Boolean(book && continueBookId === book.id);
  continueEl.toggleAttribute("data-opening", isContinueOpening);
  continueEl.setAttribute("aria-busy", String(isContinueOpening));
  if (isContinueOpening && book) {
    continuePos.textContent = `Opening ${book.title}…`;
    continueBtn.disabled = true;
  } else if (continueBookId) {
    const featured = cachedBooks.find((b) => b.id === continueBookId);
    if (featured) {
      continuePos.textContent = formatBookMeta(featured);
      continueBtn.disabled = false;
    }
  }
}

function getFilteredBooks(): Book[] {
  const query = searchInput.value.trim().toLowerCase();
  const sort = sortSelect.value;
  let list = cachedBooks;
  if (query) {
    list = list.filter(
      (b) =>
        b.title.toLowerCase().includes(query) ||
        b.format.toLowerCase().includes(query),
    );
  }
  const sorted = [...list];
  if (sort === "title") {
    sorted.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sort === "progress") {
    const rank = (b: Book) => {
      if (b.count > 1 && b.index > 0 && b.index < b.count - 1) return 0;
      if (b.index === 0) return 1;
      return 2;
    };
    sorted.sort((a, b) => rank(a) - rank(b) || b.updated - a.updated);
  } else {
    sorted.sort((a, b) => b.updated - a.updated);
  }
  return sorted;
}

function renderContinueReading(books: Book[]) {
  const banner = $("continue-reading");
  if (!books.length) {
    banner.hidden = true;
    if (continueCoverUrl) {
      URL.revokeObjectURL(continueCoverUrl);
      continueCoverUrl = "";
    }
    continueBookId = undefined;
    return;
  }
  const featured = books.reduce((latest, book) =>
    book.updated > latest.updated ? book : latest,
  );
  banner.hidden = false;
  if (continueBookId !== featured.id) {
    if (continueCoverUrl) URL.revokeObjectURL(continueCoverUrl);
    continueCoverUrl = URL.createObjectURL(featured.cover);
    $<HTMLImageElement>("continue-cover").src = continueCoverUrl;
    continueBookId = featured.id;
  }
  $("continue-label").textContent =
    featured.index === 0
      ? "Recently added"
      : featured.index === featured.count - 1
        ? "Finished"
        : "Continue reading";
  $("continue-title").textContent = featured.title;
  $("continue-position").textContent =
    openingBookId === featured.id
      ? `Opening ${featured.title}…`
      : formatBookMeta(featured);
  const btn = $<HTMLButtonElement>("continue-button");
  btn.textContent = formatContinueAction(featured);
  btn.disabled = openingBookId === featured.id;
  btn.onclick = () => {
    if (featured.count > 1 && featured.index === featured.count - 1)
      void read({ ...featured, index: 0 }, false);
    else void read(featured);
  };
}

function renderShelf() {
  const shelf = $("shelf");
  const filtered = getFilteredBooks();
  $("continue-reading").hidden =
    !cachedBooks.length || !!searchInput.value.trim();
  $("empty").hidden = cachedBooks.length > 0;
  $("shelf-controls").hidden = cachedBooks.length === 0;
  $("no-matches").hidden = cachedBooks.length === 0 || filtered.length > 0;

  const visibleIds = new Set(filtered.map((b) => b.id));
  const validIds = new Set(cachedBooks.map((b) => b.id));

  // Remove cards for deleted books and revoke their cover URLs.
  for (const [id, card] of cardMap) {
    if (!validIds.has(id)) {
      URL.revokeObjectURL(card.coverUrl);
      card.el.remove();
      cardMap.delete(id);
    } else if (!visibleIds.has(id)) {
      card.el.remove();
    }
  }

  let createdAny = false;
  let cursor = shelf.firstElementChild;
  for (const book of filtered) {
    let card = cardMap.get(book.id);
    if (!card) {
      createdAny = true;
      const el = document.createElement("article");
      el.innerHTML =
        '<button><img alt="" loading="lazy" decoding="async"><b></b><span></span></button><button><i data-lucide="trash-2"></i></button>';
      const coverUrl = URL.createObjectURL(book.cover);
      const img = el.querySelector("img")!;
      img.src = coverUrl;
      const titleEl = el.querySelector("b")!;
      const metaEl = el.querySelector("span")!;
      const [openBtn, removeBtn] = el.querySelectorAll("button");
      openBtn.dataset.book = book.id;
      card = { el, coverUrl, book, img, titleEl, metaEl, openBtn, removeBtn };
      cardMap.set(book.id, card);
    }
    card.book = book;
    card.titleEl.textContent = book.title;
    card.titleEl.title = book.title;
    const isOpening = book.id === openingBookId;
    card.el.toggleAttribute("data-opening", isOpening);
    card.el.setAttribute("aria-busy", String(isOpening));
    card.metaEl.textContent = isOpening
      ? `Opening ${book.title}…`
      : formatBookMeta(book);
    card.openBtn.onclick = () => void read(card!.book);
    card.removeBtn.setAttribute("aria-label", `Remove ${book.title}`);
    card.removeBtn.onclick = () => {
      if (busy) return;
      const snapshotList = getFilteredBooks();
      const removedIndex = snapshotList.findIndex((b) => b.id === book.id);
      promptUser(
        "Remove book?",
        `${book.title} and its local progress will be removed from this device.`,
        () => {
          void removeBook(book.id)
            .then(() => {
              deleteSavedBookMeta(book.id);
              return refresh();
            })
            .then(() => {
              const remaining = getFilteredBooks();
              if (remaining.length) {
                const targetIndex = Math.min(
                  removedIndex,
                  remaining.length - 1,
                );
                const targetId = remaining[Math.max(0, targetIndex)]?.id;
                if (targetId) {
                  cardMap.get(targetId)?.openBtn.focus({ preventScroll: true });
                  return;
                }
              }
              if (cachedBooks.length) {
                clearSearchBtn.focus({ preventScroll: true });
              } else {
                $("add").focus({ preventScroll: true });
              }
            })
            .catch(error);
        },
        {
          okLabel: "Remove",
          onCancel: () => {
            card?.removeBtn.focus({ preventScroll: true });
          },
        },
      );
    };

    if (card.el !== cursor) {
      shelf.insertBefore(card.el, cursor);
    } else {
      cursor = cursor.nextElementSibling;
    }
  }
  if (createdAny) icons();
}

async function refresh() {
  cachedBooks = await listBooks();
  renderContinueReading(cachedBooks);
  renderShelf();
}

searchInput.oninput = renderShelf;
sortSelect.onchange = renderShelf;
clearSearchBtn.onclick = () => {
  searchInput.value = "";
  renderShelf();
  searchInput.focus();
};

refresh().catch(error);

const files = $<HTMLInputElement>("files");
$("add").onclick = () => {
  if (!busy) files.click();
};
files.onchange = () => {
  const queue = Array.from(files.files ?? []);
  files.value = "";
  void add(queue);
};
window.ondragover = (e) => e.preventDefault();
window.ondrop = (e) => {
  e.preventDefault();
  if (e.dataTransfer) void add(Array.from(e.dataTransfer.files));
};

async function add(queue: File[]) {
  if (
    busy ||
    !queue.length ||
    !$("reader").hidden ||
    $<HTMLDialogElement>("drive").open
  )
    return;
  busy = true;
  const controller = new AbortController(),
    failures: string[] = [];

  try {
    for (const file of queue) {
      if (controller.signal.aborted) break;
      status("Importing " + file.name, () => controller.abort());
      try {
        await importBook(file, controller.signal);
      } catch (e) {
        if (!controller.signal.aborted)
          failures.push(
            file.name + " — " + (e instanceof Error ? e.message : String(e)),
          );
      }
    }
    await refresh();
    announce();
    schedule();
    status(controller.signal.aborted ? "Import canceled" : "");
    if (failures.length)
      promptUser(`Couldn’t import · ${buildVersion}`, failures.join("\n"));
  } catch (e) {
    error(e);
  } finally {
    busy = false;
  }
}

const reader = $("reader"),
  readerHeading = $("reader-heading"),
  stage = $("stage"),
  frame = $("frame"),
  range = $<HTMLInputElement>("range"),
  readerScrub = $<HTMLInputElement>("reader-scrub"),
  jump = $<HTMLInputElement>("jump"),
  pageJump = $<HTMLDialogElement>("page-jump"),
  pagePicker = $<HTMLButtonElement>("page-picker"),
  modePageBtn = $<HTMLButtonElement>("mode-page"),
  modePanelsBtn = $<HTMLButtonElement>("mode-panels"),
  viewControls = $("view-controls"),
  readingPosition = $("reading-position"),
  turnControls = $("turn-controls"),
  zoomControls = $("zoom-controls"),
  readerFooter = $("reader-footer"),
  readerFooterEl = $("reader").querySelector("footer")!,
  resumeHint = $("resume-hint"),
  panelCount = $("panel-count"),
  panelStatusSr = $("panel-status-sr"),
  pageLoadingBadge = $("page-loading"),
  endOfBook = $("end-of-book");

let page = $<HTMLImageElement>("page");
let active: Book | undefined,
  comic: Awaited<ReturnType<typeof openComic>> | undefined,
  zoom = 1,
  loading = false;
let closing = false;
let returnAfterLoad = false;
let libraryScroll = 0;
let positionSaved = Promise.resolve();
let guided = false;
let fillActive = false;
let panels: Panel[] = [];
let panelIndex = 0;
let scanning = false;
let panelWorker: Worker | undefined;
let scanFrame = 0;
let scanId = 0;
let loadingTimer = 0;
let pushedHistory = false;
let closingFromPopstate = false;

const mobileToolbarMedia = window.matchMedia(
  "(max-width: 600px), (max-width: 900px) and (max-height: 500px) and (pointer: coarse)",
);
const reducedReaderMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let readerFitAnimation: Animation | undefined;
reducedReaderMotion.addEventListener("change", () => {
  if (reducedReaderMotion.matches) readerFitAnimation?.cancel();
});
let mobileToolbar = mobileToolbarMedia.matches;
let lastPanelStatusSr = "";
let toolbarTimer = 0;
let scrubbingPage = false;

function showToolbar(immediate = false) {
  clearTimeout(toolbarTimer);
  setReaderBarsHidden(false, immediate);
  if (!mobileToolbar || !active || closing) return;
  toolbarTimer = window.setTimeout(() => {
    if (
      !scrubbingPage &&
      !readerFooterEl.querySelector(":focus-visible") &&
      !readerHeading.querySelector(":focus-visible") &&
      !document.querySelector("dialog[open]")
    )
      setReaderBarsHidden(true);
  }, 7000);
}

function setReaderBarsHidden(hidden: boolean, immediate = false) {
  const changed = readerFooterEl.inert !== hidden;
  const previous = changed && mobileToolbar && !immediate &&
    !reducedReaderMotion.matches && zoom === 1 && page.naturalWidth
    ? frame.getBoundingClientRect()
    : undefined;
  reader.toggleAttribute("data-bars-instant", immediate);
  reader.toggleAttribute("data-bars-hidden", hidden);
  readerHeading.inert = readerFooterEl.inert = hidden;
  if (!changed) return;

  readerFitAnimation?.cancel();
  resize();
  if (!previous?.width) return;
  const fitted = frame.getBoundingClientRect();
  if (!fitted.width) return;
  const x = previous.left - fitted.left;
  const y = previous.top - fitted.top;
  const scale = previous.width / fitted.width;
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(scale - 1) < 0.001)
    return;
  const animation = frame.animate(
    [
      { transform: `translate(${x}px, ${y}px) scale(${scale})` },
      { transform: "none" },
    ],
    { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );
  readerFitAnimation = animation;
  reader.setAttribute("data-reframing", "");
  const finish = () => {
    if (readerFitAnimation !== animation) return;
    readerFitAnimation = undefined;
    reader.removeAttribute("data-reframing");
  };
  void animation.finished.then(finish, finish);
}

function toggleToolbar(immediate = false) {
  if (!mobileToolbar || !active || closing) return;
  if (readerFooterEl.inert) {
    showToolbar(immediate);
  } else {
      const focused = document.activeElement;
    if (focused instanceof HTMLElement && (readerFooterEl.contains(focused) || readerHeading.contains(focused)))
      focused.blur();
    setReaderBarsHidden(true, immediate);
    clearTimeout(toolbarTimer);
  }
}

function syncPanelStatusLive() {
  const next =
    active && guided && mobileToolbar
      ? (panelCount.textContent ?? "")
      : "";
  if (next === lastPanelStatusSr) return;
  lastPanelStatusSr = next;
  panelStatusSr.textContent = next;
}

function syncToolbarLayout() {
  mobileToolbar = mobileToolbarMedia.matches;
  scrubbingPage = false;
  if (mobileToolbar) {
    turnControls.insertBefore(readingPosition, $("next"));
  } else {
    viewControls.appendChild(readingPosition);
  }
  range.disabled = mobileToolbar;
  syncPanelStatusLive();
  showToolbar();
}

mobileToolbarMedia.addEventListener("change", syncToolbarLayout);
syncToolbarLayout();

readerFooterEl.addEventListener("click", () => {
  if (!readerFooterEl.inert) showToolbar();
});
for (const bar of [readerHeading, readerFooterEl]) {
  bar.addEventListener("focusout", () => {
    if (!readerFooterEl.inert) showToolbar();
  });
}
document.addEventListener("close", () => {
  if (!readerFooterEl.inert) showToolbar();
}, true);
type PanelScan = {
  layout: PanelLayout | null;
  source: "yolo" | "gutters" | "page";
};
let currentPanelScan: PanelScan | undefined;
type ReaderPage = {
  image: HTMLImageElement;
  index: number;
  fromEnd: boolean;
  revealBars?: boolean;
};
let pendingPage: ReaderPage | undefined;
type PausedGuide = { scan: PanelScan; index: number };
let pausedGuide: PausedGuide | undefined;
// Session-only cache for this detector build. Store coordinates, never rasters.
const panelCache = new Map<string, PanelScan>();

async function read(book: Book, checkDrive = true) {
  if (busy) return;
  busy = true;
  setOpeningVisual(book);
  status(`Opening ${book.title}…`, { persistent: true });
  try {
    if (checkDrive) book = await resumeFromDrive(book);
    const file = await getFile(book.id);
    comic = await openComic(file);
    active = book;
    guided = getSavedMode(book.id) === "panels";
    document.title = book.title + " · Folio";
    $("book-info").textContent = book.title;
    $("book-info").title = book.title;
    $("book-info").setAttribute("aria-label", "Book details for " + book.title);
    libraryScroll = window.scrollY;
    $("library").hidden = true;
    $("reader").hidden = false;
    syncSystemBars(true);
    setOpeningVisual(undefined);
    hideNotice();
    if (history.state?.folioReader !== book.id) {
      history.pushState({ folioReader: book.id }, "");
      pushedHistory = true;
    }
    $("back").focus({ preventScroll: true });
    await show(book.index);
  } catch (e) {
    setOpeningVisual(undefined);
    busy = false;
    error(e, {
      label: "Retry",
      action: () => void read(book, checkDrive),
    });
  }
}

window.addEventListener("popstate", () => {
  if (active && !closing && history.state?.folioReader !== active.id) {
    closingFromPopstate = true;
    pushedHistory = false;
    void closeReader();
  }
});

function controls() {
  if (!active) return;
  const { index, count, rtl } = active;
  range.max = jump.max = readerScrub.max = String(count);
  readerScrub.disabled = count < 2 || loading || scanning;
  if (!scrubbingPage && !loading && !scanning)
    readerScrub.value = String(index + 1);
  if (!pageJump.open) range.value = jump.value = String(index + 1);
  $("total").textContent = "/ " + count;
  const position = `Page ${index + 1} / ${count}`;
  if ($("page-count").textContent !== position)
    $("page-count").textContent = position;
  const compactPosition = `${scrubbingPage ? readerScrub.value : index + 1}/${count}`;
  if ($("page-count-compact").textContent !== compactPosition)
    $("page-count-compact").textContent = compactPosition;
  pagePicker.setAttribute("aria-label", `${position}. Go to page`);
  pagePicker.setAttribute("aria-disabled", String(loading));
  $("direction-label").textContent = rtl ? "Right to left" : "Left to right";
  $("direction").dataset.rtl = String(rtl);
  $("direction").setAttribute(
    "aria-label",
    rtl
      ? "Right to left. Switch to left to right"
      : "Left to right. Switch to right to left",
  );
  $("direction").title = rtl
    ? "Right to left. Change to left to right"
    : "Left to right. Change to right to left";
  turnControls.dir = range.dir = readerScrub.dir = rtl ? "rtl" : "ltr";

  modePageBtn.setAttribute("aria-pressed", String(!guided));
  modePanelsBtn.setAttribute("aria-pressed", String(guided));
  modePageBtn.disabled = loading;
  modePanelsBtn.disabled = loading;

  for (const id of ["plus", "minus", "fit"])
    $(id).setAttribute("aria-disabled", String(loading || scanning));
  stage.dataset.loading = String(loading);
  stage.setAttribute("aria-busy", String(loading));

  panelCount.hidden = !guided;
  resumeHint.hidden = !guided;
  const summary = scanning
    ? "Finding panels…"
    : panels.length
      ? `Panel ${panelIndex + 1} / ${panels.length}`
      : "No clear panels · full page";
  const summaryTitle = scanning
    ? "Scanning this page for panels. Choose Page to return to full page anytime."
    : panels.length
      ? "Resume saves your page, not panel."
      : "No clear panels on this page. Showing full page; other pages still use Panels mode.";
  if (panelCount.textContent !== summary) panelCount.textContent = summary;
  panelCount.title = summaryTitle;
  syncPanelStatusLive();

  const atEnd =
    !loading &&
    !scanning &&
    index === count - 1 &&
    (panels.length === 0 || panelIndex === panels.length - 1);
  endOfBook.hidden = !atEnd;

  for (const [id, delta] of [
    ["prev", -1],
    ["next", 1],
  ] as const) {
    const button = $<HTMLButtonElement>(id);
    button.title =
      (delta === 1 ? "Next" : "Previous") +
      (rtl ? " · Right to left" : " · Left to right");
    const step = panelIndex + delta;
    const hasPanel = step >= 0 && step < panels.length;
    button.setAttribute(
      "aria-disabled",
      String(
        loading ||
          scanning ||
          (!hasPanel && (delta === 1 ? index === count - 1 : index === 0)),
      ),
    );
    button.setAttribute(
      "aria-label",
      `${delta === 1 ? "Next" : "Previous"} ${hasPanel ? "panel" : "page"}`,
    );
  }
}

function resize(value: number | "fill" = fillActive ? "fill" : zoom) {
  if (!page.naturalWidth) return;
  const panel = panels[panelIndex];
  const { left, top, right, bottom } = panel ?? {
    left: 0,
    top: 0,
    right: 1,
    bottom: 1,
  };
  const width = page.naturalWidth * (right - left);
  const height = page.naturalHeight * (bottom - top);
  const inset = panel ? 16 : 0;
  const fit = Math.min(
    Math.max(1, stage.offsetWidth - inset) / width,
    Math.max(1, stage.offsetHeight - inset) / height,
  );
  fillActive = value === "fill";
  if (value === "fill") {
    const cover = Math.max(stage.clientWidth / width, stage.clientHeight / height);
    zoom = Math.max(1, cover / fit);
  } else {
    // Fill can exceed the manual zoom limit for especially wide or tall panels.
    zoom = value < 1.01 ? 1 : Math.min(Math.max(5, zoom), value);
  }
  stage.classList.toggle("zoomed", zoom > 1);
  stage.setAttribute(
    "aria-label",
    zoom > 1
      ? `Comic page view, zoomed to ${Math.round(zoom * 100)} percent. Use arrow keys to pan, Page Up and Page Down to turn pages, or 0 to fit.`
      : "Comic page view",
  );
  const canFill = !fillActive && zoom === 1;
  $("fit").textContent = canFill ? "Fill" : "Fit";
  $("fit").setAttribute(
    "aria-label",
    canFill ? "Fill reading area" : "Fit to view",
  );
  // Keep the controls within the bottom gutter at fit, including the phone safe area.
  // Use the fitted size so zooming in leaves the reset control available.
  const showStandaloneZoom =
    mobileToolbar && readerFooterEl.inert && guided && panel &&
    (stage.offsetHeight - height * fit) / 2 >= 88;
  const zoomParent = showStandaloneZoom ? reader : readerFooter;
  if (zoomControls.parentElement !== zoomParent) zoomParent.append(zoomControls);
  const scale = fit * zoom;
  frame.style.width = width * scale + "px";
  frame.style.height = height * scale + "px";
  page.style.width = page.naturalWidth * scale + "px";
  page.style.height = page.naturalHeight * scale + "px";
  page.style.left = -left * page.naturalWidth * scale + "px";
  page.style.top = -top * page.naturalHeight * scale + "px";
}

type Point = { x: number; y: number };

function setZoom(value: number | "fill", at?: Point, previous = at) {
  if (!active || closing || loading || scanning || !page.naturalWidth) return;
  readerFitAnimation?.cancel();
  const prevZoom = zoom;
  const bounds = stage.getBoundingClientRect();
  const center = {
    x: bounds.left + stage.clientWidth / 2,
    y: bounds.top + stage.clientHeight / 2,
  };
  const start = previous ?? center;
  const end = at ?? center;
  const size = frame.getBoundingClientRect();
  const x =
    (stage.scrollLeft + start.x - bounds.left - frame.offsetLeft) / size.width;
  const y =
    (stage.scrollTop + start.y - bounds.top - frame.offsetTop) / size.height;
  resize(value);
  if (zoom === 1) {
    stage.scrollTo(0, 0);
    if (prevZoom !== 1) announceReader("Zoom reset to fit.");
    return;
  }
  const scaled = frame.getBoundingClientRect();
  stage.scrollTo(
    value === "fill" && guided && panels[panelIndex]
      ? 0
      : frame.offsetLeft + scaled.width * x - (end.x - bounds.left),
    frame.offsetTop + scaled.height * y - (end.y - bounds.top),
  );
  if (Math.round(prevZoom * 100) !== Math.round(zoom * 100)) {
    announceReader(
      `Zoomed to ${Math.round(zoom * 100)} percent. Use arrow keys to pan or 0 to fit.`,
    );
  }
}

function cancelPanelScan() {
  cancelAnimationFrame(scanFrame);
  scanId++;
  scanning = false;
}

function present(target: ReaderPage, result?: PanelScan, resume?: PausedGuide) {
  cancelPanelScan();
  readerFitAnimation?.cancel();
  const pagePresented = target === pendingPage && !!active;
  if (target === pendingPage && active) {
    pendingPage = undefined;
    if (page.src) URL.revokeObjectURL(page.src);
    target.image.id = "page";
    target.image.draggable = false;
    target.image.alt = "Page " + (target.index + 1);
    page.replaceWith(target.image);
    page = target.image;
    const changedPage = active.index !== target.index;
    active.index = target.index;
    save(changedPage);
  }
  currentPanelScan = result;
  if (result) stage.dataset.panelSource = result.source;
  else delete stage.dataset.panelSource;
  panels = orderPanels(result?.layout ?? null, !!active?.rtl);
  panelIndex = panels.length
    ? (resume?.index ?? (target.fromEnd ? panels.length - 1 : 0))
    : 0;
  resize(1);
  stage.scrollTo(0, 0);
  controls();
  if (pagePresented && target.revealBars !== false) showToolbar();
}

function scanPanels(target: ReaderPage, resume?: PausedGuide) {
  if (!active) return;
  cancelPanelScan();
  const key = `${active.id}:${target.index}`;
  const id = scanId;
  const display = (result: PanelScan) => present(target, result, resume);
  const fullPage: PanelScan = { layout: null, source: "page" };
  const cached = resume?.scan ?? panelCache.get(key);
  if (cached !== undefined) {
    display(cached);
    return;
  }

  scanning = true;
  scanFrame = requestAnimationFrame(() => {
    const canvas = document.createElement("canvas");
    const { image: source } = target;
    try {
      const factor = Math.min(
        1,
        PANEL_SAMPLE_SIDE / Math.max(source.naturalWidth, source.naturalHeight),
      );
      canvas.width = Math.max(1, Math.round(source.naturalWidth * factor));
      canvas.height = Math.max(1, Math.round(source.naturalHeight * factor));
      const context = canvas.getContext("2d");
      if (!context) {
        display(fullPage);
        return;
      }
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const worker = (panelWorker ??= new Worker(
        new URL("./panel-worker.ts", import.meta.url),
        { type: "module" },
      ));
      worker.onmessage = ({
        data,
      }: MessageEvent<PanelScan & { id: number; cacheable: boolean }>) => {
        if (data.id !== id || id !== scanId) return;
        if (data.cacheable) {
          if (panelCache.size >= 96)
            panelCache.delete(panelCache.keys().next().value!);
          panelCache.set(key, data);
        }
        display(data);
      };
      worker.onerror = worker.onmessageerror = () => {
        worker.terminate();
        panelWorker = undefined;
        if (id === scanId) display(fullPage);
      };
      worker.postMessage({ id, image }, [image.data.buffer]);
    } catch {
      display(fullPage);
    } finally {
      canvas.width = canvas.height = 0;
    }
  });
}

function save(changedPage = false) {
  if (active) {
    active.updated = Date.now();
    const snapshot = { ...active };
    positionSaved = positionSaved
      .then(() => saveBook(snapshot))
      .then(() => {
        schedule();
        if (changedPage) recordDrivePosition(snapshot);
      })
      .catch(error);
  }
}

function discardPendingPage() {
  cancelPanelScan();
  if (pendingPage) URL.revokeObjectURL(pendingPage.image.src);
  pendingPage = undefined;
}

async function show(
  index: number,
  { fromEnd = false, revealBars = true } = {},
) {
  if (
    !active ||
    !comic ||
    loading ||
    closing ||
    index < 0 ||
    index >= active.count
  )
    return;
  discardPendingPage();
  loading = true;
  clearTimeout(loadingTimer);
  loadingTimer = window.setTimeout(() => {
    if (loading) pageLoadingBadge.hidden = false;
  }, 180);
  controls();
  let url = "";
  try {
    url = URL.createObjectURL(
      await comic.page(
        index,
        Math.min(2500, Math.max(1500, stage.clientWidth * devicePixelRatio)),
      ),
    );
    const probe = new Image();
    probe.src = url;
    await probe.decode();
    pausedGuide = undefined;
    const target = (pendingPage = { image: probe, index, fromEnd, revealBars });
    if (guided) scanPanels(target);
    else present(target);
  } catch (e) {
    if (url) URL.revokeObjectURL(url);
    const book = active;
    const opened = page.hasAttribute("src");
    error(e, {
      label: "Retry",
      action: () => {
        if (active === book) void show(index, { fromEnd, revealBars });
        else if (!active) void read(book);
      },
    });
    if (!opened) returnAfterLoad = true;
  } finally {
    loading = false;
    clearTimeout(loadingTimer);
    pageLoadingBadge.hidden = true;
    controls();
    if (returnAfterLoad) {
      returnAfterLoad = false;
      await closeReader();
    }
  }
}

async function closeReader() {
  if (!active || closing) return;
  if (loading) {
    returnAfterLoad = true;
    return;
  }
  closing = true;
  scrubbingPage = false;
  clearTimeout(toolbarTimer);
  const shouldGoBack = pushedHistory && !closingFromPopstate;
  pushedHistory = false;
  closingFromPopstate = false;
  const bookId = active.id;
  guided = false;
  pausedGuide = undefined;
  discardPendingPage();
  currentPanelScan = undefined;
  panels = [];
  panelIndex = 0;
  clearTimeout(loadingTimer);
  pageLoadingBadge.hidden = true;
  endOfBook.hidden = true;
  panelWorker?.terminate();
  panelWorker = undefined;
  if (page.src) URL.revokeObjectURL(page.src);
  page.removeAttribute("src");
  page.alt = "";

  try {
    await positionSaved;
    await comic?.close();
    await refresh();
  } catch (e) {
    error(e);
  } finally {
    active = undefined;
    comic = undefined;
    closing = false;
    busy = false;
    $("reader").hidden = true;
    syncSystemBars(false);
    document.title = libraryTitle;
    $("library").hidden = false;
    window.scrollTo(0, libraryScroll);
    cardMap.get(bookId)?.openBtn.focus({ preventScroll: true });
    if (shouldGoBack) {
      history.back();
    }
    void syncPages();
    void flushDrivePositions();
  }
}

$("back").onclick = () => void closeReader();
$("end-back").onclick = () => void closeReader();

$("book-info").onclick = () => {
  if (active)
    promptUser(
      active.title,
      formatBookMeta(active) +
        "\n" +
        (active.rtl ? "Right to left" : "Left to right") +
        " · " +
        (guided ? "Panels" : "Page"),
    );
};

$("reader-help").onclick = () => {
  promptUser(
    "Reader help and shortcuts",
    "Turn pages or panels\nSwipe, press an arrow key or use the two arrows below the page. Press D or select the reading direction button to reverse reading order. Select the title to see book details." +
      (mobileToolbar ? "\n\nTap to read\nTap either side of the comic to turn a page without opening the bars. Tap the center, or focus the comic and press Enter, to toggle the bars. Use the slider below the page number to jump to a page." : "") +
      "\n\nJump to a page\nSelect the page number or press G.\n\nZoom and pan\nPinch or press + and −. Drag or use the arrow keys to pan. Press Page Up or Page Down to turn pages while zoomed. Fit or 0 resets zoom.\n\nRead panels\nPress P to switch between Page and Panels. Panels scans the page and frames each panel. When detection is uncertain, the full page stays visible. Each book remembers its mode and resumes at the start of the saved page.\n\nReturn to the library\nUse Back. Escape leaves Panels first, then closes the reader.",
    undefined,
    { sections: true },
  );
};

$("direction").onclick = () => {
  if (active && !closing) {
    active.rtl = !active.rtl;
    pausedGuide = undefined;
    const scan = currentPanelScan;
    if (scan?.layout && panels.length) {
      const current = panels[panelIndex];
      panels = orderPanels(scan.layout, active.rtl);
      panelIndex = panels.indexOf(current);
    }
    controls();
    save();
    announceReader(
      active.rtl
        ? "Reading direction: right to left."
        : "Reading direction: left to right.",
    );
  }
};

function setMode(nextGuided: boolean) {
  if (!active || loading || closing || guided === nextGuided) return;
  const target = pendingPage ?? {
    image: page,
    index: active.index,
    fromEnd: false,
  };
  guided = nextGuided;
  setSavedMode(active.id, guided ? "panels" : "page");
  if (guided) {
    announceReader("Panels mode. Resume saves your page, not panel.");
    scanPanels(target, pausedGuide);
    pausedGuide = undefined;
  } else {
    pausedGuide =
      !pendingPage && currentPanelScan
        ? { scan: currentPanelScan, index: panelIndex }
        : undefined;
    panelWorker?.terminate();
    panelWorker = undefined;
    present(target);
    announceReader("Full page mode.");
  }
  controls();
}

modePageBtn.onclick = () => setMode(false);
modePanelsBtn.onclick = () => setMode(true);
$("plus").onclick = () => setZoom(zoom + 0.5);
$("minus").onclick = () => setZoom(zoom - 0.5);
$("fit").onclick = () => setZoom(!fillActive && zoom === 1 ? "fill" : 1);
new ResizeObserver(() => resize()).observe(stage);

pagePicker.onclick = () => {
  if (active && !loading && !closing) {
    range.value = jump.value = String(active.index + 1);
    pageJump.showModal();
  }
};
readerScrub.onpointerdown = () => {
  scrubbingPage = true;
  showToolbar();
};
readerScrub.oninput = () => {
  if (!active) return;
  scrubbingPage = true;
  $("page-count-compact").textContent = `${readerScrub.value}/${active.count}`;
};
readerScrub.onchange = () => {
  const index = readerScrub.valueAsNumber - 1;
  scrubbingPage = false;
  showToolbar();
  if (active && index !== active.index) void show(index);
  else controls();
};
readerScrub.onpointerup = () => {
  scrubbingPage = false;
  showToolbar();
};
readerScrub.onpointercancel = readerScrub.onblur = () => {
  if (!scrubbingPage) return;
  scrubbingPage = false;
  controls();
  showToolbar();
};
range.oninput = () => (jump.value = range.value);
jump.oninput = () => {
  if (jump.validity.valid) range.value = jump.value;
};
$("cancel-jump").onclick = () => pageJump.close();
$<HTMLFormElement>("page-jump-form").onsubmit = (event) => {
  event.preventDefault();
  const index = jump.valueAsNumber - 1;
  pageJump.close();
  if (active && index !== active.index) void show(index);
};

function turn(delta: number, revealBars = true) {
  if (!active || loading || scanning || closing) return;
  const step = panelIndex + delta;
  if (step >= 0 && step < panels.length) {
    readerFitAnimation?.cancel();
    panelIndex = step;
    resize(1);
    stage.scrollTo(0, 0);
    controls();
  } else {
    void show(active.index + delta, { fromEnd: delta < 0, revealBars });
  }
}

$("prev").onclick = () => turn(-1);
$("next").onclick = () => turn(1);

window.onkeydown = (e) => {
  if (
    !active ||
    closing ||
    e.defaultPrevented ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLTextAreaElement ||
    e.target instanceof HTMLSelectElement ||
    document.querySelector("dialog[open]")
  )
    return;

  if (mobileToolbar && e.target === stage && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    if (!e.repeat) toggleToolbar(true);
    return;
  }

  if (e.key === "Escape") {
    if (guided && !loading) setMode(false);
    else void closeReader();
    return;
  }

  if (
    !e.repeat &&
    e.key.toLowerCase() === "d"
  ) {
    e.preventDefault();
    $("direction").click();
    return;
  }
  if (e.key.toLowerCase() === "p" && !e.repeat) {
    e.preventDefault();
    setMode(!guided);
    return;
  }
  if (e.key === "g" || e.key === "G") {
    if (!loading) {
      e.preventDefault();
          range.value = jump.value = String(active.index + 1);
      pageJump.showModal();
    }
    return;
  }

  if (e.key === "PageDown" || e.key === "PageUp") {
    e.preventDefault();
    turn(e.key === "PageDown" ? 1 : -1);
    return;
  }

  const panStep = 120;
  const canScroll =
    zoom > 1 &&
    (stage.scrollWidth > stage.clientWidth + 1 ||
      stage.scrollHeight > stage.clientHeight + 1);

  if (
    canScroll &&
    (e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown")
  ) {
    e.preventDefault();
    const dx =
      e.key === "ArrowLeft" ? -panStep : e.key === "ArrowRight" ? panStep : 0;
    const dy =
      e.key === "ArrowUp" ? -panStep : e.key === "ArrowDown" ? panStep : 0;
    stage.scrollBy(dx, dy);
    return;
  }

  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    turn((e.key === "ArrowRight") !== active.rtl ? 1 : -1);
  } else if (["+", "-", "0", "="].includes(e.key)) {
    e.preventDefault();
    setZoom(e.key === "0" ? 1 : zoom + (e.key === "-" ? -0.5 : 0.5));
  }
};

function pan(current: Point, previous: Point) {
  stage.scrollBy(previous.x - current.x, previous.y - current.y);
}

const point = (event: { clientX: number; clientY: number }): Point => ({
  x: event.clientX,
  y: event.clientY,
});

function pinchPosition(touches: TouchList) {
  const [a, b] = [point(touches[0]), point(touches[1])];
  return {
    distance: Math.hypot(a.x - b.x, a.y - b.y),
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  };
}

let swipeStart: Touch | undefined;
let tapStart: Touch | undefined;
let lastFinger: Point | undefined;
let pinch: (ReturnType<typeof pinchPosition> & { value: number }) | undefined;

stage.addEventListener(
  "touchstart",
  (event) => {
    event.preventDefault();
    tapStart = event.touches.length === 1 ? event.touches[0] : undefined;
    swipeStart =
      zoom === 1 && event.touches.length === 1 ? event.touches[0] : undefined;
    lastFinger =
      event.touches.length === 1 ? point(event.touches[0]) : undefined;
    pinch =
      event.touches.length === 2
        ? { ...pinchPosition(event.touches), value: zoom }
        : undefined;
  },
  { passive: false },
);

stage.addEventListener(
  "touchmove",
  (event) => {
    event.preventDefault();
    if (tapStart && (event.touches.length !== 1 ||
        Math.hypot(event.touches[0].clientX - tapStart.clientX,
          event.touches[0].clientY - tapStart.clientY) >= 10))
      tapStart = undefined;
    if (event.touches.length === 2) {
      const next = pinchPosition(event.touches);
      const value =
        pinch && pinch.distance > 0 && next.distance > 0
          ? Math.max(
              1,
              Math.min(5, (pinch.value * next.distance) / pinch.distance),
            )
          : zoom;
      if (pinch) setZoom(value, next.center, pinch.center);
      pinch = { ...next, value };
      swipeStart = lastFinger = undefined;
    } else if (event.touches.length === 1) {
      const finger = point(event.touches[0]);
      if (zoom > 1 && lastFinger) pan(finger, lastFinger);
      lastFinger = finger;
    }
  },
  { passive: false },
);

stage.ontouchcancel = () => {
  tapStart = swipeStart = lastFinger = pinch = undefined;
};

function tapComic(clientX: number) {
  if (!mobileToolbar || !active || closing) return;
  const { left, width } = stage.getBoundingClientRect();
  const position = (clientX - left) / width;
  if (position >= 0.25 && position <= 0.75) {
    toggleToolbar();
    return;
  }
  const delta = (position > 0.75) !== active.rtl ? 1 : -1;
  turn(delta, false);
}

stage.ontouchend = (event) => {
  const start = swipeStart;
  const tap = tapStart;
  tapStart = undefined;
  swipeStart = pinch = undefined;
  lastFinger = event.touches.length === 1 ? point(event.touches[0]) : undefined;
  const end = event.changedTouches[0];
  if (tap && !event.touches.length && end?.identifier === tap.identifier &&
      Math.hypot(end.clientX - tap.clientX, end.clientY - tap.clientY) < 10) {
    tapComic(end.clientX);
    return;
  }
  if (
    !active ||
    !start ||
    zoom !== 1 ||
    event.touches.length ||
    end?.identifier !== start.identifier
  )
    return;
  const dx = end.clientX - start.clientX;
  const dy = end.clientY - start.clientY;
  if (Math.abs(dx) > Math.max(60, 1.25 * Math.abs(dy)))
    turn(dx < 0 !== active.rtl ? 1 : -1);
};

stage.addEventListener("click", (event) => {
  if (zoom !== 1) return;
  if (event.detail === 0) toggleToolbar();
  else tapComic(event.clientX);
});

let mouseDrag: { id: number; last: Point } | undefined;
stage.onpointerdown = (event) => {
  if (zoom === 1 || event.pointerType !== "mouse" || event.button !== 0) return;
  mouseDrag = { id: event.pointerId, last: point(event) };
  stage.setPointerCapture(event.pointerId);
  stage.classList.add("dragging");
};

stage.onpointermove = (event) => {
  if (mouseDrag?.id !== event.pointerId) return;
  const next = point(event);
  pan(next, mouseDrag.last);
  mouseDrag.last = next;
};

window.addEventListener("blur", () => {
  if (mouseDrag && stage.hasPointerCapture(mouseDrag.id))
    stage.releasePointerCapture(mouseDrag.id);
  mouseDrag = undefined;
  stage.classList.remove("dragging");
});

stage.onlostpointercapture = () => {
  mouseDrag = undefined;
  stage.classList.remove("dragging");
};

stage.addEventListener(
  "wheel",
  (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(zoom * Math.exp(-event.deltaY * 0.01), point(event));
  },
  { passive: false },
);

// Safari can send trackpad pinch as gesture events instead of a wheel event.
let gestureZoom = 1;
stage.addEventListener("gesturestart", (event) => {
  event.preventDefault();
  gestureZoom = zoom;
});

stage.addEventListener("gesturechange", (event) => {
  event.preventDefault();
  if (pinch) return;
  const gesture = event as Event & {
    scale: number;
    clientX: number;
    clientY: number;
  };
  if (Number.isFinite(gesture.scale)) {
    const center =
      Number.isFinite(gesture.clientX) && Number.isFinite(gesture.clientY)
        ? point(gesture)
        : undefined;
    setZoom(gestureZoom * gesture.scale, center);
  }
});

function syncSystemBars(readerOpen: boolean) {
  if (!isAndroidApp) return;
  void SystemBars.setStyle({
    style: readerOpen ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
  }).catch(() => {});
}
function topDialog(): HTMLDialogElement | undefined {
  const focused =
    document.activeElement?.closest<HTMLDialogElement>("dialog[open]");
  if (focused) return focused;
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return open[open.length - 1];
}
initPair(refresh);
initProgress(refresh, () => active);
if (isAndroidApp) {
  syncSystemBars(false);
  void App.addListener("backButton", ({ canGoBack }) => {
    const open = topDialog();
    if (open) {
      open.close();
      return;
    }
    if (active || !$("reader").hidden) {
      void closeReader();
      return;
    }
    if (canGoBack) window.history.back();
    else void App.minimizeApp();
  }).catch(() => {});
}

if (isAndroidApp) $("drive-open").hidden = true;
else initDrive(refresh, read, () => busy);

import "./style.css";
import { initPair, announce } from "./pair";
import { initProgress, schedule, syncPages } from "./progress";
import { flushDrivePositions, initDrive, recordDrivePosition, resumeFromDrive } from "./drive";
import { App } from "@capacitor/app";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { isAndroidApp } from "./platform";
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
const buildVersion = "0.4.4";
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
const dialog = document.querySelector("dialog")!;
function promptUser(title: string, message: string, action?: () => void) {
  $("heading").textContent = title;
  $("message").textContent = message;
  $("cancel").hidden = !action;
  $("ok").textContent = action ? "Remove" : "Got it";
  $("cancel").onclick = () => dialog.close();
  $("ok").onclick = () => {
    dialog.close();
    action?.();
  };
  dialog.showModal();
}
$("help").onclick = () =>
  promptUser(
    "Reading offline",
    isAndroidApp
      ? "Folio is ready to read offline. Import comics from Files and keep your originals. Use Pair devices for direct file transfer and encrypted progress sync."
      : "On iPhone, open this site in Safari and use Share → Add to Home Screen. Launch it there before importing. Wait for offline setup to finish. Keep the originals in case the browser clears its storage. Use Pair devices for direct file transfer and encrypted progress sync.",
  );
const notice = $("notice");
let timer = 0;
function status(message = "", cancel?: () => void) {
  clearTimeout(timer);
  notice.hidden = !message;
  notice.querySelector("span")!.textContent = message;
  $("stop").hidden = !cancel;
  $("stop").onclick = cancel ?? null;
  if (!cancel) timer = window.setTimeout(() => (notice.hidden = true), 5500);
}
function error(e: unknown) {
  console.error(e);
  status(e instanceof Error ? e.message : String(e));
}
$("build").textContent = compatibilityMode
  ? `Folio ${buildVersion} · Compatibility mode`
  : `Folio ${buildVersion}`;
if (isAndroidApp) {
  $("offline").textContent = "Reader ready offline";
} else if (import.meta.env.PROD && "serviceWorker" in navigator) {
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
      $("offline").textContent = "Reader ready offline";
    })
    .catch(() => ($("offline").textContent = "Offline setup unavailable"));
}
const covers: string[] = [];
let busy = false;
async function refresh() {
  const books = await listBooks();
  covers.splice(0).forEach((url) => URL.revokeObjectURL(url));
  $("empty").hidden = !!books.length;
  $("shelf").replaceChildren();
  for (const book of books.sort((a, b) => b.updated - a.updated)) {
    const card = document.createElement("article");
    card.innerHTML =
      '<button><img alt=""><b></b><span></span></button><button aria-label="Remove book"><i data-lucide="trash-2"></i></button>';
    const url = URL.createObjectURL(book.cover);
    covers.push(url);
    card.querySelector("img")!.src = url;
    card.querySelector("b")!.textContent = book.title;
    card.querySelector("span")!.textContent =
      book.format + " · " + (book.index + 1) + " / " + book.count;
    const [open, remove] = card.querySelectorAll("button");
    open.dataset.book = book.id;
    open.onclick = () => read(book);
    remove.onclick = () => {
      if (!busy)
        promptUser(
          "Remove book?",
          book.title +
            " and its local progress will be removed from this device.",
          () => removeBook(book.id).then(refresh).catch(error),
        );
    };
    $("shelf").append(card);
  }
  icons();
}
refresh().catch(error);
const files = $<HTMLInputElement>("files");
$("add").onclick = () => {
  if (!busy) files.click();
};
files.onchange = () => {
  const queue = Array.from(files.files ?? []);
  files.value = "";
  add(queue);
};
window.ondragover = (e) => e.preventDefault();
window.ondrop = (e) => {
  e.preventDefault();
  if (e.dataTransfer) add(Array.from(e.dataTransfer.files));
};
async function add(queue: File[]) {
  if (busy || !queue.length || !$("reader").hidden || $<HTMLDialogElement>("drive").open)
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
const stage = $("stage"),
  frame = $("frame"),
  range = $<HTMLInputElement>("range"),
  jump = $<HTMLInputElement>("jump"),
  pageJump = $<HTMLDialogElement>("page-jump"),
  pagePicker = $<HTMLButtonElement>("page-picker"),
  guide = $<HTMLButtonElement>("guide"),
  panelCount = $("panel-count");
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
let panels: Panel[] = [];
let panelIndex = 0;
let scanning = false;
let panelWorker: Worker | undefined;
let scanFrame = 0;
let scanId = 0;
type PanelScan = {
  layout: PanelLayout | null;
  source: "yolo" | "gutters" | "page";
};
let currentPanelScan: PanelScan | undefined;
type ReaderPage = { image: HTMLImageElement; index: number; fromEnd: boolean };
let pendingPage: ReaderPage | undefined;
type PausedGuide = { scan: PanelScan; index: number };
let pausedGuide: PausedGuide | undefined;
// Session-only cache for this detector build. Store coordinates, never rasters.
const panelCache = new Map<string, PanelScan>();

async function read(book: Book, checkDrive = true) {
  if (busy) return;
  busy = true;
  try {
    if (checkDrive) book = await resumeFromDrive(book);
    comic = await openComic(await getFile(book.id));
    active = book;
    $("title").textContent = book.title;
    $("title").title = book.title;
    libraryScroll = window.scrollY;
    $("library").hidden = true;
    $("reader").hidden = false;
    syncSystemBars(true);
    $("back").focus({ preventScroll: true });
    await show(book.index);
  } catch (e) {
    error(e);
    busy = false;
  }
}
function controls() {
  if (!active) return;
  const { index, count, rtl } = active;
  range.max = jump.max = String(count);
  if (!pageJump.open) range.value = jump.value = String(index + 1);
  $("total").textContent = "/ " + count;
  const position = `Page ${index + 1} / ${count}`;
  if ($("page-count").textContent !== position)
    $("page-count").textContent = position;
  pagePicker.setAttribute("aria-label", `${position}. Go to page`);
  pagePicker.setAttribute("aria-disabled", String(loading));
  $("direction").textContent = rtl ? "Right to left" : "Left to right";
  $("direction").title = rtl
    ? "Right to left. Change to left to right"
    : "Left to right. Change to right to left";
  $("turn-controls").dir = range.dir = rtl ? "rtl" : "ltr";
  guide.textContent = guided ? "Full page" : "Guided";
  guide.disabled = loading;
  for (const id of ["plus", "minus", "fit"])
    $(id).setAttribute("aria-disabled", String(loading || scanning));
  panelCount.hidden = !guided;
  const summary = scanning
    ? "Finding panels…"
    : panels.length
      ? `Panel ${panelIndex + 1} / ${panels.length}`
      : "No clear panels";
  if (panelCount.textContent !== summary) panelCount.textContent = summary;
  for (const [id, delta] of [
    ["prev", -1],
    ["next", 1],
  ] as const) {
    const button = $<HTMLButtonElement>(id);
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
function resize(value = zoom) {
  zoom = value < 1.01 ? 1 : Math.min(5, value);
  stage.classList.toggle("zoomed", zoom > 1);
  $("fit").textContent = zoom === 1 ? "Fit" : Math.round(100 * zoom) + "%";
  $("fit").setAttribute(
    "aria-label",
    zoom === 1 ? "Fit to view" : `${Math.round(zoom * 100)}%. Fit to view`,
  );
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
  const scale = fit * zoom;
  frame.style.width = width * scale + "px";
  frame.style.height = height * scale + "px";
  page.style.width = page.naturalWidth * scale + "px";
  page.style.height = page.naturalHeight * scale + "px";
  page.style.left = -left * page.naturalWidth * scale + "px";
  page.style.top = -top * page.naturalHeight * scale + "px";
}

type Point = { x: number; y: number };

function setZoom(value: number, at?: Point, previous = at) {
  if (!active || closing || loading || scanning || !page.naturalWidth) return;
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
    return;
  }
  const scaled = frame.getBoundingClientRect();
  stage.scrollTo(
    frame.offsetLeft + scaled.width * x - (end.x - bounds.left),
    frame.offsetTop + scaled.height * y - (end.y - bounds.top),
  );
}

function cancelPanelScan() {
  cancelAnimationFrame(scanFrame);
  scanId++;
  scanning = false;
}

function present(target: ReaderPage, result?: PanelScan, resume?: PausedGuide) {
  cancelPanelScan();
  if (target === pendingPage && active) {
    pendingPage = undefined;
    if (page.src) URL.revokeObjectURL(page.src);
    target.image.id = "page";
    target.image.alt = "Page " + (target.index + 1);
    target.image.draggable = false;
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

async function show(index: number, fromEnd = false) {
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
    const target = (pendingPage = { image: probe, index, fromEnd });
    if (guided) scanPanels(target);
    else present(target);
  } catch (e) {
    if (url) URL.revokeObjectURL(url);
    error(e);
    if (!page.hasAttribute("src")) returnAfterLoad = true;
  } finally {
    loading = false;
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
  const bookId = active.id;
  guided = false;
  pausedGuide = undefined;
  discardPendingPage();
  currentPanelScan = undefined;
  panels = [];
  panelIndex = 0;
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
    $("library").hidden = false;
    syncSystemBars(false);
    window.scrollTo(0, libraryScroll);
    $("shelf")
      .querySelector<HTMLElement>(`[data-book="${CSS.escape(bookId)}"]`)
      ?.focus({ preventScroll: true });
    void syncPages();
    void flushDrivePositions();
  }
}
$("back").onclick = () => void closeReader();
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
  }
};
function toggleGuide() {
  if (!active || loading || closing) return;
  const target = pendingPage ?? {
    image: page,
    index: active.index,
    fromEnd: false,
  };
  guided = !guided;
  if (guided) {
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
  }
  controls();
}
guide.onclick = toggleGuide;
$("plus").onclick = () => setZoom(zoom + 0.5);
$("minus").onclick = () => setZoom(zoom - 0.5);
$("fit").onclick = () => setZoom(1);
new ResizeObserver(() => resize()).observe(stage);
pagePicker.onclick = () => {
  if (active && !loading && !closing) {
    range.value = jump.value = String(active.index + 1);
    pageJump.showModal();
  }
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
function turn(delta: number) {
  if (!active || loading || scanning || closing) return;
  const step = panelIndex + delta;
  if (step >= 0 && step < panels.length) {
    panelIndex = step;
    resize(1);
    stage.scrollTo(0, 0);
    controls();
  } else {
    void show(active.index + delta, delta < 0);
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
    document.querySelector("dialog[open]")
  )
    return;
  if (e.key === "Escape") {
    if (guided && !loading) toggleGuide();
    else void closeReader();
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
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
let lastFinger: Point | undefined;
let pinch: (ReturnType<typeof pinchPosition> & { value: number }) | undefined;
stage.addEventListener(
  "touchstart",
  (event) => {
    event.preventDefault();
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
  swipeStart = lastFinger = pinch = undefined;
};
stage.ontouchend = (event) => {
  const start = swipeStart;
  swipeStart = pinch = undefined;
  lastFinger = event.touches.length === 1 ? point(event.touches[0]) : undefined;
  const end = event.changedTouches[0];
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

import QRCode from "qrcode";
import jsQR from "jsqr";
import { digest, random, mailbox } from "./mailbox";
import { startTransfer } from "./transfer";
import { syncPages } from "./progress";
import { listBooks } from "./storage";
const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const panel = el<HTMLDialogElement>("pair"),
  camera = el<HTMLVideoElement>("camera");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
const plural = (count: number, word = "comic"): string =>
  `${count} ${count === 1 ? word : `${word}s`}`;
type Pair = { secret: string; host: boolean; manual?: boolean };
let saved: Pair | null = JSON.parse(
  localStorage.getItem("folio-pair") || "null",
);
let pc: RTCPeerConnection | undefined,
  transfer: ReturnType<typeof startTransfer> | undefined,
  epoch = 0,
  scanning = false,
  codeAbort: AbortController | undefined;
let refresh: () => Promise<void>;
export const paired = () => saved?.secret;
export const announce = () => transfer?.announce();
function report(message: string) {
  el("state").textContent = message;
  el("connection").hidden = !saved;
  el("connection").textContent = message;
}
function hideOptionalPanels() {
  const review = document.getElementById("pair-review");
  if (review) review.hidden = true;
  const unlinkConfirm = document.getElementById("pair-unlink-confirm");
  if (unlinkConfirm) unlinkConfirm.hidden = true;
  const cancelBtn = document.getElementById("pair-cancel");
  if (cancelBtn) cancelBtn.hidden = true;
}
function syncLabel(linked: boolean) {
  const button = el("sync");
  button.setAttribute("aria-label", linked ? "Device sync" : "Pair devices");
  button.textContent = linked ? "Sync" : "Pair";
  if (!linked) {
    const suffix = document.createElement("span");
    suffix.textContent = " devices";
    button.append(suffix);
  }
}
function reset() {
  epoch++;
  codeAbort?.abort();
  codeAbort = undefined;
  transfer?.close();
  transfer = undefined;
  pc?.close();
  pc = undefined;
  scanning = false;
  (camera.srcObject as MediaStream | null)
    ?.getTracks()
    .forEach((t) => t.stop());
  camera.srcObject = null;
  camera.hidden = true;
  hideOptionalPanels();
  el("setup").hidden = !!saved;
  el("invite").hidden = el("approve").hidden = true;
  el("unlink").hidden = el("retry").hidden = !saved;
  el("retry").textContent = saved ? "Sync now" : "Reconnect";
  syncLabel(!!saved);
  report(saved ? "Paired · Waiting for other device" : "");
}
async function waitForTransferReview(
  current: () => boolean,
  ch: RTCDataChannel,
  end: number,
): Promise<boolean> {
  const review = document.getElementById("pair-review");
  const meta = document.getElementById("pair-review-meta");
  const list = document.getElementById("pair-review-list");
  const startBtn = document.getElementById(
    "pair-start-sync",
  ) as HTMLButtonElement | null;
  const laterBtn = document.getElementById(
    "pair-later",
  ) as HTMLButtonElement | null;
  if (!review || !meta || !list || !startBtn || !laterBtn) return false;

  const books = await listBooks().catch(() => undefined);
  if (!books) return false;
  if (!current()) return false;

  const totalBytes = books.reduce((sum, book) => sum + book.size, 0);
  meta.textContent = books.length
    ? `Destination: Paired device. ${plural(books.length)} (${formatBytes(totalBytes)}) on this device will be offered to the other device. Missing comics from the other device will be copied here. Existing local copies stay available offline.`
    : "Destination: Paired device. No local comics yet. Any comics on the other device will be copied here after both devices start sync.";

  list.replaceChildren();
  for (const book of books) {
    const item = document.createElement("li");
    item.style.borderTop = "1px solid var(--border-subtle)";
    item.style.padding = "6px 0";
    item.style.fontSize = "14px";
    item.textContent = `${book.title} · ${book.format.toUpperCase()} · ${formatBytes(book.size)}`;
    list.append(item);
  }

  review.hidden = false;
  laterBtn.focus();
  report("Match confirmed on this device");

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (choice: boolean) => {
      if (settled) return;
      settled = true;
      review.hidden = true;
      startBtn.onclick = null;
      laterBtn.onclick = null;
      resolve(choice);
    };
    startBtn.onclick = () => finish(true);
    laterBtn.onclick = () => finish(false);

    const watch = async () => {
      while (!settled) {
        if (!current() || ch.readyState !== "open" || Date.now() >= end) {
          finish(false);
          return;
        }
        await delay(120);
      }
    };
    void watch();
  });
}
async function gather(
  peer: RTCPeerConnection,
  desc: RTCSessionDescriptionInit,
) {
  await peer.setLocalDescription(desc);
  for (let i = 0; i < 35 && peer.iceGatheringState !== "complete"; i++)
    await delay(100);
  return peer.localDescription!.sdp;
}
function connect(pair: Pair, code?: string) {
  reset();
  const run = epoch;
  el("setup").hidden = true;
  let initial = !saved;
  const end = Date.now() + 300000;
  if (initial && pair.host) {
    el("invite").hidden = false;
    el("qr").hidden = !!code;
    el("short-code").hidden = !code;
    el("short-code").textContent = code ?? "";
    el("invite-help").textContent = code
      ? "Enter this code on your other device within five minutes."
      : "Scan this QR with your other device within five minutes.";
    if (!code) {
      void QRCode.toCanvas(el<HTMLCanvasElement>("qr"), pair.secret, {
        width: 300,
        margin: 2,
      });
    }
  }
  const current = () => epoch === run;
  async function loop() {
    let lastOffer = "";
    while (current()) {
      if (initial && Date.now() > end) {
        reset();
        report("Pairing expired. Create a new code.");
        return;
      }
      if (!navigator.onLine || document.hidden) {
        await delay(1500);
        continue;
      }
      const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
      });
      pc = peer;
      try {
        report("Waiting for the other device…");
        let channel: RTCDataChannel | undefined;
        let offer = "",
          answer = "";
        peer.ondatachannel = (e) => {
          channel = e.channel;
        };
        if (pair.host) {
          channel = peer.createDataChannel("folio");
          offer = await gather(peer, await peer.createOffer());
          if (!current()) return;
          await mailbox(pair.secret, "signal", "offer", offer);
          const until = Date.now() + 35000;
          while (current() && Date.now() < until) {
            await delay(2400);
            const msg = (await mailbox(pair.secret, "signal", "answer")).value;
            if (!msg) continue;
            const data = JSON.parse(msg);
            if (data.id !== (await digest(offer))) continue;
            answer = data.answer;
            await peer.setRemoteDescription({ type: "answer", sdp: answer });
            break;
          }
        } else {
          while (current() && (!initial || Date.now() < end)) {
            offer = (await mailbox(pair.secret, "signal", "offer")).value;
            if (offer && offer !== lastOffer) break;
            await delay(3000);
          }
          if (!current() || !offer || offer === lastOffer) continue;
          lastOffer = offer;
          await peer.setRemoteDescription({ type: "offer", sdp: offer });
          answer = await gather(peer, await peer.createAnswer());
          if (!current()) return;
          await mailbox(
            pair.secret,
            "signal",
            "answer",
            JSON.stringify({ id: await digest(offer), answer }),
          );
        }
        if (!answer) continue;
        for (
          let i = 0;
          i < 150 && current() && channel?.readyState !== "open";
          i++
        )
          await delay(100);
        if (!current()) return;
        if (!channel || channel.readyState !== "open")
          throw Error("Connection failed");
        const ch = channel;
        if (initial) {
          const pin = (await digest(offer + answer)).slice(0, 6).toUpperCase();
          if (!current()) return;
          el("invite").hidden = true;
          report("Confirm only if both devices show " + pin);
          const approve = el<HTMLButtonElement>("approve");
          approve.hidden = false;
          approve.disabled = false;
          let mine = false,
            theirs = false;
          let progressSeed = pair.manual && pair.host ? random() : "";
          ch.onmessage = (e) => {
            if (pair.manual && !pair.host && typeof e.data === "string") {
              const approved = /^approved:([a-f0-9]{48})$/.exec(e.data);
              if (approved) {
                progressSeed = approved[1];
                theirs = true;
              }
            } else if (e.data === "approved") theirs = true;
          };
          approve.onclick = async () => {
            approve.disabled = true;
            approve.hidden = true;
            const consent = await waitForTransferReview(current, ch, end);
            if (!current()) return;
            if (!consent || ch.readyState !== "open") {
              reset();
              report(
                "Pairing stopped. Nothing was copied. Start again to try another device.",
              );
              return;
            }
            mine = true;
            ch.send(
              progressSeed && pair.host
                ? "approved:" + progressSeed
                : "approved",
            );
            report("Waiting for confirmation · " + pin);
          };
          while (
            current() &&
            (!mine || !theirs) &&
            ch.readyState === "open" &&
            Date.now() < end
          )
            await delay(80);
          if (!current()) return;
          if (!mine || !theirs) {
            reset();
            report("Pairing interrupted. Start again.");
            return;
          }
          const secret = await digest(
            (pair.manual ? progressSeed : pair.secret) + offer + answer,
          );
          if (!current()) return;
          saved = { secret, host: pair.host };
          localStorage.setItem("folio-pair", JSON.stringify(saved));
          pair = saved;
          initial = false;
          el("approve").hidden = true;
          el("retry").hidden = el("unlink").hidden = false;
          el("retry").textContent = "Sync now";
          syncLabel(true);
          ch.onmessage = null;
          void syncPages();
        }
        report("Connected · Checking library");
        transfer = startTransfer(
          ch,
          (m) => {
            if (current()) report(m);
          },
          async () => {
            await refresh();
            void syncPages();
          },
        );
        while (
          current() &&
          ch.readyState === "open" &&
          peer.connectionState !== "failed"
        )
          await delay(700);
      } catch {
        if (current())
          report(
            "Could not connect. Keep both devices open on the same Wi-Fi, or try Sync now. Retrying…",
          );
      } finally {
        if (current()) {
          transfer?.close();
          transfer = undefined;
          peer.close();
        }
      }
      await delay(3000);
    }
  }
  void loop().catch(() => {
    if (current()) report("Direct sync unavailable. Try reconnecting.");
  });
}
function ensurePairDom() {
  let cancelBtn = document.getElementById(
    "pair-cancel",
  ) as HTMLButtonElement | null;
  if (!cancelBtn) {
    cancelBtn = document.createElement("button");
    cancelBtn.id = "pair-cancel";
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.hidden = true;
    el("state").after(cancelBtn);
  }

  let review = document.getElementById("pair-review");
  if (!review) {
    review = document.createElement("div");
    review.id = "pair-review";
    review.hidden = true;
    review.style.marginTop = "12px";

    const title = document.createElement("h3");
    title.style.margin = "0 0 6px";
    title.style.fontSize = "16px";
    title.textContent = "Review library before copying";

    const meta = document.createElement("p");
    meta.id = "pair-review-meta";
    meta.style.fontSize = "14px";
    meta.style.margin = "0 0 8px";

    const list = document.createElement("ul");
    list.id = "pair-review-list";
    list.setAttribute("aria-label", "Comics to share");
    list.style.listStyle = "none";
    list.style.padding = "0";
    list.style.margin = "0 0 10px";
    list.style.maxHeight = "160px";
    list.style.overflow = "auto";

    const privacy = document.createElement("p");
    privacy.style.fontSize = "13px";
    privacy.style.margin = "0 0 10px";
    privacy.textContent =
      "Both devices must agree. Future imports copy automatically until you unpair. Only encrypted page positions stay on the sync service.";

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.flexWrap = "wrap";
    actions.style.gap = "8px";

    const startSync = document.createElement("button");
    startSync.id = "pair-start-sync";
    startSync.type = "button";
    startSync.className = "primary";
    startSync.textContent = "Copy library";

    const later = document.createElement("button");
    later.id = "pair-later";
    later.type = "button";
    later.textContent = "Cancel pairing";

    actions.append(startSync, later);
    review.append(title, meta, list, privacy, actions);
    el("approve").after(review);
  }

  let unlinkConfirm = document.getElementById("pair-unlink-confirm");
  if (!unlinkConfirm) {
    unlinkConfirm = document.createElement("div");
    unlinkConfirm.id = "pair-unlink-confirm";
    unlinkConfirm.hidden = true;
    unlinkConfirm.style.marginTop = "12px";
    unlinkConfirm.style.paddingTop = "10px";
    unlinkConfirm.style.borderTop = "1px solid var(--border-subtle)";

    const text = document.createElement("p");
    text.style.fontSize = "14px";
    text.style.margin = "0 0 8px";
    text.textContent =
      "Stop syncing with the other device? Your local comics and reading progress stay on this device.";

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.flexWrap = "wrap";
    actions.style.gap = "8px";

    const confirmBtn = document.createElement("button");
    confirmBtn.id = "pair-unlink-yes";
    confirmBtn.type = "button";
    confirmBtn.textContent = "Stop syncing";
    confirmBtn.style.color = "var(--danger)";

    const keepBtn = document.createElement("button");
    keepBtn.id = "pair-unlink-no";
    keepBtn.type = "button";
    keepBtn.textContent = "Keep paired";

    actions.append(confirmBtn, keepBtn);
    unlinkConfirm.append(text, actions);
    el("unlink").after(unlinkConfirm);
  }
}
export function initPair(update: () => Promise<void>) {
  refresh = update;
  ensurePairDom();
  reset();
  const cancelBtn = el<HTMLButtonElement>("pair-cancel");
  const unlinkConfirm = el("pair-unlink-confirm");
  el("sync").onclick = () => {
    panel.showModal();
    if (!saved) reviewLocalBooks();
  };
  function reviewLocalBooks() {
    const scope = el<HTMLDetailsElement>("pair-scope");
    const label = scope.querySelector("summary")!;
    const list = scope.querySelector("ul")!;
    scope.open = true;
    label.textContent = "Checking local comics…";
    list.replaceChildren();
    void listBooks()
      .then((books) => {
        label.textContent = books.length
          ? "Review " + plural(books.length) + " on this device"
          : "No comics on this device";
        for (const book of books) {
          const item = document.createElement("li");
          item.textContent = book.title + " · " + formatBytes(book.size);
          list.append(item);
        }
      })
      .catch(() => {
        label.textContent = "Could not load titles";
        const retry = document.createElement("button");
        retry.textContent = "Retry";
        retry.onclick = reviewLocalBooks;
        const item = document.createElement("li");
        item.append(retry);
        list.replaceChildren(item);
      });
  }
  el("dismiss").onclick = () => panel.close();
  cancelBtn.onclick = () => {
    reset();
    report("Canceled. Choose how you want to pair.");
  };
  panel.onclose = () => {
    if (!saved || codeAbort) reset();
    else unlinkConfirm.hidden = true;
  };
  el("host").onclick = () => connect({ secret: random(), host: true });
  el("retry").onclick = () => {
    if (saved) connect(saved);
  };
  el("unlink").onclick = () => {
    unlinkConfirm.hidden = false;
  };
  el("pair-unlink-no").onclick = () => {
    unlinkConfirm.hidden = true;
  };
  el("pair-unlink-yes").onclick = () => {
    saved = null;
    localStorage.removeItem("folio-pair");
    reset();
    report("Unpaired. Local comics stay on this device.");
  };
  class PairCodeError extends Error {}
  const requestCode = async (
    data: { invite: string } | { code: string },
    signal: AbortSignal,
  ) => {
    const response = await fetch("/api/pair-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (response.status === 429)
      throw new PairCodeError("Too many attempts. Try again in a few minutes.");
    if (response.status === 404)
      throw new PairCodeError(
        "Code expired, used, or incorrect. Ask for a new code.",
      );
    if (!response.ok)
      throw new PairCodeError(
        "Six-digit codes are unavailable. Try again or scan a QR code.",
      );
    return response.json();
  };
  const submitCode = async (code?: string) => {
    if (codeAbort) return;
    reset();
    const controller = new AbortController();
    codeAbort = controller;
    const run = epoch;
    cancelBtn.hidden = false;
    report(
      code === undefined ? "Creating pairing code…" : "Checking pairing code…",
    );
    try {
      if (code === undefined) {
        const secret = random();
        const result = await requestCode({ invite: secret }, controller.signal);
        if (run === epoch)
          connect({ secret, host: true, manual: true }, result.code);
      } else {
        const result = await requestCode({ code }, controller.signal);
        if (run === epoch) join(result.invite, true);
      }
    } catch (error) {
      if (run === epoch && !controller.signal.aborted)
        report(
          error instanceof PairCodeError
            ? error.message
            : "Could not reach the pairing service. Check your connection and try again.",
        );
    } finally {
      if (run === epoch) {
        codeAbort = undefined;
        cancelBtn.hidden = true;
      }
    }
  };
  el("create-code").onclick = () => void submitCode();
  const join = (secret: string, manual = false) => {
    if (!/^[a-f0-9]{48}$/.test(secret)) {
      report("Check the pairing code and try again.");
      return;
    }
    el<HTMLInputElement>("code").value = "";
    connect({ secret, host: false, manual });
  };
  const entry = el<HTMLInputElement>("code");
  const joinCode = () => {
    const code = entry.value.trim();
    if (!/^[0-9]{6}$/.test(code)) {
      report("Enter the six-digit code shown on your other device.");
      return;
    }
    void submitCode(code);
  };
  el("join").onclick = joinCode;
  entry.onkeydown = (event) => {
    if (event.key === "Enter") joinCode();
  };
  el("scan").onclick = async () => {
    reset();
    scanning = true;
    const run = epoch;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      if (run !== epoch) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      camera.hidden = false;
      camera.srcObject = stream;
      await camera.play();
      const canvas = document.createElement("canvas"),
        ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      while (scanning && epoch === run) {
        if (camera.videoWidth) {
          canvas.width = 480;
          canvas.height = Math.round(
            (480 * camera.videoHeight) / camera.videoWidth,
          );
          ctx.drawImage(camera, 0, 0, canvas.width, canvas.height);
          const code = jsQR(
            ctx.getImageData(0, 0, canvas.width, canvas.height).data,
            canvas.width,
            canvas.height,
          );
          if (code && /^[a-f0-9]{48}$/.test(code.data)) {
            join(code.data);
            return;
          }
        }
        await delay(180);
      }
    } catch {
      if (epoch === run) {
        reset();
        report("Camera unavailable. Use a six-digit code instead.");
      }
    }
  };
  if (saved) connect(saved);
}

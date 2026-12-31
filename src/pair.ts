import QRCode from "qrcode";
import jsQR from "jsqr";
import { digest, random, mailbox } from "./mailbox";
import { startTransfer } from "./transfer";
import { syncPages } from "./progress";
import { androidPairing, isAndroidApp } from "./platform";
const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const panel = el<HTMLDialogElement>("pair"),
  camera = el<HTMLVideoElement>("camera");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Pair = { secret: string; host: boolean; manual?: boolean };
let saved: Pair | null = JSON.parse(
  localStorage.getItem("folio-pair") || "null",
);
let pc: RTCPeerConnection | undefined,
  transfer: ReturnType<typeof startTransfer> | undefined,
  epoch = 0,
  scanning = false,
  codeRequest = false,
  androidInvite = "";
let refresh: () => Promise<void>;
export const paired = () => saved?.secret;
export const announce = () => transfer?.announce();
function report(message: string) {
  el("state").textContent = message;
  el("connection").hidden = !saved;
  el("connection").textContent = message;
}
function reset() {
  epoch++;
  codeRequest = false;
  androidInvite = "";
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
  el("setup").hidden = !!saved;
  el("invite").hidden = el("approve").hidden = true;
  el("unlink").hidden = el("retry").hidden = !saved;
  el("sync").textContent = saved ? "Device sync" : "Pair devices";
  report(saved ? "Paired · Waiting for other device" : "");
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
    androidInvite = isAndroidApp ? pair.secret : "";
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
          approve.onclick = () => {
            mine = true;
            approve.disabled = true;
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
          el("sync").textContent = "Device sync";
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
            "Could not connect. Keep both devices open on the same Wi-Fi. Retrying…",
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
export function initPair(update: () => Promise<void>) {
  refresh = update;
  reset();
  let nearbyRequest: Promise<void> | undefined;
  const requestNearby = () =>
    (nearbyRequest ??= androidPairing
      .requestLocalNetwork()
      .catch(() => ({ granted: false }))
      .then(({ granted }) => {
        el("pair-network-help").hidden = granted;
      }));
  const connectFromDialog = (pair: Pair) => {
    if (!isAndroidApp) {
      connect(pair);
      return;
    }
    const run = epoch;
    const permission = requestNearby();
    void permission.then(() => {
      if (panel.open && run === epoch && nearbyRequest === permission)
        connect(pair);
    });
  };
  el("sync").onclick = () => {
    panel.showModal();
    if (isAndroidApp) void requestNearby();
  };
  el("dismiss").onclick = () => panel.close();
  panel.onclose = () => {
    nearbyRequest = undefined;
    if (!saved) reset();
  };
  el("host").onclick = () =>
    connectFromDialog({ secret: random(), host: true });
  el("retry").onclick = () => {
    if (saved) connectFromDialog(saved);
  };
  el("unlink").onclick = () => {
    if (confirm("Stop syncing on this device? Local books will stay here.")) {
      saved = null;
      localStorage.removeItem("folio-pair");
      reset();
    }
  };
  const requestCode = async (data: { invite: string } | { code: string }) => {
    const response = await fetch("/api/pair-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 429)
      throw Error("Too many attempts. Try again in a few minutes.");
    if (response.status === 404)
      throw Error("Code expired, used, or incorrect. Ask for a new code.");
    if (!response.ok)
      throw Error("Six-digit pairing unavailable. Try scanning a QR.");
    return response.json();
  };
  const submitCode = async (code?: string) => {
    if (codeRequest) return;
    reset();
    codeRequest = true;
    const run = epoch;
    report(
      code === undefined ? "Creating pairing code…" : "Checking pairing code…",
    );
    try {
      if (code === undefined) {
        const secret = random();
        const result = await requestCode({ invite: secret });
        if (run === epoch)
          connect({ secret, host: true, manual: true }, result.code);
      } else {
        const result = await requestCode({ code });
        if (run === epoch) join(result.invite, true);
      }
    } catch (error) {
      if (run === epoch)
        report(
          error instanceof Error && error.message.startsWith("Code ")
            ? error.message
            : error instanceof Error && error.message.startsWith("Too many")
              ? error.message
              : "Six-digit pairing unavailable. Try scanning a QR.",
        );
    } finally {
      if (run === epoch) codeRequest = false;
    }
  };
  el("create-code").onclick = () => void submitCode();
  el("copy").hidden = !isAndroidApp;
  el("copy").onclick = async () => {
    try {
      await androidPairing.copyCode({ code: androidInvite });
      report("Pairing code copied");
    } catch {
      report("Couldn't copy the pairing code. Use the QR code instead.");
    }
  };
  const join = (secret: string, manual = false) => {
    if (!/^[a-f0-9]{48}$/.test(secret)) {
      report("Check the pairing code and try again.");
      return false;
    }
    el<HTMLInputElement>("code").value = "";
    connectFromDialog({ secret, host: false, manual });
    return true;
  };
  const entry = el<HTMLInputElement>("code");
  if (isAndroidApp) {
    el("create-code").hidden = true;
    el("setup").querySelector("summary")!.textContent =
      "Use a pairing code instead";
    entry.removeAttribute("maxlength");
    entry.removeAttribute("inputmode");
    entry.placeholder = "Paste code from other device";
  }
  const joinCode = () => {
    const code = entry.value.trim();
    if (isAndroidApp) {
      join(code);
      return;
    }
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
    if (isAndroidApp) {
      const permission = requestNearby();
      await permission;
      if (!panel.open || nearbyRequest !== permission) return;
    }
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
          if (code && join(code.data.trim())) {
            return;
          }
        }
        await delay(180);
      }
    } catch (err) {
      if (epoch === run) {
        reset();
        const denied =
          err instanceof DOMException &&
          (err.name === "NotAllowedError" ||
            err.name === "PermissionDeniedError");
        const cameraMessage = denied
          ? "Camera permission denied."
          : "Camera unavailable.";
        const fallback = isAndroidApp
          ? "Paste the pairing code instead."
          : "Use a six-digit code instead.";
        report(cameraMessage + " " + fallback);
        const details = el("setup").querySelector("details");
        if (details) details.open = true;
      }
    }
  };
  if (saved) connect(saved);
}

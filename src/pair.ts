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
type Pair = { secret: string; host: boolean };
let saved: Pair | null = JSON.parse(
  localStorage.getItem("folio-pair") || "null",
);
let pc: RTCPeerConnection | undefined,
  transfer: ReturnType<typeof startTransfer> | undefined,
  epoch = 0,
  invite = "",
  scanning = false;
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
  invite = "";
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
function connect(pair: Pair) {
  reset();
  const run = epoch;
  el("setup").hidden = true;
  let initial = !saved;
  const end = Date.now() + 300000;
  if (initial && pair.host) {
    invite = pair.secret;
    el("invite").hidden = false;
    void QRCode.toCanvas(el<HTMLCanvasElement>("qr"), invite, {
      width: 300,
      margin: 2,
    });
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
          ch.onmessage = (e) => {
            if (e.data === "approved") theirs = true;
          };
          approve.onclick = () => {
            mine = true;
            approve.disabled = true;
            ch.send("approved");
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
          const secret = await digest(pair.secret + offer + answer);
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
      if (panel.open && run === epoch && nearbyRequest === permission) connect(pair);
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
  el("host").onclick = () => connectFromDialog({ secret: random(), host: true });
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
  el("copy").onclick = async () => {
    try {
      if (isAndroidApp) await androidPairing.copyCode({ code: invite });
      else await navigator.clipboard.writeText(invite);
      report("Pairing code copied");
    } catch {
      if (isAndroidApp) report("Couldn't copy the pairing code. Use the QR code instead.");
      else prompt("Copy this private code", invite);
    }
  };
  const join = (secret: string) => {
    if (!/^[a-f0-9]{48}$/.test(secret)) {
      report("Check the pairing code and try again.");
      return false;
    }
    el<HTMLInputElement>("code").value = "";
    connectFromDialog({ secret, host: false });
    return true;
  };
  el("join").onclick = () => join(el<HTMLInputElement>("code").value.trim());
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
        report(
          denied
            ? "Camera permission denied. Paste the pairing code instead."
            : "Camera unavailable. Paste the pairing code instead.",
        );
        const details = el("setup").querySelector("details");
        if (details) details.open = true;
      }
    }
  };
  if (saved) connect(saved);
}

import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { YOLO_SIZE, yoloLayout, type Letterbox } from "./panel-yolo-layout";

const MODEL_URL =
  "https://huggingface.co/Gunnm92/comic-panel-bubble-detection-yolo13n/resolve/891e15bc042279aab8718861e514805ec2dd23bd/onnx/yolo13n_panel-bubble_det_640_op18.onnx";
const MODEL_BYTES = 10_222_514;

env.wasm.numThreads = 1;
env.wasm.initTimeout = 15_000;
env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };

let session: InferenceSession | undefined;
let retryAfter = 0;

async function openModel() {
  // Keep the opt-in download across app updates, independently of the shell.
  const cache =
    typeof caches === "undefined"
      ? undefined
      : await caches.open("folio.models").catch(() => undefined);
  const cached = await cache?.match(MODEL_URL).catch(() => undefined);
  const response =
    cached ??
    (await fetch(MODEL_URL, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(15_000),
    }));
  if (!response.ok)
    throw Error(`Panel model download failed (${response.status})`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== MODEL_BYTES) {
    await cache?.delete(MODEL_URL).catch(() => undefined);
    throw Error("Incomplete panel model");
  }
  const model = await InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
  });
  if (!cached)
    await cache?.put(MODEL_URL, new Response(bytes)).catch(() => undefined);
  return model;
}

function inputTensor(image: ImageData) {
  const { width, height, data } = image;
  const size = YOLO_SIZE;
  const scale = size / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const letterbox: Letterbox = {
    x: Math.floor((size - w) / 2),
    y: Math.floor((size - h) / 2),
    width: w,
    height: h,
  };
  // Resample the reader's small RGBA image in the worker. Some WebKit builds
  // lack OffscreenCanvas, so this does not depend on a second canvas context.
  const plane = size * size;
  const pixels = new Float32Array(3 * plane).fill(114 / 255);
  const srcX = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    srcX[x] = Math.max(0, Math.min(width - 1, ((x + 0.5) * width) / w - 0.5));
  }
  const rgb = (offset: number, channel: number) =>
    114 + (data[offset + channel] - 114) * (data[offset + 3] / 255);
  for (let y = 0; y < h; y++) {
    const sy = Math.max(
      0,
      Math.min(height - 1, ((y + 0.5) * height) / h - 0.5),
    );
    const y0 = Math.floor(sy);
    const top = y0 * width * 4;
    const bottom = Math.min(y0 + 1, height - 1) * width * 4;
    const fy = sy - y0;
    const row = (letterbox.y + y) * size + letterbox.x;
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(srcX[x]);
      const left = x0 * 4;
      const right = Math.min(x0 + 1, width - 1) * 4;
      const fx = srcX[x] - x0;
      for (let channel = 0; channel < 3; channel++) {
        const upper =
          rgb(top + left, channel) * (1 - fx) + rgb(top + right, channel) * fx;
        const lower =
          rgb(bottom + left, channel) * (1 - fx) +
          rgb(bottom + right, channel) * fx;
        pixels[channel * plane + row + x] =
          (upper * (1 - fy) + lower * fy) / 255;
      }
    }
  }
  return {
    tensor: new Tensor("float32", pixels, [1, 3, size, size]),
    letterbox,
  };
}

/** Undefined means the runtime was unavailable. Null means no reliable sequence. */
export async function scanYolo(image: ImageData) {
  if (Date.now() < retryAfter) return undefined;
  try {
    session ??= await openModel();
    const { tensor, letterbox } = inputTensor(image);
    try {
      const result = await session.run({ [session.inputNames[0]]: tensor });
      const output = result[session.outputNames[0]];
      try {
        const values = output.data;
        return values instanceof Float32Array
          ? yoloLayout(values, letterbox)
          : null;
      } finally {
        output.dispose();
      }
    } finally {
      tensor.dispose();
    }
  } catch {
    // Let the gutter detector handle the page and give transient errors time to clear.
    retryAfter = Date.now() + 15_000;
    return undefined;
  }
}

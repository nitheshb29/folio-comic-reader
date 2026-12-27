import { detectPanels } from "./panel-detector";
import { scanYolo } from "./panel-yolo";

type Scan = { id: number; image: ImageData };
let pending: Scan | undefined;
let running = false;

self.onmessage = async ({ data }: MessageEvent<Scan>) => {
  // Run one scan at a time and keep just the newest page while inference runs.
  pending = data;
  if (running) return;
  running = true;
  try {
    while (pending) {
      const { id, image } = pending;
      pending = undefined;
      const model = await scanYolo(image);
      if (pending) continue;
      const layout = model ?? detectPanels(image);
      self.postMessage({
        id,
        layout,
        source: model ? "yolo" : layout ? "gutters" : "page",
        cacheable: model !== undefined,
      });
    }
  } finally {
    running = false;
  }
};

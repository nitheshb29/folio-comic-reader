import type { PixelImageData } from "./detector";
import { YOLO_SIZE, type Letterbox } from "./yolo-layout";
export function inputTensor(image: PixelImageData) {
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
    pixels,
    letterbox,
  };
}



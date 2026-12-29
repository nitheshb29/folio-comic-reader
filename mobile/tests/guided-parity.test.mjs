import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES_DIR,
  GUIDED_GRID_FRAMES,
  decodeRgbaPng,
} from "./generate-fixtures.mjs";
import {
  PANEL_SAMPLE_SIDE,
  YOLO_SIZE,
  detectPanels,
  openCbzBuffer,
  orderPanels,
  resolvePortSymbol,
  yoloLayout,
} from "./reference-port.mjs";

const { fn: runDetectPanels } = resolvePortSymbol("detectPanels", detectPanels);
const { fn: runOrderPanels } = resolvePortSymbol("orderPanels", orderPanels);
const { fn: runYoloLayout } = resolvePortSymbol("yoloLayout", yoloLayout);

function sample(frames, background = 255) {
  const width = 240;
  const height = 360;
  const data = new Uint8ClampedArray(width * height * 4).fill(background);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (const [l, t, r, b] of frames) {
    for (let y = t; y < b; y++) {
      for (let x = l; x < r; x++) {
        data.fill(128, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    }
  }
  return { data, width, height };
}

function downsampleToSampleSide(image) {
  const factor = Math.min(1, PANEL_SAMPLE_SIDE / Math.max(image.width, image.height));
  if (factor === 1) return image;
  const w = Math.max(1, Math.round(image.width * factor));
  const h = Math.max(1, Math.round(image.height * factor));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(image.height - 1, Math.floor((y * image.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(image.width - 1, Math.floor((x * image.width) / w));
      const src = (sy * image.width + sx) * 4;
      const dst = (y * w + x) * 4;
      out[dst] = image.data[src];
      out[dst + 1] = image.data[src + 1];
      out[dst + 2] = image.data[src + 2];
      out[dst + 3] = image.data[src + 3];
    }
  }
  return { width: w, height: h, data: out };
}

test("gutter detector handles light/dark paper, staggered rows, RTL column reversal, and interrupted gutters", () => {
  const columns = [
    [10, 10, 110, 350],
    [125, 10, 230, 350],
  ];
  const staggered = [
    [0, 0, 240, 65],
    [12, 70, 63, 169],
    [68, 70, 232, 168],
    [0, 170, 66, 350],
    [71, 171, 232, 260],
    [71, 265, 232, 350],
  ];

  const layout = runDetectPanels(sample(staggered));
  const frames = runOrderPanels(layout, false);
  assert.equal(frames.length, 6);
  assert.deepEqual(
    runOrderPanels(layout, true),
    [0, 2, 1, 4, 5, 3].map((i) => frames[i]),
  );

  assert.equal(runOrderPanels(runDetectPanels(sample(columns)), false).length, 2);
  assert.equal(runOrderPanels(runDetectPanels(sample(columns, 0)), false).length, 2);
  // Dialogue/art crossing the gutter prevents a clean split.
  assert.equal(runDetectPanels(sample([...columns, [105, 100, 130, 112]])), null);
  // Images smaller than 40px on shortest side return null.
  assert.equal(runDetectPanels({ width: 39, height: 100, data: new Uint8ClampedArray(39 * 100 * 4) }), null);
});

test("device fixture guided-panels-sample.cbz produces exact guided/fallback/RTL behavior on all 4 pages", () => {
  const bytes = readFileSync(join(FIXTURES_DIR, "guided-panels-sample.cbz"));
  const comic = openCbzBuffer(bytes, "guided-panels-sample.cbz");
  assert.equal(comic.count, 4);

  // Page 1: 4-panel light gutter grid; speech balloons must remain inside each normalized crop.
  const p1 = downsampleToSampleSide(decodeRgbaPng(comic.extractPage(0).bytes));
  const l1 = runDetectPanels(p1);
  const ltr1 = runOrderPanels(l1, false);
  const rtl1 = runOrderPanels(l1, true);
  assert.equal(ltr1.length, 4);
  assert.deepEqual(rtl1, [ltr1[1], ltr1[0], ltr1[3], ltr1[2]]);
  for (let i = 0; i < 4; i++) {
    const [x, y, w] = GUIDED_GRID_FRAMES[i];
    const balloonLeft = (x + w - 121) / 600;
    const balloonTop = (y + 13) / 900;
    const balloonRight = (x + w - 9) / 600;
    const balloonBottom = (y + 83) / 900;
    const panel = ltr1[i];
    assert.ok(
      panel.left < balloonLeft &&
        panel.top < balloonTop &&
        panel.right > balloonRight &&
        panel.bottom > balloonBottom,
      `Panel ${i + 1} speech balloon was cropped in fixture`,
    );
  }

  // Page 2: full-bleed splash -> No clear panels (null).
  const p2 = downsampleToSampleSide(decodeRgbaPng(comic.extractPage(1).bytes));
  assert.equal(runDetectPanels(p2), null);
  assert.deepEqual(runOrderPanels(null, false), []);

  // Page 3: dark paper (#080808) 4-panel grid -> 4 panels detected.
  const p3 = downsampleToSampleSide(decodeRgbaPng(comic.extractPage(2).bytes));
  const ltr3 = runOrderPanels(runDetectPanels(p3), false);
  assert.equal(ltr3.length, 4);

  // Page 4: staggered 6-panel page -> 6 panels with RTL reordering [0,2,1,4,5,3].
  const p4 = downsampleToSampleSide(decodeRgbaPng(comic.extractPage(3).bytes));
  const l4 = runDetectPanels(p4);
  const ltr4 = runOrderPanels(l4, false);
  assert.equal(ltr4.length, 6);
  assert.deepEqual(
    runOrderPanels(l4, true),
    [0, 2, 1, 4, 5, 3].map((i) => ltr4[i]),
  );
});

test("yoloLayout decodes predictions, suppresses IoU>0.5 duplicates, expands for speech bubbles, and orders RTL", () => {
  const modelBoxes = [
    [40, 25, 315, 280, 0.94, 0],
    [325, 25, 605, 280, 0.89, 0],
    [40, 288, 605, 435, 0.92, 0],
    [135, 410, 610, 610, 0.93, 0],
    [42, 26, 314, 282, 0.8, 0], // duplicate overlapping box 0
    [275, 58, 345, 92, 0, 0.9], // speech bubble protruding from box 0
  ];
  const modelOutput = Float32Array.from(
    Array.from({ length: 6 }, (_, channel) =>
      modelBoxes
        .map(
          ([l, t, r, b, panel, bubble]) =>
            [(l + r) / 2, (t + b) / 2, r - l, b - t, panel, bubble][channel],
        ),
    ).flat(),
  );

  const layout = runYoloLayout(modelOutput, {
    x: 0,
    y: 0,
    width: YOLO_SIZE,
    height: YOLO_SIZE,
  });
  const ltr = runOrderPanels(layout, false);
  assert.equal(ltr.length, 4);
  assert.ok(ltr[0].left < ltr[1].left && ltr[2].top < ltr[3].top);
  assert.ok(ltr[0].right > 345 / YOLO_SIZE, "Speech bubble must expand panel frame");
  assert.deepEqual(
    runOrderPanels(layout, true),
    [1, 0, 2, 3].map((i) => ltr[i]),
  );

  // Too few panels (<2) or invalid tensor shape returns null.
  assert.equal(
    runYoloLayout(new Float32Array(6), { x: 0, y: 0, width: YOLO_SIZE, height: YOLO_SIZE }),
    null,
  );
  assert.equal(
    runYoloLayout(new Float32Array(7), { x: 0, y: 0, width: YOLO_SIZE, height: YOLO_SIZE }),
    null,
  );
});

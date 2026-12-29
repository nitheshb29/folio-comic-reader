import test from "node:test";
import assert from "node:assert/strict";
import {
  cachePanelScan,
  clampZoom,
  computeViewportLayout,
  createReaderState,
  keyToTurn,
  orderPanels,
  resolvePortSymbol,
  swipeDeltaToTurn,
  turnAction,
} from "./reference-port.mjs";

const { fn: runClampZoom } = resolvePortSymbol("clampZoom", clampZoom);
const { fn: runViewportLayout } = resolvePortSymbol("computeViewportLayout", computeViewportLayout);
const { fn: runSwipeDeltaToTurn } = resolvePortSymbol("swipeDeltaToTurn", swipeDeltaToTurn);
const { fn: runKeyToTurn } = resolvePortSymbol("keyToTurn", keyToTurn);

test("zoom clamping snaps <1.01 to 1, caps at 5, and formats fit label", () => {
  assert.equal(runClampZoom(0.5), 1);
  assert.equal(runClampZoom(1.009), 1);
  assert.equal(runClampZoom(1.5), 1.5);
  assert.equal(runClampZoom(6.2), 5);

  const fitView = runViewportLayout({
    stageWidth: 320,
    stageHeight: 500,
    naturalWidth: 600,
    naturalHeight: 900,
    zoom: 1,
    panel: null,
  });
  assert.equal(fitView.fitLabel, "Fit");
  assert.equal(Math.round(fitView.frameWidth), 320);
  assert.equal(Math.round(fitView.frameHeight), 480);

  const zoomed = runViewportLayout({
    stageWidth: 320,
    stageHeight: 500,
    naturalWidth: 600,
    naturalHeight: 900,
    zoom: 1.5,
    panel: null,
  });
  assert.equal(zoomed.fitLabel, "150%");
  assert.equal(Math.round(zoomed.frameWidth), 480);
});

test("guided mode panel viewport uses 16px inset and crops normalized panel bounds", () => {
  const panel = { left: 0.5, top: 0, right: 1, bottom: 0.5 };
  const view = runViewportLayout({
    stageWidth: 320,
    stageHeight: 500,
    naturalWidth: 600,
    naturalHeight: 900,
    zoom: 1,
    panel,
  });
  // Panel size is 300x450, available stage minus 16px inset is 304x484 -> fit = 304/300
  const expectedScale = 304 / 300;
  assert.ok(Math.abs(view.frameWidth - 304) < 1e-6);
  assert.ok(Math.abs(view.offsetX - -300 * expectedScale) < 1e-6);
  assert.ok(Math.abs(view.offsetY) < 1e-6);
});

test("turnAction steps within panels, turns pages at boundaries, and sets fromEnd on backward page turn", () => {
  const state = createReaderState({ id: "abc", title: "Test", format: "CBZ", count: 3, index: 1, rtl: false });
  state.guided = true;
  state.panels = [
    { left: 0, top: 0, right: 0.5, bottom: 1 },
    { left: 0.5, top: 0, right: 1, bottom: 1 },
  ];
  state.panelIndex = 0;

  assert.deepEqual(turnAction(state, 1), { type: "panel", index: 1, panelIndex: 1 });
  assert.deepEqual(turnAction(state, 1), { type: "page", index: 2, fromEnd: false });
  assert.deepEqual(turnAction(state, -1), { type: "panel", index: 1, panelIndex: 0 });
  assert.deepEqual(turnAction(state, -1), { type: "page", index: 0, fromEnd: true });

  // At first page first panel -> noop on prev
  state.book.index = 0;
  state.panelIndex = 0;
  assert.deepEqual(turnAction(state, -1), { type: "noop" });

  // At last page last panel -> noop on next
  state.book.index = 2;
  state.panelIndex = 1;
  assert.deepEqual(turnAction(state, 1), { type: "noop" });
});

test("RTL direction reverses horizontal swipe, ArrowLeft/ArrowRight, and keeps active panel selected", () => {
  assert.equal(runSwipeDeltaToTurn(-110, 0, 1, false), 1);
  assert.equal(runSwipeDeltaToTurn(110, 0, 1, false), -1);
  assert.equal(runSwipeDeltaToTurn(-110, 0, 1, true), -1);
  assert.equal(runSwipeDeltaToTurn(110, 0, 1, true), 1);
  // Diagonal or zoomed swipes must not turn page/panel
  assert.equal(runSwipeDeltaToTurn(-110, 220, 1, false), 0);
  assert.equal(runSwipeDeltaToTurn(-50, 0, 1, false), 0);
  assert.equal(runSwipeDeltaToTurn(-110, 0, 1.5, false), 0);

  assert.equal(runKeyToTurn("ArrowRight", false), 1);
  assert.equal(runKeyToTurn("ArrowLeft", false), -1);
  assert.equal(runKeyToTurn("ArrowRight", true), -1);
  assert.equal(runKeyToTurn("ArrowLeft", true), 1);

  const layout = {
    axis: "columns",
    children: [
      { left: 0, top: 0, right: 0.5, bottom: 1 },
      { left: 0.5, top: 0, right: 1, bottom: 1 },
    ],
  };
  const ltr = orderPanels(layout, false);
  const current = ltr[0];
  const rtl = orderPanels(layout, true);
  assert.equal(rtl.indexOf(current), 1);
});

test("panelCache evicts oldest entry at 96-entry limit", () => {
  const cache = new Map();
  for (let i = 0; i < 100; i++) {
    cachePanelScan(cache, `book:${i}`, { layout: null, source: "page" });
  }
  assert.equal(cache.size, 96);
  assert.equal(cache.has("book:0"), false);
  assert.equal(cache.has("book:3"), false);
  assert.equal(cache.has("book:4"), true);
  assert.equal(cache.has("book:99"), true);
});

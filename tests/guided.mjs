import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from "@zip.js/zip.js";
import { PDFDocument } from "pdf-lib";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { detectPanels, orderPanels } from "../src/panel-detector.ts";
import { yoloLayout, YOLO_SIZE } from "../src/panel-yolo-layout.ts";

const dir = ".test-data/guided";
mkdirSync(dir, { recursive: true });

function sample(frames, background = 255) {
  const width = 240;
  const height = 360;
  const data = new Uint8ClampedArray(width * height * 4).fill(background);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (const [l, t, r, b] of frames) {
    for (let y = t; y < b; y++) {
      for (let x = l; x < r; x++)
        data.fill(128, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  return { data, width, height };
}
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
{
  const layout = detectPanels(sample(staggered));
  const frames = orderPanels(layout, false);
  assert.equal(
    frames.length,
    6,
    "A full-bleed band and a one-pixel gutter above a staggered row should produce six panels",
  );
  assert.deepEqual(
    orderPanels(layout, true),
    [0, 2, 1, 4, 5, 3].map((i) => frames[i]),
  );
}
assert.equal(orderPanels(detectPanels(sample(columns)), false).length, 2);
assert.equal(orderPanels(detectPanels(sample(columns, 0)), false).length, 2);
// Text crossing the gap prevents a clean split.
assert.equal(detectPanels(sample([...columns, [105, 100, 130, 112]])), null);
console.log(
  "Detector checks passed for light and dark gutters, staggered panels and interrupted gutters",
);

const modelBoxes = [
  [40, 25, 315, 280, 0.94, 0],
  [325, 25, 605, 280, 0.89, 0],
  [40, 288, 605, 435, 0.92, 0],
  [135, 410, 610, 610, 0.93, 0],
  [42, 26, 314, 282, 0.8, 0],
  [275, 58, 345, 92, 0, 0.9],
];
const modelOutput = Float32Array.from(
  Array.from({ length: 6 }, (_, channel) =>
    modelBoxes.map(
      ([l, t, r, b, panel, bubble]) =>
        [(l + r) / 2, (t + b) / 2, r - l, b - t, panel, bubble][channel],
    ),
  ).flat(),
);
const modelLayout = yoloLayout(modelOutput, {
  x: 0,
  y: 0,
  width: YOLO_SIZE,
  height: YOLO_SIZE,
});
const modelLtr = orderPanels(modelLayout, false);
assert.equal(
  modelLtr.length,
  4,
  "Duplicate and overlapping model boxes must give four stops",
);
assert.ok(
  modelLtr[0].left < modelLtr[1].left && modelLtr[2].top < modelLtr[3].top,
);
assert.ok(
  modelLtr[0].right > 345 / YOLO_SIZE,
  "The complete dialogue box must fit in the crop",
);
assert.deepEqual(
  orderPanels(modelLayout, true),
  [1, 0, 2, 3].map((i) => modelLtr[i]),
);
assert.equal(
  yoloLayout(new Float32Array(6), {
    x: 0,
    y: 0,
    width: YOLO_SIZE,
    height: YOLO_SIZE,
  }),
  null,
);
console.log(
  "YOLO decoding, duplicate suppression, reading order and dialogue framing PASS",
);
const frames = [
  [22, 26, 265, 406, "#edbd9d"],
  [313, 26, 265, 406, "#b9d9cd"],
  [22, 468, 313, 406, "#abcdf0"],
  [361, 468, 217, 406, "#edda9f"],
];
const grid = (background, colors) =>
  `<rect width="600" height="900" fill="${background}"/>` +
  frames
    .map(
      ([x, y, w, h, fill], i) => `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${colors ? fill : "#ddd"}" stroke="#222" stroke-width="4"/>
    <path d="M${x + 20} ${y + h - 30}l50 -190 60 135 40 -80 30 135z" fill="#546477"/>
    <ellipse cx="${x + w - 65}" cy="${y + 48}" rx="55" ry="34" fill="white" stroke="#242424" stroke-width="3"/>
    <text x="${x + w - 65}" y="${y + 54}" text-anchor="middle" fill="#151515" font-family="Arial" font-size="22">Panel ${i + 1}</text>`,
    )
    .join("");
const splash = `<rect width="600" height="900" fill="#162943"/>
  <path d="M0 250L600 150 600 620 0 790Z" fill="#bf533b"/>
  <circle cx="320" cy="390" r="150" fill="#ffe29b"/>`;
const source = [grid("white", true), splash, grid("#080808", false)];
const zip = new ZipWriter(new Uint8ArrayWriter());
const pdf = await PDFDocument.create();
for (const [i, art] of source.entries()) {
  const png = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">${art}</svg>`,
  )
    .render()
    .asPng();
  const file = `${i + 1}.png`;
  writeFileSync(`${dir}/${file}`, png);
  await zip.add(file, new Uint8ArrayReader(png));
  pdf
    .addPage([600, 900])
    .drawImage(await pdf.embedPng(png), { width: 600, height: 900 });
}
writeFileSync(`${dir}/Frames.cbz`, await zip.close());
writeFileSync(`${dir}/Frames.pdf`, await pdf.save());
const formats = ["CBZ", "PDF"];
const rar = process.env.RAR || "C:/Program Files/WinRAR/Rar.exe";
if (existsSync(rar)) {
  execFileSync(
    rar,
    [
      "a",
      "-s",
      "-ma5",
      "-ep",
      "-inul",
      "Frames.rar",
      "1.png",
      "2.png",
      "3.png",
    ],
    { cwd: dir },
  );
  copyFileSync(`${dir}/Frames.rar`, `${dir}/Frames.cbr`);
  formats.push("CBR");
} else console.log("Skipping guided CBR: set RAR to rar executable");

const url = process.env.TEST_URL || "http://127.0.0.1:4286/sync?compat=1";
const server = process.env.TEST_URL
  ? undefined
  : await preview({
      preview: { port: 4286, host: "127.0.0.1", strictPort: true },
    });
try {
  const engine = process.env.WEBKIT ? webkit : chromium;
  const context = await engine.launchPersistentContext("", {
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    ...(!process.env.WEBKIT && process.platform === "win32"
      ? { channel: "msedge" }
      : {}),
  });
  try {
    const errors = [];
    async function launch() {
      const tab = await context.newPage();
      tab.on("pageerror", (error) => errors.push(error.message));
      tab.setDefaultTimeout(12000);
      await tab.goto(url);
      await tab.getByText("Reader ready offline").waitFor();
      return tab;
    }
    let tab = await launch();
    await tab.waitForFunction(() => navigator.serviceWorker.controller);
    // An offline first use exercises the built-in fallback without model weights.
    await context.setOffline(true);
    await tab.setInputFiles(
      "#files",
      formats.map((format) => `${dir}/Frames.${format.toLowerCase()}`),
    );
    const book = (format) => tab.locator("article").filter({ hasText: format });
    const savedPage = (format, number) =>
      book(format)
        .getByText(
          number === 3
            ? `Finished · 3 pages · ${format}`
            : `Page ${number} of 3 · ${format}`,
          { exact: true },
        )
        .waitFor();
    const open = async (format, number) => {
      await book(format).locator("button").first().click();
      await tab.locator(`img[alt="Page ${number}"]`).waitFor();
      await tab.locator("#mode-panels:enabled").waitFor({ state: "attached" });
    };
    const step = (name) =>
      tab.locator("#panel-count").getByText(name, { exact: true }).waitFor({ state: "attached" });
    const panel = (n) => step(`Panel ${n} / 4`);
    async function clickReaderControl(selector) {
      if (await tab.locator("#reader footer").isHidden())
        await tab.locator("#stage").press("Enter");
      await tab.locator(selector).click();
    }
    async function checkToolbar() {
      if (await tab.locator("#reader footer").isHidden()) await tab.locator("#stage").press("Enter");
      if (await tab.locator("#reader-scrub").isVisible()) {
        const bounds = await tab.locator("#reader-footer button:visible").evaluateAll(
          (buttons) => buttons.map((button) => {
            const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
            return { id: button.id, left, right, top, bottom, width, height };
          }),
        );
        assert.deepEqual(bounds.map(({ id }) => id).sort(), ["fit", "minus", "mode-page", "mode-panels", "next", "page-picker", "plus", "prev"]);
        for (const bound of bounds) {
          assert.ok(bound.width >= 44 && bound.height >= 44);
          assert.ok(bound.left >= 0 && bound.right <= tab.viewportSize().width);
        }
        const position = bounds.find(({ id }) => id === "page-picker");
        const turns = bounds.filter(({ id }) => id === "prev" || id === "next");
        assert.ok(Math.min(...turns.map(({ right }) => right)) <= position.left);
        assert.ok(position.right <= Math.max(...turns.map(({ left }) => left)));
        const mode = bounds.find(({ id }) => id === "mode-page");
        const zoom = bounds.find(({ id }) => id === "fit");
        const slider = await tab.locator("#reader-scrub").boundingBox();
        assert.ok(position.bottom <= slider.y);
        assert.ok(turns.every(({ bottom }) => Math.abs(bottom - slider.y - slider.height) < 1));
        assert.ok(slider.y + slider.height < mode.top && slider.y + slider.height < zoom.top);
        return;
      }
      const layout = await tab.locator("#reader").evaluate((reader) => {
        const box = (id) => reader.querySelector(id).getBoundingClientRect();
        const [heading, back, direction, mode, position, turns, zoom] = [
          "#reader-heading",
          "#back",
          "#direction",
          "#mode-panels",
          "#reading-position",
          "#turn-controls",
          "#zoom-controls",
        ].map(box);
        return {
          header:
            back.top < mode.top &&
            direction.top < mode.top &&
            back.left < direction.left,
          order: position.right <= turns.left && turns.right <= zoom.left,
          centered:
            Math.abs((turns.left + turns.right) / 2 - innerWidth / 2) < 1,
          inBounds: heading.left >= 0 && zoom.right <= innerWidth,
        };
      });
      assert.deepEqual(layout, {
        header: true,
        order: true,
        centered: true,
        inBounds: true,
      });
    }
    async function checkFrame(frameNumber) {
      const [x, y, w] = frames[frameNumber - 1];
      const coords = await tab.locator("#page").evaluate(
        (image, { x, y, w }) => {
          const frame = image.parentElement.getBoundingClientRect();
          const stage =
            image.parentElement.parentElement.getBoundingClientRect();
          const bounds = image.getBoundingClientRect();
          return {
            text: [
              (x + w - 121) / 600,
              (y + 13) / 900,
              (x + w - 9) / 600,
              (y + 83) / 900,
            ],
            clip: [
              (frame.left - bounds.left) / bounds.width,
              (frame.top - bounds.top) / bounds.height,
              (frame.right - bounds.left) / bounds.width,
              (frame.bottom - bounds.top) / bounds.height,
            ],
            visible: [
              frame.left >= stage.left,
              frame.top >= stage.top,
              frame.right <= stage.right,
              frame.bottom <= stage.bottom,
            ],
            controls: Array.from(
              document.querySelectorAll("nav button, footer button"),
            )
              .filter((button) => button.getClientRects().length)
              .every(
                (button) => button.getBoundingClientRect().right <= innerWidth,
              ),
          };
        },
        { x, y, w },
      );
      const [l, t, r, b] = coords.clip;
      const [tl, tt, tr, tb] = coords.text;
      assert.ok(
        l < tl && t < tt && r > tr && b > tb,
        `Frame ${frameNumber} speech balloon was cropped`,
      );
      assert.ok(
        coords.visible.every(Boolean),
        `Frame ${frameNumber} extends past the viewport`,
      );
      assert.ok(coords.controls, "Controls extend past the viewport");
    }
    async function checkFullPage() {
      assert.ok(
        await tab.locator("#page").evaluate((image) => {
          const frame = image.parentElement.getBoundingClientRect();
          const bounds = image.getBoundingClientRect();
          return frame.width === bounds.width && frame.height === bounds.height;
        }),
      );
    }
    async function checkFill() {
      assert.ok(await tab.locator("#stage").evaluate((stage) => {
        const frame = stage.querySelector("#frame").getBoundingClientRect();
        return frame.width >= stage.clientWidth - 1 &&
          frame.height >= stage.clientHeight - 1;
      }));
    }
    async function swipe(dx, dy = 0, pinch = false, spread = 0) {
      await tab.locator("#stage").evaluate(
        (target, { dx, dy, pinch, spread }) => {
          const start = { clientX: 160, clientY: 240, identifier: 1 };
          const end = {
            clientX: start.clientX + dx,
            clientY: start.clientY + dy,
            identifier: 1,
          };
          const second = { clientX: 210, clientY: 245, identifier: 2 };
          const steps = [["touchstart", [start], start]];
          if (pinch) {
            steps.push(["touchstart", [start, second], second]);
            if (spread) {
              const moving = { ...second, clientX: second.clientX + spread };
              steps.push(["touchmove", [start, moving], moving]);
            }
            steps.push(["touchend", [start], second]);
          } else {
            steps.push(["touchmove", [end], end]);
          }
          steps.push(["touchend", [], end]);
          for (const [type, fingers, changed] of steps) {
            // Native Touch construction is unavailable in desktop WebKit.
            const event = new Event(type, { bubbles: true });
            Object.defineProperties(event, {
              touches: { value: fingers },
              changedTouches: { value: [changed] },
            });
            target.dispatchEvent(event);
          }
        },
        { dx, dy, pinch, spread },
      );
    }

    await tab.emulateMedia({ reducedMotion: "reduce" });
    await open("CBZ", 1);
    const pageNumber = (number) =>
      tab.locator(`#page[alt="Page ${number}"]`).waitFor();
    await swipe(-110);
    await pageNumber(2);
    assert.equal(await tab.locator("#fit").textContent(), "Fill");
    await clickReaderControl("#fit");
    await checkFill();
    assert.equal(await tab.locator("#fit").textContent(), "Fit");
    await clickReaderControl("#fit");
    assert.equal(await tab.locator("#fit").textContent(), "Fill");
    await clickReaderControl("#plus");
    await swipe(-110);
    await tab.locator('#next[aria-disabled="false"]').waitFor();
    assert.equal(await tab.locator("#page-count").textContent(), "Page 2 / 3");
    await clickReaderControl("#fit");
    await swipe(-110, 0, true);
    await tab.locator('#next[aria-disabled="false"]').waitFor();
    assert.equal(await tab.locator("#page-count").textContent(), "Page 2 / 3");
    await swipe(110);
    await pageNumber(1);
    await tab.click("#back");
    await savedPage("CBZ", 1);
    console.log("Narrow full-page swipe, zoom and multi-touch guard PASS");

    for (const format of formats) {
      await open(format, 1);
      await clickReaderControl("#mode-panels");
      await panel(1);
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "gutters",
      );
      await checkFrame(1);
      if (format === "CBZ") {
        await tab.screenshot({ path: `${dir}/narrow-panel.png` });
        await tab.locator("#stage").click();
        await tab.locator("#reader[data-bars-hidden] > #zoom-controls").waitFor();
        await tab.locator("#mode-panels").waitFor({ state: "hidden" });
        await tab.click("#plus");
        assert.match(await tab.locator("#stage").getAttribute("aria-label"), /150 percent/);
        await tab.click("#fit");
        assert.equal(await tab.locator("#fit").textContent(), "Fill");
        await tab.click("#fit");
        await checkFill();
        assert.equal(await tab.locator("#stage").evaluate((stage) => stage.scrollLeft), 0);
        assert.equal(await tab.locator("#fit").textContent(), "Fit");
        await tab.click("#fit");
        assert.equal(await tab.locator("#fit").textContent(), "Fill");
        await tab.locator("#stage").click();
        await tab.locator("#reader-footer > #zoom-controls").waitFor();
        const stage = tab.locator("#stage");
        await stage.click({ position: { x: 310, y: 100 } });
        await panel(2);
        await pageNumber(1);
        await stage.click({ position: { x: 10, y: 100 } });
        await panel(1);
      }
      await tab.keyboard.press("ArrowRight");
      await panel(2);
      await checkFrame(2);
      if (format === "CBZ") {
        await checkToolbar();
        await clickReaderControl("#plus");
        assert.match(await tab.locator("#stage").getAttribute("aria-label"), /150 percent/);
        const initialY = await tab
          .locator("#stage")
          .evaluate((stage) => stage.scrollTop);
        await swipe(0, -90);
        assert.ok(
          (await tab.locator("#stage").evaluate((stage) => stage.scrollTop)) >
            initialY,
        );
        await swipe(-110);
        await panel(2);
        await clickReaderControl("#minus");
        await checkFrame(2);
        const viewportScale = await tab.evaluate(
          () => window.visualViewport.scale,
        );
        await swipe(0, 0, true, 55);
        assert.ok(
          await tab
            .locator("#stage")
            .evaluate((stage) => stage.classList.contains("zoomed")),
        );
        assert.equal(
          await tab.evaluate(() => window.visualViewport.scale),
          viewportScale,
        );
        await panel(2);
        await clickReaderControl("#fit");
        await clickReaderControl("#mode-page");
        await checkFullPage();
        await clickReaderControl("#mode-panels");
        await panel(2);
        await checkFrame(2);
      }
      assert.equal(
        await tab
          .locator("#page")
          .evaluate((image) => getComputedStyle(image).transitionDuration),
        "0s",
      );
      await clickReaderControl("#direction");
      await panel(1);
      await checkFrame(2);
      await swipe(-110, 220);
      await panel(1);
      await swipe(115);
      await panel(2);
      await checkFrame(1);
      await tab.keyboard.press("ArrowLeft");
      await panel(3);
      await checkFrame(4);
      await tab.click("#next");
      await panel(4);
      await checkFrame(3);
      await tab.keyboard.press("Escape");
      await tab
        .locator('#mode-page[aria-pressed="true"]').waitFor({ state: "attached" });
      await checkFullPage();
      await tab.click("#back");
      await savedPage(format, 1);
      await open(format, 1);
      assert.equal(await tab.locator("#direction").getAttribute("aria-label"), "Right to left. Switch to left to right");
      await clickReaderControl("#mode-panels");
      await panel(1);

      await tab.emulateMedia({ reducedMotion: "no-preference" });
      await tab.click("#next");
      await panel(2);
      assert.equal(
        await tab
          .locator("#page")
          .evaluate((image) => getComputedStyle(image).transitionDuration),
        "0s",
      );
      await tab.emulateMedia({ reducedMotion: "reduce" });
      await tab.click("#next");
      await tab.click("#next");
      await panel(4);
      await tab.click("#next");
      await step("No clear panels · full page");
      assert.equal(await tab.locator("#page").getAttribute("alt"), "Page 2");
      await checkFullPage();
      if (format === "CBZ")
        await tab.screenshot({ path: `${dir}/narrow-fallback.png` });
      await tab.click("#prev");
      await panel(4);
      await checkFrame(3);
      if (format === "CBZ") {
        await tab.evaluate(() => {
          const send = Worker.prototype.postMessage;
          Worker.prototype.postMessage = function (message, transfer) {
            if (message.image) {
              Worker.prototype.postMessage = send;
              setTimeout(() => send.call(this, message, transfer), 600);
            } else {
              send.call(this, message, transfer);
            }
          };
        });
      }
      await tab.click("#page-picker");
      await tab.locator("#jump").fill("3");
      await tab.locator("#jump").press("Enter");
      if (format === "CBZ") {
        await step("Finding panels…");
        assert.equal(await tab.locator("#page").getAttribute("alt"), "Page 1");
        await checkFrame(3);
      }
      await tab.locator('img[alt="Page 3"]').waitFor();
      await panel(1);
      await checkFrame(2);
      await tab.click("#back");
      await savedPage(format, 3);
      console.log(
        `${format} panel order, framing, reduced motion, navigation and page resume PASS`,
      );
    }

    await tab.waitForFunction(() => navigator.serviceWorker.controller);
    assert.ok(
      await tab.evaluate(async () =>
        (
          await Promise.all(
            (await caches.keys()).map(async (name) =>
              (await (await caches.open(name)).keys()).map((req) => req.url),
            ),
          )
        )
          .flat()
          .some((url) => url.includes("panel-worker-")),
      ),
    );
    await tab.close();
    await context.setOffline(true);
    tab = await launch();
    await tab.emulateMedia({ reducedMotion: "reduce" });
    for (const format of formats) {
      await open(format, 3);
      await clickReaderControl("#mode-panels");
      await panel(1);
      await checkFrame(2);
      await tab.click("#prev");
      await step("No clear panels · full page");
      assert.equal(await tab.locator("#page").getAttribute("alt"), "Page 2");
      await tab.click("#back");
      await savedPage(format, 2);
      console.log(`${format} offline reopen and guided navigation PASS`);
    }
    await tab.setViewportSize({ width: 1280, height: 800 });
    await open("CBZ", 2);
    await checkToolbar();
    await clickReaderControl("#mode-page");
    await tab.keyboard.press("ArrowLeft");
    await pageNumber(3);
    await tab.keyboard.press("ArrowRight");
    await pageNumber(2);
    await tab.click("#direction");
    await tab.keyboard.press("ArrowLeft");
    await pageNumber(1);
    await clickReaderControl("#mode-panels");
    await panel(1);
    await tab.keyboard.press("ArrowRight");
    await panel(2);
    await tab.click("#direction");
    await panel(1);
    const [next, prev] = await Promise.all([
      tab.locator("#next").boundingBox(),
      tab.locator("#prev").boundingBox(),
    ]);
    assert.ok(next.x < prev.x, "The next button belongs on the left in RTL");
    await tab.keyboard.press("ArrowLeft");
    await panel(2);
    await tab.keyboard.press("Escape");
    await pageNumber(1);
    await tab.keyboard.press("Escape");
    await savedPage("CBZ", 1);
    assert.equal(await tab.locator("article button:focus").count(), 1);
    console.log(
      "Desktop full-page and Guided keyboard navigation, RTL layout and shelf focus PASS",
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
} finally {
  await server?.close();
}

import { chromium } from "playwright";
import { preview } from "vite";
import { PDFDocument } from "pdf-lib";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
const server = await preview({
  preview: { port: 4297, host: "127.0.0.1", strictPort: true },
});
const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
const output = ".test-data/ux";
mkdirSync(output, { recursive: true });
const errors = [];
try {
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto("http://127.0.0.1:4297/");
  await p.getByText("Reader ready offline").waitFor();
  const metrics = await p.evaluate(async () => {
    const cache = await caches.open(
      (await caches.keys()).find((k) => k.startsWith("folio-")),
    );
    const entries = await cache.keys();
    return {
      count: entries.length,
      bytes: (
        await Promise.all(
          entries.map(async (r) => (await (await cache.match(r)).blob()).size),
        )
      ).reduce((a, b) => a + b),
      ort: entries.some((r) => r.url.includes("ort-wasm")),
    };
  });
  console.log(metrics);
  assert.equal(metrics.ort, false);
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 3; i++)
    doc
      .addPage([400, 600])
      .drawText("Dialogue on page " + i, { x: 24, y: 460 });
  await p.setInputFiles("#files", {
    name: "Moonlight Adventures Volume Eleven.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  });
  await p.locator("article").waitFor();
  const shot = async (name) =>
    p.screenshot({ path: output + "/" + name + ".png" });
  async function layout(kind) {
    for (const [width, height, scale] of [
      [1280, 800, 1],
      [390, 844, 1],
      [390, 844, 2],
      [320, 568, 1],
      [320, 568, 2],
      [740, 360, 1],
    ]) {
      await p.setViewportSize({ width, height });
      await p.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
      await p.evaluate((s) => {
        document.querySelectorAll("[data-check-size]").forEach((el) => {
          el.style.removeProperty("font-size");
          delete el.dataset.checkSize;
        });
        if (s === 2)
          Array.from(document.querySelectorAll("body *"), (el) => [
            el,
            parseFloat(getComputedStyle(el).fontSize),
          ]).forEach(([el, size]) => {
            el.dataset.checkSize = "";
            el.style.fontSize = size * s + "px";
          });
      }, scale);
      await shot(kind + width + "x" + scale);
      const issues = await p.evaluate(() => {
        const buttons = [
          ...document.querySelectorAll("button,input,select"),
        ].filter((b) => b.offsetWidth && b.type !== "file");
        const bad = buttons
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return (
              r.left < -0.5 ||
              r.right > innerWidth + 0.5 ||
              (!document.querySelector("#reader").hidden &&
                (r.bottom > innerHeight + 1 || r.top < 0))
            );
          })
          .map((b) => b.id || b.outerHTML.slice(0, 28));
        for (const [i, b] of buttons.entries())
          for (const c of buttons.slice(i + 1)) {
            const x = b.getBoundingClientRect(),
              y = c.getBoundingClientRect();
            if (
              Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 &&
              Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1 &&
              !b.closest("article")
            )
              bad.push(b.id + " overlaps " + c.id);
          }
        for (const el of document.querySelectorAll(
          "#mode-toggle,#mode-page,#mode-panels,#page-count,#continue-title",
        ))
          if (el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            bad.push(el.id + " clipped");
        const drive = document.querySelector("#drive-open");
        if (drive.offsetWidth && drive.offsetHeight > 55)
          bad.push("Drive wraps");
        if (document.documentElement.scrollWidth > innerWidth)
          bad.push("overflow");
        return bad;
      });
      if (issues.length) errors.push([kind, width, scale, issues]);
    }
    await p.setViewportSize({ width: 390, height: 844 });
  }
  await layout("shelf");
  await p.locator("article button").first().click();
  await p.locator('#page[alt="Page 1"]').waitFor();
  const footer = p.locator("#reader footer");
  const header = p.locator("#reader-heading");
  const comic = p.locator("#stage");
  await footer.waitFor();
  const shownHeight = (await comic.boundingBox()).height;
  await comic.tap();
  await footer.waitFor({ state: "hidden" });
  await header.waitFor({ state: "hidden" });
  assert.ok((await comic.boundingBox()).height > shownHeight);
  const { width, height } = await comic.boundingBox();
  await comic.tap({ position: { x: width * 0.9, y: height / 2 } });
  await p.locator('#page[alt="Page 2"]').waitFor();
  assert.equal(await footer.isHidden(), true);
  await comic.tap({ position: { x: width * 0.1, y: height / 2 } });
  await p.locator('#page[alt="Page 1"]').waitFor();
  assert.equal(await header.isHidden(), true);
  await p.keyboard.press("d");
  await comic.tap({ position: { x: width * 0.1, y: height / 2 } });
  await p.locator('#page[alt="Page 2"]').waitFor();
  await comic.tap({ position: { x: width * 0.9, y: height / 2 } });
  await p.locator('#page[alt="Page 1"]').waitFor();
  assert.equal(await footer.isHidden(), true);
  await p.keyboard.press("d");
  await p.keyboard.press("PageDown");
  await p.locator('#page[alt="Page 2"]').waitFor();
  await footer.waitFor();
  await header.waitFor();
  await footer.waitFor({ state: "hidden", timeout: 9000 });
  await header.waitFor({ state: "hidden" });
  await comic.tap();
  await footer.waitFor();
  assert.equal(await p.locator("#plus").isVisible(), true);
  await p.keyboard.press("PageUp");
  await p.locator('#page[alt="Page 1"]').waitFor();
  await footer.waitFor();
  await layout("reader");
  const scrub = p.locator("#reader-scrub");
  await scrub.press("End");
  await p.locator('#page[alt="Page 3"]').waitFor();
  await scrub.press("Home");
  await p.locator('#page[alt="Page 1"]').waitFor();
  await p.locator("#stage").focus();
  await p.click("#book-info");
  assert.match(
    await p.innerText("#heading"),
    /Moonlight Adventures Volume Eleven/,
  );
  await p.click("#ok");
  await p.keyboard.press("d");
  assert.equal(await p.locator("#direction").textContent(), "Right to left");
  await p.keyboard.press("d");
  await p.click("#plus");
  await p.click("#plus");
  await p.locator("#stage").focus();
  await p.locator("#stage").evaluate((el) => (el.scrollLeft = 0));
  await p.keyboard.press("ArrowRight");
  await p.waitForFunction(
    () => document.querySelector("#stage").scrollLeft > 0,
  );
  assert.equal(await p.locator("#page").getAttribute("alt"), "Page 1");
  await p.keyboard.press("PageDown");
  await p.locator('#page[alt="Page 2"]').waitFor();
  await p.goBack();
  await p.locator("#library").waitFor();
  await p.locator("#continue-button").click();
  await p.locator('#page[alt="Page 2"]').waitFor();
  await p.click("#back");
  await p.locator("#library").waitFor();
  await p.fill("#search", "missing title");
  await p.locator("#no-matches").waitFor();
  assert.equal(await p.locator("#continue-reading").isVisible(), false);
  await p.click("#clear-search");
  await p.locator("article").waitFor();
  await p.click("#sync");

  await p.locator("#pair-scope li").filter({ hasText: "Moonlight" }).waitFor();
  await shot("pair");
  if (process.env.FOLIO_COMIC) {
    await p.click("#dismiss");
    await p.setInputFiles("#files", process.env.FOLIO_COMIC);
    const card = p.locator("article").filter({ hasText: "CBR" });
    await card.waitFor();
    await shot("real-shelf");
    await card.locator("button").first().click();
    await p.locator('#page[alt="Page 1"]').waitFor();
    await p.click("#next");
    await p.locator('#page[alt="Page 2"]').waitFor();
    await shot("real-page");
    await p.keyboard.press("p");
    await p.waitForFunction(
      () =>
        document.querySelector("#panel-count").textContent.startsWith("Panel "),
      null,
      { timeout: 45000 },
    );
    console.log(
      "Panel detector",
      await p.getAttribute("#stage", "data-panel-source"),
    );
    await shot("real-panels");
    await p.click("#next");
    console.log("Real comic", await p.innerText("#reading-position"));
    await p.click("#back");
    await p.locator("#library").waitFor();
    await p.context().setOffline(true);
    await p.reload();
    await p.click("#continue-button");
    await p.locator('#page[alt="Page 2"]').waitFor();
    await p.locator('#mode-panels[aria-pressed="true"]').waitFor({ state: "attached" });
    await p.click("#mode-page");
    await p.click("#page-picker");
    await p.fill("#jump", "22");
    await p.press("#jump", "Enter");
    await p.locator('#page[alt="Page 22"]').waitFor();
    await shot("real-end");
    await p.click("#end-back");
    await p.click("#continue-button");
    await p.locator('#page[alt="Page 1"]').waitFor();
    console.log("Offline resume, end and restart passed");
  }
  console.log("12 layouts, toolbar visibility, keyboard pan, history and resume", errors);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

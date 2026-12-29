import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const endpoint = process.env.FOLIO_ANDROID_CDP;
if (!endpoint) throw Error("Set FOLIO_ANDROID_CDP to the forwarded debug WebView URL.");

const fixtures = ".test-data/guided";
const captures = ".test-data/android-parity";
const types = {
  CBZ: "application/vnd.comicbook+zip",
  CBR: "application/vnd.comicbook-rar",
  PDF: "application/pdf",
};
const files = await Promise.all(
  Object.entries(types).map(async ([format, mimeType]) => {
    const name = `Frames.${format.toLowerCase()}`;
    return { name, mimeType, buffer: await readFile(join(fixtures, name)) };
  }),
);
await mkdir(captures, { recursive: true });

const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
try {
  const context = browser.contexts()[0];
  const page = context?.pages().find((tab) => tab.url().startsWith("https://localhost"));
  assert.ok(page, "The Folio Android activity must be open.");
  page.setDefaultTimeout(30_000);
  await page.getByText("Reader ready offline", { exact: true }).waitFor();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", {
    urls: ["https://huggingface.co/*"],
  });

  try {
    await page.locator("#files").setInputFiles(files);
    for (const format of Object.keys(types)) {
      const book = page.locator("#shelf article").filter({ hasText: `${format} ·` });
      await book.getByText(new RegExp(`${format} · [1-3] / 3`)).waitFor();
      await book.locator("button").first().click();
      await page.locator("#guide:enabled").waitFor();
      await page.locator("#page-picker").click();
      await page.locator("#jump").fill("1");
      await page.locator('#page-jump-form button[type="submit"]').click();
      await page.locator('#page[alt="Page 1"]').waitFor();
      const reader = page.locator("#reader");
      const layout = await reader.evaluate((node) => {
        const box = (id) => node.querySelector(id).getBoundingClientRect();
        const back = box("#back");
        const direction = box("#direction");
        const position = box("#reading-position");
        const navigation = box("#turn-controls");
        const zoom = box("#zoom-controls");
        return {
          header: back.top < position.top && direction.top < position.top,
          order: position.right <= navigation.left && navigation.right <= zoom.left,
          center: Math.abs((navigation.left + navigation.right) / 2 - innerWidth / 2),
        };
      });
      assert.ok(layout.header && layout.order && layout.center < 1, JSON.stringify(layout));
      await page.locator("#guide").click();
      await page.getByText("Panel 1 / 4", { exact: true }).waitFor();
      await page.locator("#next").click();
      await page.getByText("Panel 2 / 4", { exact: true }).waitFor();
      assert.equal(await page.locator("#page-count").textContent(), "Page 1 / 3");
      await reader.screenshot({ path: join(captures, `guided-${format.toLowerCase()}.png`) });
      await page.locator("#guide").click();
      await page.locator("#next").click();
      await page.locator('#page[alt="Page 2"]').waitFor();
      await page.locator("#back").click();
      await book.getByText(`${format} · 2 / 3`, { exact: true }).waitFor();
      console.log(`${format} import, toolbar, Guided fallback, and saved position passed`);
    }
    await page.locator("#library").screenshot({ path: join(captures, "library.png") });
  } finally {
    await cdp.send("Network.setBlockedURLs", { urls: [] });
    await cdp.detach();
  }
} finally {
  await browser.close();
}

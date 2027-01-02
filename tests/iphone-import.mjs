import assert from "node:assert/strict";
import { webkit, devices } from "playwright";
import { preview } from "vite";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4293, strictPort: true },
});
const browser = await webkit.launch();
try {
  const context = await browser.newContext(devices["iPhone 13"]);
  await context.addInitScript(() => {
    for (const key of ["locks", "storage"])
      Object.defineProperty(navigator, key, { value: undefined });
    delete Navigator.prototype.serviceWorker;
    Object.defineProperty(crypto, "randomUUID", { value: undefined });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:4293/");
  await page.locator("#empty:visible,#notice:visible").first().waitFor();
  assert.equal(
    await page.locator("#notice").isVisible(),
    false,
    await page.innerText("#notice"),
  );
  const chooser = page.waitForEvent("filechooser");
  await page.tap("#add");
  await (
    await chooser
  ).setFiles(process.env.FOLIO_COMIC || ".test-data/Solid.cbr");
  await page
    .locator("article,dialog[open],#notice[data-kind=error]")
    .first()
    .waitFor();
  assert.equal(
    await page.locator("article").count(),
    1,
    (await page.innerText("body")) + errors,
  );
  await page.tap("#continue-button");
  await page.locator('img[alt="Page 1"]').waitFor();
  await page.tap("#next");
  await page.locator('img[alt="Page 2"]').waitFor();
  console.log(await page.innerText("#page-count"));
  await page.tap("#back");
  await page.locator("#library").waitFor();
  await page.reload();
  await page.tap("#continue-button");
  await page.locator('img[alt="Page 2"]').waitFor();
  await page.tap("#back");
  await page
    .locator("article")
    .getByLabel(/^Remove /)
    .tap();
  await page.tap("#ok");
  await page.locator("#empty").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "WebKit iPhone profile without Web Locks, OPFS or randomUUID: picker, import, page turn, reload, resume and removal passed.",
  );
} finally {
  await browser.close();
  await server.close();
}

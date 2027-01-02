import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { preview } from "vite";

// Simulate a deployment that retires a lazy chunk before the old tab opens it.
const sw = readFileSync("dist/sw.js", "utf8");
const decoder = sw.match(/\/assets\/format-cbr-[\w-]+\.js/)[0];
const retired = "/assets/format-cbr-retired.js";
let upgraded = false;
const server = await preview({
  preview: { port: 4299, host: "127.0.0.1", strictPort: true },
  plugins: [
    {
      name: "test-upgrade",
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === "/sw.js") {
            res.setHeader("Content-Type", "text/javascript");
            res.setHeader("Cache-Control", "no-store");
            res.end(
              upgraded
                ? sw
                : sw
                    .replace(/folio-[a-f0-9]{16}/, "folio-previous")
                    .replaceAll(decoder, retired),
            );
            return;
          }
          if (req.url === retired) {
            if (upgraded) {
              res.statusCode = 404;
              res.end();
              return;
            }
            req.url = decoder;
          }
          next();
        });
      },
    },
  ],
});
const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
try {
  const context = await browser.newContext();
  const p = await context.newPage();
  const url = "http://127.0.0.1:4299/";
  await p.goto(url);
  await p.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(await p.evaluate(() => caches.has("folio-previous")), true);
  upgraded = true;
  await p.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update();
  });
  await p.waitForFunction(
    async () => !!(await navigator.serviceWorker.ready).waiting,
    null,
    { timeout: 12000 },
  );
  await context.setOffline(true);
  const content = await p.evaluate(async (path) => {
    const response = await fetch(path);
    return await response.text();
  }, retired);
  assert.equal(content, readFileSync("dist" + decoder, "utf8"));
  await p.close();
  const next = await context.newPage();
  await next.goto(url);
  await next.waitForFunction(async () => !(await caches.has("folio-previous")));
  assert.equal(
    await next.evaluate(async (path) => (await fetch(path)).ok, decoder),
    true,
  );
  console.log(
    "Old tab retained decoder offline. Replacement activated after close and served current decoder offline.",
  );
} finally {
  await browser.close();
  await server.close();
}

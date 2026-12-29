import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const comic = await readFile(".test-data/guided/Frames.cbz");
const server = await preview({
  preview: { port: 4282, host: "127.0.0.1", strictPort: true },
});

async function withLibrary(init, value, run) {
  const context = await chromium.launchPersistentContext("", {
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  try {
    await context.addInitScript(init, value);
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:4282/");
    await page.getByText("Reader ready offline", { exact: true }).waitFor();
    await run(page);
  } finally {
    await context.close();
  }
}

async function libraryCounts(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("folio-reader");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await Promise.all(
        ["books", "files"].map(
          (name) =>
            new Promise((resolve, reject) => {
              const req = db.transaction(name).objectStore(name).count();
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            }),
        ),
      );
    } finally {
      db.close();
    }
  });
}

try {
  for (const mode of ["unavailable", "denied"]) {
    await withLibrary(
      (storageMode) => {
        Object.defineProperty(StorageManager.prototype, "getDirectory", {
          value:
            storageMode === "unavailable"
              ? undefined
              : () => Promise.reject(new DOMException("Storage unavailable", "SecurityError")),
        });
      },
      mode,
      async (page) => {
        const input = page.locator("#files");
        assert.notEqual(await input.getAttribute("multiple"), null);
        assert.equal(await input.getAttribute("accept"), null);
        await input.setInputFiles({
          name: "Frames.CBZ",
          mimeType: "application/octet-stream",
          buffer: comic,
        });
        await page.getByText("CBZ · 1 / 3", { exact: true }).waitFor();
        assert.deepEqual(await libraryCounts(page), [1, 1]);

        await page.getByRole("button", { name: "Remove book" }).click();
        await page.locator("#ok").click();
        await page.locator("#empty").waitFor();
        assert.deepEqual(await libraryCounts(page), [0, 0]);
        console.log(`OPFS ${mode}: IndexedDB import and removal passed`);
      },
    );
  }

  await withLibrary(
    () => {
      File.prototype.stream = () =>
        new ReadableStream({
          pull() {
            window.testImportPending = true;
            return new Promise(() => {});
          },
          cancel() {
            window.testImportCanceled = true;
          },
        });
    },
    undefined,
    async (page) => {
      await page.locator("#files").setInputFiles({
        name: "Cancel.CBZ",
        mimeType: "application/octet-stream",
        buffer: comic,
      });
      await page.waitForFunction(() => window.testImportPending);
      await page.locator("#stop").click();
      await page.getByText("Import canceled", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.testImportCanceled), true);
      assert.deepEqual(await libraryCounts(page), [0, 0]);
      console.log("Canceling a stalled source stream passed");
    },
  );
} finally {
  await server.close();
}

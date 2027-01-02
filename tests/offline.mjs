import { chromium, webkit } from "playwright";
import { preview } from "vite";
import { PDFDocument } from "pdf-lib";
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from "@zip.js/zip.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import assert from "node:assert/strict";
const dir = ".test-data";
mkdirSync(dir, { recursive: true });
const pdf = await PDFDocument.create(),
  zip = new ZipWriter(new Uint8ArrayWriter());
for (const n of [1, 10, 2]) {
  const img = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="' +
      ["red", "green", "blue"][n % 3] +
      '"/><circle r="' +
      n * 14 +
      '" cx="200" cy="300" fill="white"/></svg>',
  )
    .render()
    .asPng();
  writeFileSync(dir + "/" + n + ".png", img);
  await zip.add(n + ".png", new Uint8ArrayReader(img));
  pdf
    .addPage([400, 600])
    .drawImage(await pdf.embedPng(img), { width: 400, height: 600 });
}
writeFileSync(
  dir + "/Orbit - A journey through space and time - Volume thirty.cbz",
  await zip.close(),
);
writeFileSync(dir + "/Flight.pdf", await pdf.save());
const names = ["Orbit", "Flight"];
const rar = process.env.RAR || "C:/Program Files/WinRAR/Rar.exe";
if (existsSync(rar)) {
  execFileSync(
    rar,
    ["a", "-s", "-ma5", "-ep", "-inul", "Test.rar", "1.png", "2.png", "10.png"],
    { cwd: dir },
  );
  const { copyFileSync } = await import("node:fs");
  copyFileSync(
    dir + "/Test.rar",
    dir + "/Solid - A journey through space and time - Volume thirty.cbr",
  );
  names.push("Solid");
} else console.log("Skipping CBR: set RAR to rar executable");
const server = await preview({
  preview: { port: 4281, host: "127.0.0.1", strictPort: true },
});
try {
  const engine = process.env.WEBKIT ? webkit : chromium;
  const context = await engine.launchPersistentContext("", {
    viewport: { width: 400, height: 688 },
    ...(!process.env.WEBKIT && process.platform === "win32"
      ? { channel: "msedge" }
      : {}),
  });
  try {
    // Edge accepts a one-argument rename. Require WebKit's two-argument
    // form here because Windows WebKit can fall back to IndexedDB before move.
    if (!process.env.WEBKIT) {
      await context.addInitScript(() => {
        const proto = FileSystemFileHandle.prototype;
        const move = proto.move;
        if (!move) return;
        proto.move = function (directory, name) {
          if (arguments.length < 2) throw new TypeError("Not enough arguments");
          if (new URL(location.href).searchParams.has("compat"))
            throw new TypeError("Not enough arguments");
          return move.call(this, directory, name);
        };
      });
    }
    let page;
    async function launch() {
      page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on("requestfailed", (r) => console.log("failed", r.url()));
      page.on("pageerror", (e) => console.error(e.message));
      page.on("console", (msg) => {
        if (["error", "warning"].includes(msg.type()))
          console.log(msg.text().slice(0, 260));
      });
      await page.goto(
        "http://127.0.0.1:4281/" +
          (process.env.COMPAT ? "reader?compat=1" : ""),
      );
      await page.getByText("Reader ready offline", { exact: false }).waitFor();
    }
    await launch();
    await page.locator("#empty").waitFor();
    // iOS Files can disable valid comic archives when an accept filter is present.
    assert.equal(await page.locator("#files").getAttribute("accept"), null);
    await page.screenshot({ path: dir + "/library.png" });
    await page
      .locator("#files")
      .setInputFiles(
        [
          "Orbit - A journey through space and time - Volume thirty.cbz",
          "Flight.pdf",
          ...(names.length === 3
            ? ["Solid - A journey through space and time - Volume thirty.cbr"]
            : []),
        ].map((f) => dir + "/" + f),
      );
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll("article").length === n ||
        document.querySelector("dialog").open ||
        (!document.querySelector("#notice").hidden &&
          document.querySelector("#stop").hidden),
      names.length,
    );
    console.log(await page.locator("body").innerText());
    assert.equal(await page.locator("article").count(), names.length);
    for (const offline of [false, true]) {
      if (offline) {
        await page.close();
        await context.setOffline(true);
        await launch();
      }
      for (const name of names) {
        await page
          .locator("article")
          .filter({ hasText: name })
          .locator("button")
          .first()
          .click();
        await page.waitForFunction(
          (n) =>
            document.querySelector("#page").alt === "Page " + n &&
            document.querySelector("#page").naturalWidth > 0 &&
            document.querySelector("#next").getAttribute("aria-disabled") ===
              "false",
          offline ? 2 : 1,
        );
        const checkFit = async () => {
          const dims = await page.evaluate(() => {
            const box = (s) =>
              document.querySelector(s).getBoundingClientRect();
            return {
              width: innerWidth,
              stage: box("#stage").width,
              center: box("#page").x + box("#page").width / 2,
              right: box("#page").right,
              controls: Math.max(box("#plus").right, box("#next").right),
            };
          });
          console.log(name, dims);
          assert.ok(
            dims.stage <= dims.width &&
              dims.right <= dims.width + 1 &&
              dims.controls <= dims.width &&
              Math.abs(dims.center - dims.width / 2) < 1,
          );
        };
        await checkFit();
        if (name === "Solid" && !offline)
          await page.screenshot({ path: dir + "/reader.png" });
        await page.click("#plus");
        assert.match(await page.locator("#stage").getAttribute("aria-label"), /150 percent/);
        await page.click("#next");
        await page.waitForFunction(
          (n) => document.querySelector("#page").alt === "Page " + n,
          offline ? 3 : 2,
        );
        await page.click("#back");
        await page.locator("#library").waitFor();
        console.log(name, offline ? "offline resume PASS" : "online PASS");
      }
    }
    await page.setInputFiles(
      "#files",
      dir + "/Orbit - A journey through space and time - Volume thirty.cbz",
    );
    await page.waitForFunction(() => document.querySelector("#notice").hidden);
    assert.equal(await page.locator("article").count(), names.length);
    assert.match(
      await page.locator("article").filter({ hasText: "Orbit" }).innerText(),
      /Finished · 3 pages/,
    );
    await page.locator("article").first().getByLabel(/^Remove /).click();
    await page.click("#ok");
    await page.waitForFunction(
      (n) => document.querySelectorAll("article").length === n,
      names.length - 1,
    );
    console.log("Duplicate import retained progress and removal passed");
    await page.setInputFiles("#files", {
      name: "unsupported.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("video"),
    });
    await page.locator("dialog[open]").waitFor();
    assert.match(await page.innerText("#message"), /Choose a CBZ, CBR, or PDF/);
    await page.click("#ok");
    await page.setInputFiles("#files", {
      name: "broken.cbz",
      mimeType: "application/zip",
      buffer: Buffer.from("bad"),
    });
    await page.locator("dialog[open]").waitFor();
    assert.equal(await page.locator("article").count(), names.length - 1);
    console.log("Rejected invalid file");
  } finally {
    await context.close();
  }
} finally {
  await server.close();
}

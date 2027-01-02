import { chromium } from "playwright";
import assert from "node:assert/strict";
const guided = process.env.GUIDED === "1";
const url = process.env.TEST_URL;
if (!url) throw Error("Set TEST_URL to a dedicated pairing test instance");
const browser = await chromium.launch({ channel: "msedge" });
try {
  async function start(file) {
    const p = await browser.newPage({ viewport: { width: 390, height: 740 } });
    p.setDefaultTimeout(35000);
    p.on("pageerror", (e) => console.log("page error", e.message));
    p.on("response", (r) => {
      if (r.url().includes("/api/") && r.status() !== 200)
        console.log("api", r.status());
    });
    await p.goto(url);
    console.log(await p.innerText("#build"));
    await p.setInputFiles("#files", ".test-data/" + file);
    await p.locator("article").waitFor();
    await p.click("#sync");
    return p;
  }
  const a = await start(
      guided
        ? "guided/Frames.cbr"
        : process.env.LARGE
          ? "SolidLarge.cbr"
          : "Solid.cbr",
    ),
    b = await start(guided ? "guided/Frames.cbz" : "Orbit.cbz");
  if (process.env.QR) {
    await a.click("#host");
    const image = await a
      .locator("#qr")
      .evaluate((canvas) => canvas.toDataURL());
    await b.evaluate(async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 480;
      const draw = () =>
        canvas.getContext("2d").drawImage(image, 0, 0, 480, 480);
      draw();
      navigator.mediaDevices.getUserMedia = async () => {
        const stream = canvas.captureStream(10);
        const id = setInterval(() => {
          if (stream.active) draw();
          else clearInterval(id);
        }, 100);
        return stream;
      };
    }, image);
    await b.click("#scan");
  } else {
    await a.locator("#setup details:not(#pair-scope) summary").click();
    await a.click("#create-code");
    await a.locator("#short-code").waitFor();
    const code = await a.innerText("#short-code");
    assert.match(code, /^[0-9]{6}$/);
    await b.locator("#setup details:not(#pair-scope) summary").click();
    await b.fill("#code", code);
    await b.click("#join");
  }
  if (process.env.IMPORT_READ_FAILURE) {
    await a.evaluate(() => {
      window.transferStatuses = [];
      const state = document.querySelector("#state");
      new MutationObserver(() => {
        window.transferStatuses.push(state.textContent);
      }).observe(state, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await b.evaluate((failure) => {
      if (failure === "wrapped-file") {
        const NativeFile = File;
        window.File = new Proxy(NativeFile, {
          construct(target, args) {
            const file = new target(...args);
            if (args[0].some((part) => part instanceof NativeFile)) {
              file.slice = () => {
                throw new DOMException(
                  "The I/O read operation failed.",
                  "NotReadableError",
                );
              };
            }
            return file;
          },
        });
        return;
      }
      const stream = File.prototype.stream;
      File.prototype.stream = function () {
        if (!this.name.endsWith(".cbr")) return stream.call(this);
        return new ReadableStream({
          start(controller) {
            controller.error(
              new DOMException(
                "The I/O read operation failed.",
                "NotReadableError",
              ),
            );
          },
        });
      };
    }, process.env.IMPORT_READ_FAILURE);
  }
  const both = async (fn) => Promise.all([a, b].map(fn));
  try {
    await both((p) => p.waitForSelector("#approve"));
    assert.equal(await a.innerText("#state"), await b.innerText("#state"));
    console.log("Match");
    await both((p) => p.click("#approve"));
    await both((p) => p.waitForSelector("#pair-start-sync"));
    await a.click("#pair-start-sync");
    if (process.env.CANCEL_PAIR) {
      await b.click("#pair-later");
      await both((p) => p.reload());
      await both(async (p) => {
        await p.locator("article").waitFor();
        assert.equal(await p.locator("article").count(), 1);
        assert.equal(
          await p.evaluate(() => localStorage.getItem("folio-pair")),
          null,
        );
      });
      console.log("Cancel before copying leaves both devices unpaired PASS");
    } else {
      await b.click("#pair-start-sync");
      if (process.env.IMPORT_READ_FAILURE) {
        await b.waitForFunction(
          () =>
            document.querySelector("article:nth-child(2)") ||
            document.querySelector("#state").innerText.includes("Reading file"),
        );
        assert.doesNotMatch(
          await b.innerText("#state"),
          /Reading file — The I\/O read operation failed/,
        );
        const statuses = await a.waitForFunction(() =>
          window.transferStatuses.some((status) =>
            status.startsWith("Sent Solid"),
          )
            ? window.transferStatuses
            : null,
        );
        assert.ok(
          (await statuses.jsonValue()).some((status) =>
            status.startsWith("Waiting for the other device to import Solid"),
          ),
        );
      }
      await both((p) => p.waitForSelector("article:nth-child(2)"));
      console.log("Both directions PASS");
      await both((p) => p.click("#dismiss"));
      await a
        .locator("article")
        .filter({ hasText: "CBR" })
        .locator("button")
        .first()
        .click();
      if (guided) {
        await a.click("#mode-panels");
        await a.getByText("Panel 1 / 4", { exact: true }).waitFor();
        for (const n of [2, 3, 4]) {
          await a.click("#next");
          await a.getByText(`Panel ${n} / 4`, { exact: true }).waitFor();
          assert.equal(
            await a.locator("#page-count").textContent(),
            "Page 1 / 3",
          );
        }
        assert.match(
          await b.locator("#shelf").innerText(),
          /Page 1 of 3 · CBR/,
        );
      }
      await a.click("#next");
      await a.waitForSelector('img[alt="Page 2"]');
      await a.click("#back");
      await a.waitForTimeout(2600);
      await both((p) => p.reload());
      await both((p) =>
        p.waitForFunction(
          () =>
            document
              .querySelector("#connection")
              .innerText.includes("Connected"),
          null,
          { timeout: 65000 },
        ),
      );
      await a.setInputFiles(
        "#files",
        guided ? ".test-data/guided/Frames.pdf" : ".test-data/Flight.pdf",
      );
      await b.waitForSelector("article:nth-child(3)");
      assert.equal(await b.locator("article").count(), 3);
      console.log("Automatic reconnect and new file PASS");
      await a.close();
      await b.reload();
      await b.getByText("Page 2 of 3 · CBR").waitFor();
      console.log("Progress after sender closed PASS");
    }
  } finally {
    for (const p of [a, b])
      if (!p.isClosed())
        console.log(
          await p.innerText("#state"),
          await p.innerText("#progressState"),
        );
  }
} finally {
  await browser.close();
}

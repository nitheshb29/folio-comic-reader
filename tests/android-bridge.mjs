import assert from "node:assert/strict";
import { chromium } from "playwright";

const url = process.env.TEST_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  throw Error("Set TEST_URL to a dedicated local pairing test instance.");
}

const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
});
try {
  const android = await browser.newPage();
  const web = await browser.newPage();
  for (const page of [android, web]) page.setDefaultTimeout(45_000);
  await android.addInitScript(() => {
    window.androidBridge = {};
    window.testNearbyGranted = false;
    window.nativeSyncCalls = 0;
    const promise = (name) => ({ name, rtype: "promise" });
    window.Capacitor = {
      PluginHeaders: [
        { name: "SystemBars", methods: [promise("setStyle")] },
        { name: "App", methods: [{ name: "addListener", rtype: "callback" }] },
        { name: "FolioPairing", methods: [promise("requestLocalNetwork"), promise("copyCode")] },
        { name: "CapacitorHttp", methods: [promise("post")] },
      ],
      nativeCallback(plugin, method, args, callback) {
        if (plugin === "App" && method === "addListener" && args.eventName === "backButton") {
          window.testAndroidBack = callback;
        }
        return "1";
      },
      async nativePromise(plugin, method, args) {
        if (plugin === "FolioPairing" && method === "requestLocalNetwork") {
          if (window.testDelayNearby) {
            await new Promise((resolve) => { window.testFinishNearby = resolve; });
          }
          return { granted: window.testNearbyGranted };
        }
        if (plugin === "FolioPairing" && method === "copyCode") {
          window.testCopiedCode = args.code;
          return;
        }
        if (plugin === "CapacitorHttp" && method === "post") {
          if (
            args.url !== "https://folio-comic-reader.pages.dev/api/sync" ||
            args.headers.Origin !== "https://folio-comic-reader.pages.dev" ||
            args.headers["Content-Type"] !== "application/json" ||
            !args.disableRedirects
          ) {
            throw Error("Unexpected native sync configuration");
          }
          // Exercise the native request contract against local D1 without contacting production.
          window.nativeSyncCalls++;
          const response = await fetch("/api/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(args.data),
          });
          return { status: response.status, data: await response.json() };
        }
      },
    };
  });

  const back = () => android.evaluate(() => window.testAndroidBack({ canGoBack: false }));
  await Promise.all([android.goto(url), web.goto(url)]);
  await android.getByText("Reader ready offline", { exact: true }).waitFor();
  assert.equal(await android.evaluate(() => navigator.serviceWorker.controller), null);
  await Promise.all([
    android.locator("#files").setInputFiles(".test-data/guided/Frames.cbr"),
    web.locator("#files").setInputFiles(".test-data/guided/Frames.cbz"),
  ]);
  for (const page of [android, web]) await page.locator("#shelf article").first().waitFor();

  await android.click("#sync");
  await android.locator("#pair-network-help").waitFor();
  await back();
  await android.locator("#pair").waitFor({ state: "hidden" });
  await android.evaluate(() => {
    window.testNearbyGranted = true;
    window.testDelayNearby = true;
  });
  await android.click("#sync");
  await android.waitForFunction(() => typeof window.testFinishNearby === "function");
  await android.click("#host");
  assert.equal(await android.locator("#invite").isVisible(), false);
  await android.evaluate(() => window.testFinishNearby());
  await android.locator("#pair-network-help").waitFor({ state: "hidden" });
  await android.locator("#invite").waitFor();
  await android.click("#copy");
  await android.waitForFunction(() => /^[a-f0-9]{48}$/.test(window.testCopiedCode));

  await web.click("#sync");
  await web.locator("#setup summary").click();
  await web.fill("#code", await android.evaluate(() => window.testCopiedCode));
  await web.click("#join");
  for (const page of [android, web]) await page.locator("#approve").waitFor();
  await Promise.all([android.click("#approve"), web.click("#approve")]);
  for (const page of [android, web]) await page.locator("#shelf article").nth(1).waitFor();
  await android.click("#dismiss");
  await web.click("#dismiss");

  await android.locator("#shelf article").filter({ hasText: "CBR ·" }).locator("button").first().click();
  await android.locator('#page[alt="Page 1"]').waitFor();
  await android.click("#next");
  await android.locator('#page[alt="Page 2"]').waitFor();
  await back();
  await android.locator("#library").waitFor();
  await android.getByText("CBR · 2 / 3", { exact: true }).waitFor();
  await android.getByText("Progress synced", { exact: true }).waitFor();
  // Reload the receiver to fetch immediately instead of waiting for its polling interval.
  await web.reload();
  await web.getByText("CBR · 2 / 3", { exact: true }).waitFor();
  assert.ok(await android.evaluate(() => window.nativeSyncCalls) > 0);
  console.log("Mock Android bridge, direct transfer, and local D1 progress passed");
} finally {
  await browser.close();
}

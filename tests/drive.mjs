import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { PDFDocument } from "pdf-lib";
import { preview } from "vite";

const pdf = await PDFDocument.create();
for (let index = 0; index < 3; index++) pdf.addPage([100, 150]);
const comic = Buffer.from(await pdf.save());
const server = await preview({
  preview: { port: 4283, host: "127.0.0.1", strictPort: true },
});
const base = "http://127.0.0.1:4283";
const google = "https://www.googleapis.com";
const upload = `${google}/upload/drive/v3/files?uploadType=resumable&upload_id=test`;
let folder;
let incoming;
let stored;
let media;
const contexts = [];

async function createPage(engine, options) {
  const context = await engine.launchPersistentContext("", {
    ...options,
    serviceWorkers: "block",
  });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.route("**/api/drive?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    await route.fulfill({
      json:
        query.get("action") === "disconnect"
          ? {}
          : { configured: true, token: "test", expiresIn: 3600 },
    });
  });
  await page.route(`${google}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (method === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, PUT, PATCH, OPTIONS",
          "access-control-allow-headers":
            request.headers()["access-control-request-headers"] ?? "*",
        },
      });
    }
    const headers = { "access-control-allow-origin": "*" };
    let json;
    if (url.pathname.endsWith("/about")) {
      json = { user: { permissionId: "shared-account" } };
    } else if (method === "POST" && url.pathname.startsWith("/upload/")) {
      incoming = request.postDataJSON();
      assert.deepEqual(incoming.parents, ["folder"]);
      return route.fulfill({
        status: 200,
        headers: {
          ...headers,
          location: upload,
          "access-control-expose-headers": "Location",
        },
      });
    } else if (method === "PUT" && url.href === upload) {
      media = request.postDataBuffer();
      stored = { id: "comic", ...incoming };
      json = { id: stored.id };
    } else if (url.pathname.endsWith("/files") && method === "POST") {
      folder = { id: "folder", ...request.postDataJSON() };
      json = folder;
    } else if (url.pathname.endsWith("/files")) {
      const query = url.searchParams.get("q");
      const entry = query.includes("library-v1") ? folder : stored;
      json = { files: entry ? [entry] : [] };
    } else if (url.searchParams.get("alt") === "media") {
      return route.fulfill({
        headers,
        body: media,
        contentType: "application/octet-stream",
      });
    } else if (method === "PATCH" && url.pathname.endsWith("/files/comic")) {
      Object.assign(stored.appProperties, request.postDataJSON().appProperties);
      json = { id: stored.id };
    } else {
      throw new Error(`Unexpected Drive request: ${method} ${url}`);
    }
    await route.fulfill({ headers, json });
  });
  await page.goto(`${base}/?compat=1`);
  return { page, context };
}

try {
  const first = await createPage(
    chromium,
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  let finishCheck;
  const slow = new Promise((resolve) => {
    finishCheck = resolve;
  });
  await first.page.route(
    "**/api/drive?*",
    async (route) => {
      await slow;
      await route.fallback();
    },
    { times: 1 },
  );
  await first.page.click("#drive-open");
  await first.page.getByText("Checking Google Drive…").waitFor();
  await first.page.keyboard.press("Escape");
  await first.page.locator("#drive").waitFor({ state: "hidden" });
  finishCheck();
  await first.page.locator("#files").setInputFiles({
    name: "Drive test.pdf",
    mimeType: "application/pdf",
    buffer: comic,
  });
  await first.page
    .locator("#shelf")
    .getByText("Drive test", { exact: true })
    .waitFor();
  await first.page.getByRole("button", { name: "Drive", exact: true }).click();
  await first.page.getByRole("button", { name: "Upload local comics" }).click();
  assert.equal(media == null || media.length === 0, true);
  await first.page.click("#drive-confirm-upload");
  await first.page.getByText("Uploaded 1 comic to Drive.").waitFor();
  assert.deepEqual(media, comic);

  await first.page.getByRole("button", { name: "Read Drive test.pdf" }).click();
  const saved = first.page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().includes("/files/comic"),
  );
  await first.page.locator("#next").click();
  await first.page
    .locator("#page-count")
    .filter({ hasText: "Page 2 / 3" })
    .waitFor();
  await first.page.locator("#back").click();
  assert.ok((await saved).ok());

  const second = await createPage(webkit);
  await second.page.getByRole("button", { name: "Drive", exact: true }).click();
  await second.page.getByText("Drive test.pdf · Page 2").waitFor();
  await second.page
    .getByRole("button", { name: "Download Drive test.pdf" })
    .click();
  try {
    await second.page
      .locator("#page-count")
      .filter({ hasText: "Page 2 / 3" })
      .waitFor();
  } catch (error) {
    console.error(await second.page.locator("body").innerText());
    throw error;
  }

  await second.context.setOffline(true);
  await second.page.locator("#next").click();
  await second.page
    .locator("#page-count")
    .filter({ hasText: "Page 3 / 3" })
    .waitFor();
  await second.page.locator("#back").click();
  const queued = second.page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().includes("/files/comic"),
  );
  await second.context.setOffline(false);
  assert.ok((await queued).ok());

  await first.page
    .locator("#shelf")
    .getByText("Drive test", { exact: true })
    .click();
  await first.page
    .locator("#page-count")
    .filter({ hasText: "Page 3 / 3" })
    .waitFor();
  console.log(
    "Drive upload, cross-browser download, page sync, and offline retry passed.",
  );
} finally {
  await Promise.all(contexts.map((context) => context.close()));
  await server.httpServer.close();
}

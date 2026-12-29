import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, resolve, sep } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from "@zip.js/zip.js";
import { PDFDocument, cmyk } from "pdf-lib";
import { chromium, webkit } from "playwright";

const DIST_DIR = resolve("dist");
const MODEL_PATH = resolve("mobile/assets/folio-panel-model.onnx");
const MODEL_URL =
  "https://huggingface.co/Gunnm92/comic-panel-bubble-detection-yolo13n/resolve/891e15bc042279aab8718861e514805ec2dd23bd/onnx/yolo13n_panel-bubble_det_640_op18.onnx";
const ORIGIN = "https://localhost";
const DIR = ".test-data/android-reader";
mkdirSync(DIR, { recursive: true });

// Mirror Capacitor WebViewLocalServer.java MIME resolution (no COOP/COEP, no SW).
const MIME_BY_EXT = new Map([
  [".html", "text/html"],
  [".js", "application/javascript"],
  [".mjs", "application/javascript"],
  [".wasm", "application/wasm"],
  [".css", "text/css"],
  [".json", "application/json"],
  [".webmanifest", "application/manifest+json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".pfb", "application/octet-stream"],
  [".bcmap", "application/octet-stream"],
  [".icc", "application/vnd.iccprofile"],
]);

function resolveDistFile(pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const candidate = resolve(DIST_DIR, "." + safePath);
  if (candidate !== DIST_DIR && !candidate.startsWith(DIST_DIR + sep)) {
    return null;
  }
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }
  // Capacitor html5mode fallback for extensionless routes only.
  const lastSegment = safePath.split("/").pop() || "";
  if (!lastSegment.includes(".")) {
    return resolve(DIST_DIR, "index.html");
  }
  return null;
}

function attachLocalServer(context, recorded) {
  return context.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const file = resolveDistFile(url.pathname);
    if (!file) {
      recorded.missing.push(url.pathname);
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    const ext = extname(file).toLowerCase();
    const contentType = MIME_BY_EXT.get(ext) || "application/octet-stream";
    recorded.served.push({ path: url.pathname, contentType });
    await route.fulfill({
      status: 200,
      contentType,
      headers: { "Cache-Control": "no-cache" },
      body: readFileSync(file),
    });
  });
}

// Build synthetic CBZ, CMYK PDF, and optional RAR5 CBR fixtures.
const frames = [
  [22, 26, 265, 406, "#edbd9d"],
  [313, 26, 265, 406, "#b9d9cd"],
  [22, 468, 313, 406, "#abcdf0"],
  [361, 468, 217, 406, "#edda9f"],
];
const grid = (background) =>
  `<rect width="600" height="900" fill="${background}"/>` +
  frames
    .map(
      ([x, y, w, h, fill], i) => `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="#222" stroke-width="4"/>
    <path d="M${x + 20} ${y + h - 30}l50 -190 60 135 40 -80 30 135z" fill="#546477"/>
    <ellipse cx="${x + w - 65}" cy="${y + 48}" rx="55" ry="34" fill="white" stroke="#242424" stroke-width="3"/>
    <text x="${x + w - 65}" y="${y + 54}" text-anchor="middle" fill="#151515" font-family="Arial" font-size="22">Panel ${i + 1}</text>`,
    )
    .join("");
const splash = `<rect width="600" height="900" fill="#162943"/>
  <path d="M0 250L600 150 600 620 0 790Z" fill="#bf533b"/>
  <circle cx="320" cy="390" r="150" fill="#ffe29b"/>`;

const zip = new ZipWriter(new Uint8ArrayWriter());
const pdf = await PDFDocument.create();
for (const [i, art] of [grid("white"), splash].entries()) {
  const png = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">${art}</svg>`,
  )
    .render()
    .asPng();
  writeFileSync(`${DIR}/${i + 1}.png`, png);
  await zip.add(`${i + 1}.png`, new Uint8ArrayReader(png));
  const page = pdf.addPage([600, 900]);
  // DeviceCMYK triggers pdf.worker.min.mjs fetchSync for qcms_bg.wasm and CGATS001Compat-v2-micro.icc.
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 600,
    height: 900,
    color: cmyk(0.05, 0.02, 0.0, 0.0),
  });
  page.drawImage(await pdf.embedPng(png), { width: 600, height: 900 });
}
writeFileSync(`${DIR}/AndroidFrames.cbz`, await zip.close());
writeFileSync(`${DIR}/AndroidFrames.pdf`, await pdf.save());
const formats = ["CBZ", "PDF"];
const rar = process.env.RAR || "C:/Program Files/WinRAR/Rar.exe";
if (existsSync(rar)) {
  execFileSync(
    rar,
    ["a", "-s", "-ma5", "-ep", "-inul", "AndroidFrames.rar", "1.png", "2.png"],
    { cwd: DIR },
  );
  copyFileSync(`${DIR}/AndroidFrames.rar`, `${DIR}/AndroidFrames.cbr`);
  formats.push("CBR");
} else {
  console.log("Skipping CBR in android-reader: set RAR to rar executable");
}

assert.ok(existsSync(DIST_DIR), "Run npm run build before android-reader test");
const modelBytes = existsSync(MODEL_PATH) ? readFileSync(MODEL_PATH) : null;
const engine = process.env.WEBKIT ? webkit : chromium;
const launchArgs =
  !process.env.WEBKIT && process.platform === "win32"
    ? { channel: "msedge" }
    : {};

// 1. Offline-first Capacitor https://localhost test (no SW, no COOP/COEP).
{
  const context = await engine.launchPersistentContext("", {
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    serviceWorkers: "block",
    ...launchArgs,
  });
  const recorded = { served: [], missing: [], modelRequests: 0 };
  const errors = [];
  let modelMode = "fail";
  try {
    await attachLocalServer(context, recorded);
    await context.route(MODEL_URL, async (route) => {
      recorded.modelRequests++;
      if (modelMode === "fail") {
        await route.abort("failed");
      } else if (modelMode === "truncated") {
        await route.fulfill({
          status: 200,
          contentType: "application/octet-stream",
          body: Buffer.alloc(1024),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/octet-stream",
          body: modelBytes,
        });
      }
    });

    const tab = await context.newPage();
    tab.on("pageerror", (e) => errors.push(e.message));
    tab.setDefaultTimeout(20000);
    await tab.goto(`${ORIGIN}/`);

    const env = await tab.evaluate(() => ({
      origin: location.origin,
      isSecureContext,
      crossOriginIsolated,
      hasCaches: typeof caches !== "undefined",
      hasSwController: !!navigator.serviceWorker?.controller,
    }));
    assert.equal(env.origin, ORIGIN);
    assert.equal(env.isSecureContext, true);
    assert.equal(env.crossOriginIsolated, false);
    assert.equal(env.hasCaches, true);
    assert.equal(env.hasSwController, false);

    await tab.setInputFiles(
      "#files",
      formats.map((f) => `${DIR}/AndroidFrames.${f.toLowerCase()}`),
    );
    const book = (format) => tab.locator("article").filter({ hasText: format });
    for (const format of formats) {
      await book(format).waitFor();
    }

    // Exercise every format offline with model unreachable -> gutters & full-page fallback.
    for (const format of formats) {
      await book(format).locator("button").first().click();
      await tab.locator('img[alt="Page 1"]').waitFor();
      await tab.locator("#guide:enabled").waitFor();

      await tab.click("#guide");
      await tab
        .locator("#panel-count")
        .getByText("Panel 1 / 4", { exact: true })
        .waitFor();
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "gutters",
        `${format} should fall back to gutters when model is offline`,
      );

      // Verify LTR/RTL toggle, page jump, and zoom controls.
      await tab.click("#direction");
      assert.equal(await tab.innerText("#direction"), "Right to left");
      await tab.click("#plus");
      assert.equal(await tab.innerText("#fit"), "150%");
      await tab.click("#fit");
      assert.equal(await tab.innerText("#fit"), "Fit");

      await tab.click("#page-picker");
      await tab.locator("#jump").fill("2");
      await tab.locator("#jump").press("Enter");
      await tab.locator('img[alt="Page 2"]').waitFor();
      await tab
        .locator("#panel-count")
        .getByText("No clear panels", { exact: true })
        .waitFor();
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "page",
        `${format} splash page should fall back to full page`,
      );

      // Reset to page 1 & LTR, close reader.
      await tab.click("#page-picker");
      await tab.locator("#jump").fill("1");
      await tab.locator("#jump").press("Enter");
      await tab.locator('img[alt="Page 1"]').waitFor();
      await tab.click("#direction");
      await tab.click("#guide");
      await tab.click("#back");
      await tab.locator("#library").waitFor();
    }

    // Verify Capacitor https://localhost asset resolution.
    const paths = new Set(recorded.served.map((r) => r.path));
    assert.deepEqual(
      recorded.missing,
      [],
      `Unexpected 404s under ${ORIGIN}: ${recorded.missing.join(", ")}`,
    );
    assert.ok(
      [...paths].some((p) => /^\/assets\/pdf\.worker\.min-.*\.mjs$/.test(p)),
      "PDF.js .mjs worker must be loaded from /assets/",
    );
    assert.ok(
      paths.has("/pdf/wasm/qcms_bg.wasm"),
      "DeviceCMYK PDF must load /pdf/wasm/qcms_bg.wasm",
    );
    assert.ok(
      paths.has("/pdf/iccs/CGATS001Compat-v2-micro.icc"),
      "DeviceCMYK PDF must load /pdf/iccs/CGATS001Compat-v2-micro.icc",
    );
    assert.ok(
      [...paths].some((p) => /^\/assets\/panel-worker-.*\.js$/.test(p)),
      "panel-worker must be loaded from /assets/",
    );
    if (formats.includes("CBR")) {
      assert.ok(
        paths.has("/libarchive/worker-bundle.js"),
        "CBR must load /libarchive/worker-bundle.js",
      );
      assert.ok(
        paths.has("/libarchive/libarchive.wasm"),
        "CBR must load /libarchive/libarchive.wasm",
      );
      assert.ok(
        ![...paths].some((p) => /^\/assets\/worker-bundle-/.test(p)),
        "CBR must not request duplicate /assets/worker-bundle-*.js",
      );
    }
    const mimeByPath = new Map(
      recorded.served.map((r) => [r.path, r.contentType]),
    );
    for (const [p, ct] of mimeByPath) {
      if (p.endsWith(".mjs") || p.endsWith(".js")) {
        assert.equal(ct, "application/javascript", `Wrong MIME for ${p}: ${ct}`);
      } else if (p.endsWith(".wasm")) {
        assert.equal(ct, "application/wasm", `Wrong MIME for ${p}: ${ct}`);
      }
    }
    console.log(
      `Capacitor https://localhost offline asset resolution (${formats.join("/")}, CMYK PDF, no SW, no COOP/COEP) PASS`,
    );

    // 2. Model download validation + CacheStorage persistence + offline cache hit.
    if (modelBytes) {
      modelMode = "truncated";
      await tab.evaluate(async (url) => {
        const c = await caches.open("folio.models");
        await c.put(url, new Response(new Uint8Array(512)));
      }, MODEL_URL);

      await book("CBZ").locator("button").first().click();
      await tab.locator('img[alt="Page 1"]').waitFor();
      await tab.click("#guide");
      await tab
        .locator("#panel-count")
        .getByText("Panel 1 / 4", { exact: true })
        .waitFor();
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "gutters",
        "Incomplete cached model must be rejected and fall back to gutters",
      );
      assert.equal(
        await tab.evaluate(async (url) => {
          const c = await caches.open("folio.models");
          return (await c.match(url)) !== undefined;
        }, MODEL_URL),
        false,
        "Incomplete cached model must be deleted from folio.models",
      );
      await tab.click("#back");
      await tab.locator("#library").waitFor();

      // Now fulfill the real 10MB model bytes once and verify ORT WASM runs and caches.
      modelMode = "real";
      recorded.modelRequests = 0;
      await book("CBZ").locator("button").first().click();
      await tab.locator('img[alt="Page 1"]').waitFor();
      await tab.click("#guide");
      await tab
        .locator("#panel-count")
        .getByText(/^Panel \d+ \/ \d+$/)
        .waitFor();
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "yolo",
        "Valid model download must run ORT WASM and produce yolo panels",
      );
      assert.equal(recorded.modelRequests, 1);
      const cachedLen = await tab.evaluate(async (url) => {
        const c = await caches.open("folio.models");
        const res = await c.match(url);
        return res ? (await res.arrayBuffer()).byteLength : 0;
      }, MODEL_URL);
      assert.equal(
        cachedLen,
        modelBytes.byteLength,
        "Cached model must retain full byte length after InferenceSession.create",
      );
      assert.ok(
        recorded.served.some((r) =>
          /^\/assets\/ort-wasm-simd-threaded-.*\.wasm$/.test(r.path),
        ),
        "ORT WASM must be loaded from /assets/",
      );
      assert.ok(
        !recorded.served.some((r) => /ort-wasm-simd-threaded.*\.mjs$/.test(r.path)),
        "ORT must use bundled JS loader without dynamic .mjs fetch",
      );

      // Reopen book with model network blocked -> must hit CacheStorage with 0 requests.
      modelMode = "fail";
      recorded.modelRequests = 0;
      await tab.click("#back");
      await tab.locator("#library").waitFor();
      // Navigate to a fresh page load so in-memory panelCache is cleared.
      await tab.goto(`${ORIGIN}/`);
      await book("CBZ").locator("button").first().click();
      await tab.locator('img[alt="Page 1"]').waitFor();
      await tab.click("#guide");
      await tab
        .locator("#panel-count")
        .getByText(/^Panel \d+ \/ \d+$/)
        .waitFor();
      assert.equal(
        await tab.locator("#stage").getAttribute("data-panel-source"),
        "yolo",
        "Cached model must work offline across reloads",
      );
      assert.equal(
        recorded.modelRequests,
        0,
        "Cached model must not hit network",
      );
      console.log(
        "Model download validation, ORT WASM single-thread, CacheStorage persistence and offline reuse PASS",
      );
    } else {
      console.log("Skipping real ONNX model test: mobile/assets/folio-panel-model.onnx missing");
    }

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// 3. Verify panel-yolo.ts degrades safely when CacheStorage (self.caches) is undefined.
if (modelBytes) {
  const context = await engine.launchPersistentContext("", {
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    serviceWorkers: "block",
    ...launchArgs,
  });
  const recorded = { served: [], missing: [], modelRequests: 0 };
  const errors = [];
  try {
    await attachLocalServer(context, recorded);
    await context.route(MODEL_URL, async (route) => {
      recorded.modelRequests++;
      await route.fulfill({
        status: 200,
        contentType: "application/octet-stream",
        body: modelBytes,
      });
    });
    // Strip `caches` inside the worker before module evaluation.
    await context.route(/\/assets\/panel-worker-.*\.js$/, async (route) => {
      const url = new URL(route.request().url());
      const file = resolveDistFile(url.pathname);
      const body =
        'Object.defineProperty(globalThis,"caches",{value:undefined,configurable:true});\n' +
        readFileSync(file, "utf8");
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        headers: { "Cache-Control": "no-cache" },
        body,
      });
    });

    const tab = await context.newPage();
    tab.on("pageerror", (e) => errors.push(e.message));
    tab.setDefaultTimeout(20000);
    await tab.goto(`${ORIGIN}/`);
    await tab.setInputFiles("#files", `${DIR}/AndroidFrames.cbz`);
    await tab.locator("article").filter({ hasText: "CBZ" }).locator("button").first().click();
    await tab.locator('img[alt="Page 1"]').waitFor();
    await tab.click("#guide");
    await tab
      .locator("#panel-count")
      .getByText(/^Panel \d+ \/ \d+$/)
      .waitFor();
    assert.equal(
      await tab.locator("#stage").getAttribute("data-panel-source"),
      "yolo",
      "YOLO download/inference must still succeed when self.caches is undefined",
    );
    assert.equal(recorded.modelRequests, 1);
    assert.deepEqual(errors, []);
    console.log("Missing CacheStorage (self.caches === undefined) guard PASS");
  } finally {
    await context.close();
  }
}

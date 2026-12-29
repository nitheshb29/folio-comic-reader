import test from "node:test";
import assert from "node:assert/strict";
import {
  ByteBoundedBlobCache,
  ComicFormatError,
  LIMITS,
  clampIndex,
  compareNaturalPaths,
  detectComicFormatBytes,
  isComicImagePath,
  normalizeArchivePath,
  openCbzBuffer,
  parseFileMeta,
  resolvePortSymbol,
  sniffImageMime,
} from "./reference-port.mjs";
import { createZip, encodeRgbaPng } from "./generate-fixtures.mjs";

const { fn: normalizePath } = resolvePortSymbol("normalizeArchivePath", normalizeArchivePath);
const { fn: isImagePath } = resolvePortSymbol("isComicImagePath", isComicImagePath);
const { fn: comparePaths } = resolvePortSymbol("compareNaturalPaths", compareNaturalPaths);
const { fn: sniffMime } = resolvePortSymbol("sniffImageMime", sniffImageMime);
const { fn: parseMeta } = resolvePortSymbol("parseFileMeta", parseFileMeta);
const { fn: clampPageIndex } = resolvePortSymbol("clampIndex", clampIndex);

test("format LIMITS match web source constants", () => {
  assert.deepEqual(LIMITS, {
    maxPages: 5_000,
    maxArchiveEntries: 10_000,
    maxCbzFileBytes: 2 * 1024 * 1024 * 1024,
    maxCbrFileBytes: 256 * 1024 * 1024,
    maxPdfFileBytes: 1 * 1024 * 1024 * 1024,
    maxPageBlobBytes: 50 * 1024 * 1024,
    maxCbrCacheBytes: 24 * 1024 * 1024,
    maxPdfCanvasSide: 4_096,
    maxPdfCanvasPixels: 12_000_000,
    pdfRangeChunkSize: 256 * 1024,
  });
});

test("normalizeArchivePath converts backslashes and strips leading ./ and /", () => {
  assert.equal(normalizePath("chapter_1\\001.png"), "chapter_1/001.png");
  assert.equal(normalizePath("./pages/02.jpg"), "pages/02.jpg");
  assert.equal(normalizePath("///nested/03.webp"), "nested/03.webp");
});

test("isComicImagePath accepts supported extensions and ignores OS/hidden junk", () => {
  for (const ok of [
    "1.jpg",
    "dir/2.JPEG",
    "3.png",
    "4.webp",
    "5.gif",
    "6.avif",
    "7.bmp",
    "./ch1\\page_01.PNG",
  ]) {
    assert.equal(isImagePath(ok), true, `Expected valid image path: ${ok}`);
  }
  for (const bad of [
    "",
    "folder/",
    "__MACOSX/1.png",
    "nested/__MACOSX/._page.jpg",
    ".hidden.png",
    "ch1/._001.png",
    "Thumbs.db",
    "ch1/desktop.ini",
    ".DS_Store",
    ".nomedia",
    "ComicInfo.xml",
    "readme.txt",
    "page.tiff",
  ]) {
    assert.equal(isImagePath(bad), false, `Expected ignored path: ${bad}`);
  }
});

test("compareNaturalPaths sorts numbers naturally, handles leading zeros and nested dirs", () => {
  const unsorted = [
    "ch2/10.png",
    "ch1/2.png",
    "ch1/10.png",
    "ch1/1.png",
    "ch10/1.png",
    "ch2/02.png",
    "ch2/2.png",
  ];
  const sorted = [...unsorted].sort(comparePaths);
  assert.deepEqual(sorted, [
    "ch1/1.png",
    "ch1/2.png",
    "ch1/10.png",
    "ch2/2.png",
    "ch2/02.png",
    "ch2/10.png",
    "ch10/1.png",
  ]);
});

test("detectComicFormatBytes identifies CBZ, CBR v4/v5, PDF offset, and error codes", () => {
  assert.equal(detectComicFormatBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04]), "x.bin"), "cbz");
  assert.equal(detectComicFormatBytes(Buffer.from([0x50, 0x4b, 0x05, 0x06]), "x.bin"), "cbz");
  assert.equal(
    detectComicFormatBytes(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), "x.cbr"),
    "cbr",
  );
  assert.equal(
    detectComicFormatBytes(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), "x.cbr"),
    "cbr",
  );
  const pdfWithPreamble = Buffer.concat([Buffer.alloc(512, 0x20), Buffer.from("%PDF-1.7")]);
  assert.equal(detectComicFormatBytes(pdfWithPreamble, "x.pdf"), "pdf");

  assert.throws(
    () => detectComicFormatBytes(Buffer.alloc(0), "a.cbz"),
    (err) => err instanceof ComicFormatError && err.code === "empty-file",
  );
  assert.throws(
    () => detectComicFormatBytes(Buffer.from([0x50, 0x4b, 0x07, 0x08]), "a.cbz"),
    (err) => err instanceof ComicFormatError && err.code === "multipart-unsupported",
  );
  assert.throws(
    () => detectComicFormatBytes(Buffer.from("bad"), "a.cbz"),
    (err) => err instanceof ComicFormatError && err.code === "corrupt-file",
  );
  assert.throws(
    () => detectComicFormatBytes(Buffer.from("bad"), "a.cbr"),
    (err) => err instanceof ComicFormatError && err.code === "corrupt-file",
  );
  assert.throws(
    () => detectComicFormatBytes(Buffer.from("bad"), "a.pdf"),
    (err) => err instanceof ComicFormatError && err.code === "corrupt-file",
  );
  assert.throws(
    () => detectComicFormatBytes(Buffer.from("video"), "movie.mp4"),
    (err) => err instanceof ComicFormatError && err.code === "unsupported-format",
  );
});

test("sniffImageMime detects magic bytes regardless of extension and falls back to extension", () => {
  assert.equal(sniffMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), "page.png"), "image/jpeg");
  assert.equal(
    sniffMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "page.jpg"),
    "image/png",
  );
  assert.equal(sniffMime(Buffer.from("GIF89a"), "page.bin"), "image/gif");
  assert.equal(sniffMime(Buffer.from("RIFF1234WEBP"), "page.bin"), "image/webp");
  assert.equal(sniffMime(Buffer.from("\x00\x00\x00\x1cftypavif"), "page.bin"), "image/avif");
  assert.equal(sniffMime(Uint8Array.from([0x42, 0x4d, 0x00, 0x00]), "page.bin"), "image/bmp");
  assert.equal(sniffMime(Uint8Array.from([0x01, 0x02, 0x03]), "page.webp"), "image/webp");
  assert.equal(sniffMime(Uint8Array.from([0x01, 0x02, 0x03]), "page.txt"), null);
});

test("ByteBoundedBlobCache enforces byte cap, promotes on get, and skips oversized items", () => {
  const cache = new ByteBoundedBlobCache(10);
  cache.set(1, { size: 4 });
  cache.set(2, { size: 4 });
  assert.equal(cache.get(1)?.size, 4); // 1 is now MRU, 2 is LRU
  cache.set(3, { size: 5 }); // evicts 2 (4 + 5 <= 10)
  assert.equal(cache.get(2), undefined);
  assert.equal(cache.get(1)?.size, 4);
  assert.equal(cache.get(3)?.size, 5);
  cache.set(4, { size: 11 }); // exceeds maxBytes -> ignored
  assert.equal(cache.get(4), undefined);
  cache.set(5, { size: 0 }); // empty -> ignored
  assert.equal(cache.get(5), undefined);
});

test("parseFileMeta and clampIndex match storage invariants", () => {
  assert.deepEqual(
    parseMeta("Orbit_-_A_journey__vol_30.cbz"),
    { title: "Orbit - A journey vol 30", format: "CBZ" },
  );
  assert.deepEqual(parseMeta("___ .PDF"), { title: "___ .PDF", format: "PDF" });
  assert.throws(() => parseMeta("movie.mp4"), /Choose a CBZ, CBR, or PDF/);

  assert.equal(clampPageIndex(-5, 10), 0);
  assert.equal(clampPageIndex(99, 10), 9);
  assert.equal(clampPageIndex(3.8, 10), 3);
  assert.equal(clampPageIndex(Number.NaN, 10), 0);
  assert.equal(clampPageIndex(0, 0), 0);
});

test("openCbzBuffer rejects out-of-range page index and invalid image payload", () => {
  const validPng = encodeRgbaPng(4, 4, new Uint8ClampedArray(4 * 4 * 4).fill(255));
  const cbz = createZip([
    { name: "1.png", data: validPng },
    { name: "2.jpg", data: Buffer.from("") }, // 0-byte skipped
  ]);
  const comic = openCbzBuffer(cbz, "sample.cbz");
  assert.equal(comic.count, 1);
  assert.throws(
    () => comic.extractPage(1),
    (err) => err instanceof ComicFormatError && err.code === "invalid-page-index",
  );
  assert.throws(
    () => comic.extractPage(-1),
    (err) => err instanceof ComicFormatError && err.code === "invalid-page-index",
  );
});

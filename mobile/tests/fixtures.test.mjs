import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES_DIR,
  buildAllFixtures,
  decodeRgbaPng,
  sha256Hex,
} from "./generate-fixtures.mjs";
import {
  ComicFormatError,
  openCbzBuffer,
  parseFileMeta,
  resolvePortSymbol,
} from "./reference-port.mjs";

const { fn: parseMeta } = resolvePortSymbol("parseFileMeta", parseFileMeta);

test("synthetic fixtures on disk match deterministic generator manifest", () => {
  const manifestPath = join(FIXTURES_DIR, "manifest.json");
  assert.ok(existsSync(manifestPath), "Run node tests/generate-fixtures.mjs first");
  const diskManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const expectedSpecs = buildAllFixtures();
  assert.equal(diskManifest.fixtures.length, expectedSpecs.length);

  for (const spec of expectedSpecs) {
    const filePath = join(FIXTURES_DIR, spec.filename);
    assert.ok(existsSync(filePath), `Missing fixture ${spec.filename}`);
    const onDisk = readFileSync(filePath);
    assert.equal(
      sha256Hex(onDisk),
      sha256Hex(spec.bytes),
      `Fixture ${spec.filename} drifted from generate-fixtures.mjs`,
    );
  }
});

test("valid synthetic CBZ fixtures parse, sort naturally, ignore junk, and contain decodable images", () => {
  const specs = buildAllFixtures().filter((s) => s.kind === "valid-cbz");
  assert.equal(specs.length, 4);

  for (const spec of specs) {
    const bytes = readFileSync(join(FIXTURES_DIR, spec.filename));
    const meta = parseMeta(spec.filename);
    assert.equal(meta.format, "CBZ");
    assert.equal(meta.title, spec.expectedTitle);

    const comic = openCbzBuffer(bytes, spec.filename);
    assert.equal(comic.count, spec.expectedPages.length);
    assert.deepEqual(comic.pages, spec.expectedPages);

    for (let i = 0; i < comic.count; i++) {
      const page = comic.extractPage(i);
      assert.ok(page.bytes.length > 0);
      if (page.mime === "image/png") {
        const decoded = decodeRgbaPng(page.bytes);
        assert.ok(decoded.width > 0 && decoded.height > 0);
        assert.equal(decoded.data.length, decoded.width * decoded.height * 4);
      } else if (page.mime === "image/bmp") {
        assert.equal(page.bytes.subarray(0, 2).toString("ascii"), "BM");
      } else {
        assert.fail(`Unexpected synthetic page mime ${page.mime}`);
      }
    }
  }
});

test("negative synthetic fixtures trigger exact original ComicFormatError codes", () => {
  const specs = buildAllFixtures().filter((s) => s.kind === "error");
  assert.equal(specs.length, 6);

  for (const spec of specs) {
    const bytes = readFileSync(join(FIXTURES_DIR, spec.filename));
    assert.throws(
      () => openCbzBuffer(bytes, spec.filename),
      (err) => {
        assert.ok(err instanceof ComicFormatError, `Expected ComicFormatError for ${spec.filename}`);
        assert.equal(err.code, spec.expectedError, `Wrong error code for ${spec.filename}`);
        return true;
      },
    );
  }
});

# Folio Expo Port — Regression Tests & Synthetic CBZ Fixtures

Zero-dependency Node.js regression suite and deterministic synthetic CBZ fixtures for validating 1:1 behavioral parity with the Folio web app (`0.4.3`).

## Contents

- [PARITY_MATRIX.md](./PARITY_MATRIX.md) — 1:1 behavioral specification mapping web sources to Expo/RN targets and test status.
- [generate-fixtures.mjs](./generate-fixtures.mjs) — Pure-Node PNG/BMP/ZIP/CBZ generator (no user comics, no external packages).
- [reference-port.mjs](./reference-port.mjs) — Reference implementation of Folio's core algorithms + optional `FOLIO_PORT_ADAPTER` loader.
- [fixtures.test.mjs](./fixtures.test.mjs) — Verifies all synthetic CBZ and negative fixtures on disk.
- [formats-parity.test.mjs](./formats-parity.test.mjs) — Format detection, limits, natural path sorting, MIME sniffing, LRU cache, metadata parsing.
- [guided-parity.test.mjs](./guided-parity.test.mjs) — Gutter detector, speech-balloon framing on `guided-panels-sample.cbz`, RTL ordering, YOLO decoding.
- [reader-state-parity.test.mjs](./reader-state-parity.test.mjs) — Zoom clamp/fit math, panel-to-page turns (`fromEnd`), RTL swipes/keys, 96-entry cache LRU.
- [sync-protocol-parity.test.mjs](./sync-protocol-parity.test.mjs) — Pairing code/PIN/secret derivation, AES-256-GCM mailbox AAD encryption, transfer validation, progress reconciliation.

## Synthetic Device Fixtures (`tests/fixtures/`)

Regenerate deterministically at any time:

```sh
node tests/generate-fixtures.mjs
```

| Fixture | Purpose on iOS Simulator / Device |
|---|---|
| `Orbit - A journey through space and time - Volume thirty.cbz` | 3 PNG pages stored out of order (`10.png`, `2.png`, `1.png`) + `__MACOSX`, `.DS_Store`, `Thumbs.db`, `desktop.ini`, `.nomedia`, `notes.txt`, `0byte.png`. Verifies natural sort, ignored junk, long title ellipsis, cover thumbnail, and resume progress. |
| `guided-panels-sample.cbz` | 4 pages: (1) 4-panel light gutter grid with top-right speech balloons, (2) full-bleed splash (`No clear panels`), (3) `#080808` dark paper 4-panel grid, (4) 6-panel staggered layout for RTL column-order verification. |
| `Nested_Folders_Mix.cbz` | Underscore-to-space title (`Nested Folders Mix`), `\` and `./` path normalization, mixed `.PNG`/`.png`/`.bmp`, hidden `.hidden.png` exclusion. |
| `aspect-and-zoom-stress.cbz` | Wide spread (`1200×400`), tall strip (`400×1600`), and edge-bordered portrait (`600×900`) for fit/zoom/pan checks. |
| `empty.cbz`, `no-pages.cbz`, `corrupt-header.cbz`, `encrypted-flag.cbz`, `multipart-header.cbz`, `unsupported.mp4` | Negative import tests verifying exact `ComicFormatError` handling without crashing or adding broken shelf items. |

## Running the Regression Tests

Run against the reference spec and generated fixtures (Node 24+):

```sh
node --test tests/*.test.mjs
```

### Testing Against the Live Expo Port Modules

Once the Expo RN port exposes pure TypeScript/JS modules (e.g., `normalizeArchivePath`, `isComicImagePath`, `compareNaturalPaths`, `sniffImageMime`, `detectPanels`, `orderPanels`, `yoloLayout`, `parseFileMeta`, `clampIndex`, `sanitizeTitle`, `parseControlMessage`, `reconcileBookProgress`, `clampZoom`, `computeViewportLayout`, `swipeDeltaToTurn`, `keyToTurn`), export them from an adapter module and run:

```sh
FOLIO_PORT_ADAPTER=/abs/path/to/port-adapter.mjs node --test tests/*.test.mjs
```

## Device Verification Commands (Expo)

Per `AGENTS.md`, run on the Expo project once implementation is ready:

```sh
npx @expo/agent-cli typecheck
npx @expo/agent-cli lint
npx @expo/agent-cli dev --ios
npx @expo/agent-cli smoke --ios
```


# Folio for Windows

Folio's native Windows app is a Rust executable. It draws the Folio interface with `egui` and uses Windows APIs for PDF rendering, file selection, and camera capture. Its library and saved pages are stored in `%LOCALAPPDATA%\Folio`.

## Build on Windows

Install stable Rust and the Windows C/C++ build tools for your Rust toolchain. From the repository root, build the Windows app with the bundled on-device panel model.

```powershell
cargo build --locked --release --manifest-path desktop/Cargo.toml
```

The build writes `desktop\target\release\Folio.exe`. Launch it from Explorer or pass one or more comic paths on the command line. The app can read imported comics and detect panels offline. Device pairing and syncing need a connection to the Folio service.

## Development checks

```powershell
cargo test --locked --release --manifest-path desktop/Cargo.toml
```

Use `FOLIO_DATA_DIR` for an isolated library and `FOLIO_SYNC_ORIGIN` to aim device pairing at a local Folio sync backend. The reader uses the same SHA-256 file IDs, page ordering, and sync protocol as the web client. Import the original files or pair devices to copy books into the Windows library.

## Assets

Folio's artwork comes from the web client. See the [Manrope font license](assets/OFL-Manrope.txt) and [Lucide icon license](assets/LICENSE-Lucide.txt). Guided reading uses the model identified in [folio-panel-model.NOTICE](assets/folio-panel-model.NOTICE) under the [Apache 2.0 license](../LICENSE).

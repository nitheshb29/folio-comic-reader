<div align="center">
  <img src="public/192.png" width="96" height="96" alt="Folio icon">
  <h1>Folio</h1>
  <p><strong>Your comics, from Windows to iPhone.</strong></p>
  <p>An offline comic reader for your own CBZ, CBR, and PDF files, with guided panel reading and optional device pairing.</p>
  <p><a href="https://github.com/nitheshb29/folio-comic-reader/releases/download/windows-v0.4.5/Folio.exe"><strong>Download for Windows (x64)</strong></a> · <a href="https://github.com/nitheshb29/folio-comic-reader/releases/download/android-v0.4.3/Folio-0.4.3-release.apk"><strong>Download for Android (APK)</strong></a> · <a href="https://folio-comic-reader.pages.dev/">Open Folio in your browser</a> · <a href="mobile/">iOS app source</a> · <a href="#run-from-source">Run from source</a> · <a href="CONTRIBUTING.md">Contribute</a></p>
  <p>Free beta · Apache-2.0</p>
</div>

## Read your comics

1. **Open Folio and import a comic.** On Windows, download and double-click `Folio.exe`. On iPhone, open Folio in Safari and use **Share → Add to Home Screen**. Choose your own DRM-free CBZ, CBR, or PDF.
2. **Read at your pace.** Browse by full page or select **Guided** to move through panels one at a time. Use the reader arrows, swipe, or use your keyboard. Choose a left-to-right or right-to-left reading direction.
3. **Take your shelf offline.** If you use Folio in a browser, let it finish preparing its offline files. Open a book from the shelf to return to your saved page.
4. **Pick up on a second device.** Open **Pair devices** in Folio on both devices and confirm the matching code. Keep both apps open, preferably on the same Wi-Fi, while they copy missing books directly between devices. Once paired, the two devices can exchange saved page numbers when online.

## Features

| Feature | How it works |
| --- | --- |
| **Guided reading** | Moves the view panel by panel. Detection runs on your device and can use speech balloons to expand a panel crop. Switch to **Full page** at any time. |
| **Page controls** | Jump from the page counter, pinch or use the zoom buttons, drag to pan, and select **Fit** to reset. On desktop, arrow keys navigate and **+**, **−**, and **0** control zoom. |
| **Offline library** | Stores imported files using browser storage and restores your last saved page. Keep your original files. Clearing site data or browser storage eviction can remove local books and progress. |
| **Optional pairing** | Copies missing books directly between two devices and syncs encrypted page positions through the Folio service. Pairing works without email signup. |
| **Optional Google Drive library** | Stores comics you upload and their page positions in your own Google Drive. Connect the same Google account in each browser. Downloaded comics open offline. |

### Beta limits

- The web app can download about 10 MB of model weights from Hugging Face on the first guided session. The Windows download includes the model. Folio can fall back to gutter detection. Pages that Folio cannot confidently sequence stay in full-page view.
- Pairing supports two devices. Interrupted copies restart on reconnect, and deleting a book on one device can cause it to be copied back. Sync shares the page number across devices. Direct transfer has no relay fallback.
- Current import limits are 256 MiB for CBR, 2 GiB for CBZ, and 1 GiB for PDF. Actual capacity also depends on available browser storage.

See [data and privacy](PRIVACY.md) for browser storage, model downloads, and pairing.

### Use Google Drive

On a Folio site with Drive enabled, select **Drive → Connect Google Drive**. Import your comics into Folio and choose **Upload local comics** to copy them to the **Folio Comics** folder in My Drive. On another browser, connect the same Google account and download a comic to start reading at your saved page. Your comic files count toward your own Google storage quota. Downloads remain on the device after disconnecting. You can manage the cloud copies in Google Drive.


## Android app

Download the signed [Folio 0.4.3 APK](https://github.com/nitheshb29/folio-comic-reader/releases/download/android-v0.4.3/Folio-0.4.3-release.apk) to install it directly on Android. It uses the same reader as the web version, works offline, and includes Android's native file picker, Back button handling, and device pairing support.

See the [Android build and testing guide](docs/android.md) for APK builds and emulator setup.

## iOS app

The [mobile folder](mobile/) contains the source code for an experimental iPhone app built with React Native and Expo. Follow the [Expo Go setup guide](mobile/README.md) to try it on your iPhone. For a version you can use without a development server, open Folio in Safari.

## Run from source

Use Node.js 24 with npm.

```sh
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Open **http://127.0.0.1:4173**. Reuse the same browser profile, host, and port to see the same library. Use `npm run dev` for frontend changes. The production preview is the one to use for checking the offline cache.

### Run pairing locally

Pairing uses a Cloudflare Pages Function with a D1 database. For a fresh clone, copy `wrangler.example.jsonc` to `wrangler.jsonc`. The example database ID is for local emulation. Keep any deployment-specific Wrangler file in your local checkout.

```sh
npm run build
npx wrangler d1 execute DB --local --file=schema.sql
npx wrangler pages dev dist
```

Open **http://localhost:8788** to use the local reader and pairing API. See the [test guide](CONTRIBUTING.md#tests) for automated checks.

## Project layout

| Path | Contents |
| --- | --- |
| `src/` | Reader, library, guided mode, and sync client |
| `functions/api/sync.js` and `schema.sql` | Pairing and progress endpoint with its D1 schema |
| `assets.mjs` and `cache.mjs` | Decoder setup, distribution notices, and offline cache generation |
| `tests/` | Browser and pairing tests using generated comics |
| [`docs/adr/`](docs/adr/) | Project decisions about offline reading, sync, and licensing |

### Enable Google Drive on your deployment

1. Enable the Google Drive API in a Google Cloud project and configure the OAuth consent screen. Use the `https://www.googleapis.com/auth/drive.file` scope.
2. Create a **Web application** OAuth client. Add `https://YOUR-FOLIO-SITE/api/drive?action=callback` as an authorized redirect URI. For local Pages development, also add `http://localhost:8788/api/drive?action=callback`.
3. Set `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET`, and `DRIVE_SESSION_KEY` in the Pages environment. Generate the session key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Keep the client secret and session key in encrypted deployment bindings, or in the gitignored `.dev.vars` for local Pages development. Use the same OAuth client for browsers that open the same deployment.
4. If the consent screen is in **Testing**, add each test Google account. Google expires Drive refresh tokens after seven days in testing. Publish the OAuth app when it is ready for general use.

## License

Folio's original reader and sync source are licensed under the [Apache License 2.0](LICENSE). Dependencies, fonts, decoders, and model weights are covered by their respective upstream licenses. See [third-party notices](THIRD_PARTY_NOTICES.md) for component sources and the notices included in built copies.

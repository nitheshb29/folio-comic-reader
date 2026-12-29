# Folio for Android

The Android project in `android/` packages the Vite reader from `dist/`. Android Studio provides the SDK, bundled JDK, and emulator. Folio's Android package ID is `io.github.nitheshb29.folio`.

## Build and run

From the repository root, install the locked dependencies and copy the web build into the Android project.

```powershell
npm ci
npm run android:sync
npx cap open android
```

If Android Studio was installed in your Windows user folder, open `android/` from its **File → Open** menu or set `CAPACITOR_ANDROID_STUDIO_PATH` to its `studio64.exe` before running `npx cap open android`.

Create a virtual Pixel from Android Studio's Device Manager. Select the device in the toolbar and click **Run** to install the app. The build uses the Android 17 SDK and supports Android API 26 or later. Use an up-to-date Android System WebView for PDF rendering.

For a standalone debug APK, run the Gradle wrapper in `android/` using the Android Studio JDK. The APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

```powershell
cd android
.\gradlew.bat :app:assembleDebug
```

For a release APK, use **Build → Generate Signed App Bundle or APK → APK** in Android Studio and keep the signing key for subsequent updates. The reader and styles are bundled in both builds. Pairing requires network access, and Guided mode can download its model on first use.

## Verify the installed reader

Run `npm test` and `npm run test:guided` from the repo root. The latter generates the CBZ, CBR, and PDF fixtures in `.test-data/guided/`. CBR generation uses WinRAR on Windows or the executable specified by `RAR`. Run `node tests/android-import.mjs` for import cancellation and storage fallback checks, and `node tests/android-reader.mjs` for a Chromium simulation of the bundled reader's WebView asset loading.

For a debug APK on an emulator, import the fixtures through Android Files and check offline restart, the saved page, and the Back button. The WebView parity check also exercises the three imported formats, the reader toolbar, and Guided mode. With Folio open, forward the debug WebView socket, substituting the app's PID from `adb shell pidof io.github.nitheshb29.folio`.

```powershell
$folioPid = (adb shell pidof io.github.nitheshb29.folio).Trim()
adb forward tcp:9236 "localabstract:webview_devtools_remote_$folioPid"
$env:FOLIO_ANDROID_CDP = 'http://127.0.0.1:9236'
node tests/android-parity.mjs
```

Use a dedicated local pairing database for tests. See [the pairing test guide](../CONTRIBUTING.md#tests) for the web suite and fixtures. With `TEST_URL` set to an isolated loopback server, `node tests/android-bridge.mjs` checks the mock native bridge and a real pairing round trip against local D1.

For an emulator attached to a local pairing server, set `VITE_FOLIO_ANDROID_SYNC_URL` to a staging endpoint such as `http://10.0.2.2:8794/api/sync` and run `node assets.mjs`, `npx vite build --mode android-test`, `node cache.mjs`, and `npx cap sync android` before assembling a debug APK. On Android 17, grant Nearby devices when opening **Pair devices** to reach devices on the local network. Use `npm run android:sync` for release builds so the app uses the hosted Folio sync service.

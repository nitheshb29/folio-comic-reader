# Folio for Android

The Android project in `android/` packages the Vite reader from `dist/`. Android Studio provides the SDK, bundled JDK, and emulator. Folio's Android package ID is `io.github.nitheshb29.folio`.

## Build and run

From the repository root, install the locked dependencies and copy the web build into the Android project.

```powershell
npm ci
npm run android:sync
npx cap open android
```

Create a virtual Pixel from Android Studio's Device Manager. Select the device in the toolbar and click **Run** to install the app. The build uses the Android 17 SDK and supports Android API 26 or later with a compatible WebView.

For a standalone debug APK, run the Gradle wrapper in `android/` using the Android Studio JDK. The APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

```powershell
cd android
.\gradlew.bat :app:assembleDebug
```

For a release APK, use **Build → Generate Signed App Bundle or APK → APK** in Android Studio and keep the signing key for subsequent updates. The reader and styles are bundled in both builds. Pairing requires network access, and Guided mode can download its model on first use.

## Verify the installed reader

Run `npm test` and `npm run test:guided` from the repo root. The latter generates the CBZ, CBR, and PDF fixtures in `.test-data/guided/`. CBR generation uses WinRAR on Windows or the executable specified by `RAR`.

For a debug APK on an emulator, import the fixtures through Android Files and check offline restart, the saved page, and the Back button. The WebView parity check also exercises the three imported formats, the reader toolbar, and Guided mode. With Folio open, forward the debug WebView socket, substituting the app's PID from `adb shell pidof io.github.nitheshb29.folio`.

```powershell
adb forward tcp:9236 localabstract:webview_devtools_remote_<app-pid>
$env:FOLIO_ANDROID_CDP = 'http://127.0.0.1:9236'
node tests/android-parity.mjs
```

Use a dedicated local pairing database for tests. See [the pairing test guide](../CONTRIBUTING.md#tests) for the web suite and fixtures.

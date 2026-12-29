# Folio for iPhone

This is the React Native and Expo source for the experimental iPhone reader. It is a development project, not a signed iPhone download.

## Run on an iPhone

Install Node.js 24 and Expo Go compatible with Expo SDK 58. From the repository root, run

```sh
cd mobile
npm ci
npx expo login
npx expo start --go
```

Sign into Expo Go with the same account. Connect both devices to the same Wi-Fi, scan the QR code with the iPhone camera and leave the development server running. Open a CBZ from Files or try [the synthetic panel sample](tests/fixtures/guided-panels-sample.cbz).

## Current support

- CBZ and classic, non-solid CBR archives. RAR5, encrypted archives and PDF rendering are unsupported in this build.
- Local reading progress, right-to-left reading, zoom and guided panels. The reader uses a hidden WebView for on-device ONNX inference. The first guided scan loads the bundled model asset from Metro. Comic pages stay on the phone.
- Desktop transfer requires additional native WebRTC integration. Automatic progress sync is incomplete.

## Development

Run `npx tsc --noEmit`, `npx eslint src` and `node --test tests/*.test.mjs` from this directory. Some tests use reference algorithms. Test rendering and gestures on a device too.

The entry point is Expo Router in [src/app](src/app). The generated [inference asset](assets/panels.html) is included so the mobile project runs independently. To regenerate it after editing the model helpers, install dependencies in both the repository root and this directory, then run `node scripts/build-panels.cjs ..` from here.

Folio uses the [repository license](../LICENSE). See [Expo template terms](EXPO-LICENSE), [model attribution](assets/folio-panel-model.NOTICE) and [ONNX Runtime notices](assets/onnxruntime).

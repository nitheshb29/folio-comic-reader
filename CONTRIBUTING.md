# Contributing to Folio

Report a problem through a GitHub issue. Include the device, OS and browser version, whether you used the browser or an installed web app, the file format, and steps to reproduce it. For layout or reading-order issues, include a synthetic page or a sample you have permission to share. Keep personal comics, private pairing codes, and credentials out of issues and pull requests.

For code changes, open a pull request with a short explanation and the checks you ran. Keep changes focused. The project uses the [Apache License 2.0](LICENSE) for contributions. Include upstream attributions and license texts when adding or updating third-party code, fonts, models, or binaries.

## Tests

Run these from the repository root after installing dependencies.

```sh
npm run build
npm test
npm run test:guided
```

- The tests generate synthetic comics under `.test-data/`. They use Edge on Windows and Chromium elsewhere. Install Playwright Chromium with `npx playwright install chromium` when needed.
- For desktop WebKit, run `npx playwright install webkit` and set `WEBKIT=1` before running the browser tests. Physical iPhone testing uses a stable HTTPS origin and a Home Screen install.
- For solid RAR5 coverage, install WinRAR on Windows or set `RAR` to your RAR executable. The tests report when this coverage is skipped.
- For pairing, generate the guided fixtures with `npm run test:guided` and start the [local Pages and D1 instance](README.md#run-pairing-locally). In Windows PowerShell, run the following. The pairing test launches two temporary Edge profiles.

```powershell
$env:GUIDED = '1'
$env:TEST_URL = 'http://localhost:8788/sync?compat=1'
node tests/pair.mjs
```

Set `QR=1` to exercise the QR scanner using a simulated camera. Use a dedicated test instance because pairing writes sync records.

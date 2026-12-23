# Unus desktop

Use Node.js 22.22 or newer. Run these commands from the repository root.

```sh
npm ci
npm run build
npm install --prefix desktop
npm --prefix desktop start
```

The desktop interface uses English regardless of system language. Project names and document content appear as entered.

The app reads `run/ui.json` under `UNUS_DATA_DIR` or `~/.unus` and verifies the daemon before connecting. Restart any older daemon after upgrading so the file-based renderer can make authenticated requests. A daemon started by the desktop defaults to collection mode unless it inherits `UNUS_LLM_PROVIDER`. Start the CLI with your chosen provider first to enable model-backed curation and briefing.

Closing the window hides it to the tray. Quitting the desktop leaves the independent daemon running. To stop it, quit the desktop and run `node dist/cli.js stop`, adding `--data-dir <directory>` for a custom location.

## Verification and packaging

- `npm --prefix desktop run smoke` launches a temporary daemon with the mock model provider and an isolated headless Chrome profile. Only native bridge functions are stubbed. Set `CHROME_PATH` to override the browser executable or `UNUS_SCREENSHOT` to save a PNG. This test works after the root build without installing Electron.
- `npm --prefix desktop run package` builds the current platform into `desktop/dist`. Rebuild the root first whenever daemon code changes.
- The desktop release workflow runs the smoke test with Electron in Node mode and uploads unsigned Windows NSIS and portable executables plus macOS arm64 and x64 DMG and ZIP artifacts. It runs on manual dispatch and `v*` tags.

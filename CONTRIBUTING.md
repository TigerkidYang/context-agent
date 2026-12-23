# Contributing to [Unus](https://github.com/TigerkidYang/unus)

Use Node.js 22.22.0 or newer, npm and Git. Create a focused branch from `main`. Run commands from the repository root.

```sh
npm ci && npm run build
node dist/cli.js doctor
npm run typecheck && npm test
```

Rebuild after changing TypeScript. The test suite builds automatically. Use synthetic transcripts and an isolated `--data-dir` for manual checks. Keep core runtime dependencies at zero.

## Repository language

Write tracked content in English. The only exceptions are `README.zh-CN.md` and its single language link in `README.md`. Run `node test/check-english.mjs` to check tracked files for CJK characters before submitting changes.

## Desktop

Install Chrome or set `CHROME_PATH` to its executable. After building the core, run

```sh
npm ci --prefix desktop
npm --prefix desktop run smoke
npm --prefix desktop start
```

The smoke test drives the renderer against a real daemon. Set `UNUS_TEST_ELECTRON=1` to use Electron as the daemon runtime. Check paths with spaces on Windows and macOS. Use PowerShell 7+ for `&&` on Windows. Build installers on their target OS.

## Pull requests

Explain the user-visible change, link related issues and list checks and platforms tested. Add regression coverage for fixes. Update both READMEs when behavior changes. Use sanitized screenshots for UI changes. Report vulnerabilities [privately](SECURITY.md).

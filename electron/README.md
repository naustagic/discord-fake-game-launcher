# Electron UI (Fake Game Launcher)

This folder contains an Electron-based GUI for the existing .NET launcher logic.

![Splash screen of Discord Fake Game Launcher](../docs/images/splash.png)

## Dev prerequisites

- Node.js (LTS recommended)
- .NET SDK 8

## Run

From this folder:

```powershell
npm install
npm run build:dummy
npm run dev
```

## Tests

```powershell
npm test
```

Runs the unit tests for the pure logic (random mode, popular games matcher, library merge, game icons, search, splash screen) and
checks that the pt-BR / en / es translations have the same keys and that every key used by the UI exists.


## Build an installer (Setup.exe)

```powershell
npm run dist
```

This produces an assisted NSIS installer (with drive selection, automatic `TEMP` drive redirection when needed, and space pre-check), a portable executable, and a standalone `.zip` in `electron/dist/`. During `npm run dist`,
`scripts/generate-splash-bmp.js` stamps the `package.json` version onto `build/splash-bg.bmp` in pure Node (no
network or Electron needed in CI) with a pure-Node fallback if the base BMP is missing, and `scripts/generate-space-nsh.js` writes `build/space-requirements.nsh`.

## Refreshing the splash artwork

```powershell
npm run splash:generate
```

Refreshes `build/splash-bg.bmp` and `src/assets/splash-bg.jpg` locally using Discord's popular game icons.

> Game icons belong to their respective copyright and trademark owners.

## Optional: portable build

```powershell
npm run dist:portable
```

Notes:
- The UI stores your installed games in Electron userData as `myGames.json`.
- It stores Discord's detectable app list in userData as `gamelist.json`.
- Fake executables are created under userData `games/` (so the app can run without admin rights).

If `DummyGame.exe` cannot be found, set `DUMMYGAME_EXE` to the built exe path.


## Languages

UI texts live in `src/renderer/i18n.js` (pt-BR, en, es). To add or change a text, edit it in all three languages;
`npm test` fails if one language is missing a key. The full documentation is in the root `README.md`,
`README.pt-BR.md` and `README.es.md`.

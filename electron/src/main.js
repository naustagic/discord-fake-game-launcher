const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, screen } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const { spawn } = require('child_process');
const { makeGameKey } = require('./launcher-state');
const { buildPool, createRandomController } = require('./random-mode');
const { matchPopularGames } = require('./popular-games');
const { mergeGamesIntoLibrary, isStaleCopy } = require('./library');
const { createIconResolver } = require('./game-icons');
const { pathToFileURL } = require('url');
const { matchesGameQuery, gameSearchKey } = require('./search');
const { isRecognizedDatabaseGame } = require('./random-mode');
const {
  SPLASH_MIN_VISIBLE_MS,
  SPLASH_MAX_WAIT_MS,
  SPLASH_FADE_OUT_MS,
  SPLASH_COMPLETE_HOLD_MS,
  shouldShowSplash,
  formatAppVersion,
  computeAlignedBounds,
  computeMosaicGrid,
  createSplashLifecycle,
  selectSplashGames,
  buildSplashTiles,
  resolveIconsWithRetry
} = require('./splash-logic');
const I18N = require('./renderer/i18n.js');

const DISCORD_DETECTABLE_URL = 'https://discord.com/api/applications/detectable';

let runningProcesses = new Map();

function killRunningGamesSafely() {
  try {
    for (const [gameKey, proc] of [...runningProcesses.entries()]) {
      try { proc?.kill(); } catch { /* ignore */ }
      runningProcesses.delete(gameKey);
    }
  } catch { /* ignore */ }
}

process.on('uncaughtException', (err) => {
  console.error('uncaughtException:', err);
  killRunningGamesSafely();
  app.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('unhandledRejection:', reason);
});

const gotTheSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotTheSingleInstanceLock) {
  app.quit();
  return;
}

// Language of the fake game window (pt-BR / en / es). The app window tells us its language.
function normalizeUiLanguage(value) {
  const v = String(value || '').toLowerCase();
  if (v.startsWith('pt')) return 'pt-BR';
  if (v.startsWith('es')) return 'es';
  return 'en';
}

let uiLanguage = null;
function getUiLanguage() {
  return uiLanguage || normalizeUiLanguage(app.getLocale());
}

// Resolves to '' instead of waiting too long, so starting a game is never delayed by the icon lookup.
function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise).catch(() => ''),
    new Promise((resolve) => setTimeout(() => resolve(''), ms))
  ]);
}

// In-memory cache to avoid re-reading/parsing large gamelist.json on every search.
let databaseCache = {
  loaded: false,
  gameListPath: null,
  games: [],
  iconById: new Map() // appId -> icon hash, only for entries where Discord's list includes one
};

function ensureDirSync(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function getUserDataPaths() {
  const userData = app.getPath('userData');
  return {
    userData,
    myGamesPath: path.join(userData, 'myGames.json'),
    gameListPath: path.join(userData, 'gamelist.json'),
    gamesRoot: path.join(userData, 'games'),
    settingsPath: path.join(userData, 'settings.json')
  };
}

function sanitizeFolderName(name) {
  return (name || 'UnknownApp')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[\u0000-\u001F]/g, '_')
    .trim()
    .slice(0, 128);
}

function fallbackExeNameFromTitle(name) {
  const base = sanitizeFolderName(String(name || 'Game'))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  const safeBase = base || 'Game';
  return safeBase.toLowerCase().endsWith('.exe') ? safeBase : `${safeBase}.exe`;
}

function normalizeExeRelPath(exeName) {
  return (exeName || '')
    .replace(/\\/g, path.sep)
    .replace(/\//g, path.sep);
}

function pickBestExecutable(appEntry) {
  const exes = Array.isArray(appEntry.executables) ? appEntry.executables : [];

  const nonLauncherWin32 = exes.find(e =>
    String(e?.os || '').toLowerCase() === 'win32' && !e?.is_launcher && e?.name);
  if (nonLauncherWin32) return nonLauncherWin32;

  const anyWin32 = exes.find(e =>
    String(e?.os || '').toLowerCase() === 'win32' && e?.name);
  return anyWin32 || null;
}

function toDatabaseGames(detectableApps) {
  const result = [];
  for (const appEntry of detectableApps || []) {
    if (!appEntry?.name) continue;
    const bestExe = pickBestExecutable(appEntry);

    const appId = String(appEntry.id || '');
    const exeName = bestExe?.name ? String(bestExe.name) : fallbackExeNameFromTitle(appEntry.name);

    // Every win32 executable Discord lists for this app (internal, used by random mode).
    const win32Exes = (Array.isArray(appEntry.executables) ? appEntry.executables : [])
      .filter(e => String(e?.os || '').toLowerCase() === 'win32' && e?.name)
      .map(e => String(e.name));

    result.push({
      id: appId,
      name: String(appEntry.name),
      exe: exeName,
      isLauncher: Boolean(bestExe?.is_launcher),
      usesNewDetection: !bestExe || !bestExe.name, // <-- FLAG FOR FRONTEND
      exes: win32Exes,
      _nameLower: String(appEntry.name).toLowerCase(),
      _searchKey: gameSearchKey(String(appEntry.name), exeName)
    });
  }

  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

async function loadDatabaseCache(gameListPath) {
  if (!gameListPath) return;

  try {
    const detectableApps = await readJsonIfExists(gameListPath, []);
    const games = toDatabaseGames(detectableApps);

    const iconById = new Map();
    for (const appEntry of Array.isArray(detectableApps) ? detectableApps : []) {
      if (appEntry?.id && typeof appEntry.icon === 'string' && appEntry.icon) {
        iconById.set(String(appEntry.id), appEntry.icon);
      }
    }

    databaseCache = {
      loaded: true,
      gameListPath,
      games,
      iconById
    };
  } catch {
    // Keep old cache if parsing fails
  }
}

function pageDatabaseGames({ filter, offset, limit, recognizedOnly }) {
  const term = String(filter || '').trim();
  const start = Number.isFinite(offset) ? Math.max(0, offset) : 0;
  const pageSize = Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 200;
  const onlyRecognized = recognizedOnly === true;

  const items = [];
  let totalMatches = 0;

  const games = databaseCache.games;
  const total = games.length;
  let recognizedTotal = 0;
  let totalRecognized = 0;

  for (let i = 0; i < total; i++) {
    const g = games[i];
    const recognized = isRecognizedDatabaseGame(g);
    if (recognized) totalRecognized++;

    if (onlyRecognized && !recognized) continue;
    if (term && !matchesGameQuery(g, term)) continue;

    if (totalMatches >= start && items.length < pageSize) {
      // Strip internal fields before crossing IPC boundary
      items.push({
        id: g.id,
        name: g.name,
        exe: g.exe,
        isLauncher: g.isLauncher,
        usesNewDetection: g.usesNewDetection, // <-- SEND TO FRONTEND
        recognized
      });
    }

    totalMatches++;
    if (recognized) recognizedTotal++;
  }

  const hasMore = start + items.length < totalMatches;

  return {
    items,
    offset: start,
    limit: pageSize,
    hasMore,
    total,
    totalMatches,
    recognizedTotal,
    totalRecognized
  };
}

async function readJsonIfExists(filePath, fallback) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, data) {
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2) + os.EOL, 'utf8');
}

async function syncGameList(gameListPath) {
  const res = await fetch(DISCORD_DETECTABLE_URL, {
    headers: {
      'User-Agent': 'DiscordFakeGameLauncherUI/0.1.0',
      'Accept': 'application/json'
    }
  });

  if (!res.ok) {
    throw new Error(`Discord API error: ${res.status} ${res.statusText}`);
  }

  const text = (await res.text()).trim();

  let localTrimmed = null;
  try {
    localTrimmed = (await fsp.readFile(gameListPath, 'utf8')).trim();
  } catch {
    localTrimmed = null;
  }

  if (localTrimmed !== text) {
    // Optional backup
    if (localTrimmed != null) {
      try {
        await fsp.copyFile(gameListPath, gameListPath + '.bak');
      } catch {
        // ignore
      }
    }

    await fsp.writeFile(gameListPath, text + os.EOL, 'utf8');
    return { updated: true };
  }

  return { updated: false };
}


async function findDummyGameTemplate() {
  if (process.env.DUMMYGAME_EXE && fs.existsSync(process.env.DUMMYGAME_EXE)) {
    return process.env.DUMMYGAME_EXE;
  }

  // Packaged build: bundled via electron-builder extraResources
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'dummygame', 'DummyGame.exe');
    if (fs.existsSync(bundled)) return bundled;
  }

  // Repo-relative fallback (dev): ../src/DummyGame/bin/**/DummyGame.exe
  const repoRoot = path.resolve(app.getAppPath(), '..', '..');
  const dummyProjBin = path.join(repoRoot, 'src', 'DummyGame', 'bin');
  if (!fs.existsSync(dummyProjBin)) return null;

  // Try common locations first (Release, Debug)
  const candidates = [];
  const configs = ['Release', 'Debug'];
  for (const cfg of configs) {
    candidates.push(path.join(dummyProjBin, cfg, 'net8.0-windows', 'DummyGame.exe'));
    candidates.push(path.join(dummyProjBin, cfg, 'net8.0-windows7.0', 'DummyGame.exe'));
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  // Last resort: shallow search
  const stack = [dummyProjBin];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        // avoid huge recursion
        if (p.toLowerCase().includes('ref')) continue;
        stack.push(p);
      } else if (e.isFile() && e.name.toLowerCase() === 'dummygame.exe') {
        return p;
      }
    }
  }

  return null;
}

async function ensureFakeExeForGame(game, paths) {
  const dummySourceExe = await findDummyGameTemplate();
  if (!dummySourceExe) {
    throw new Error('Could not find DummyGame.exe. Run: npm run build:dummy (from electron/), or set DUMMYGAME_EXE env var to the built DummyGame.exe path.');
  }

  ensureDirSync(paths.gamesRoot);

  const appIdFolder = game.appId ? String(game.appId) : sanitizeFolderName(game.name);

  const exeRelPath = normalizeExeRelPath(game.exe);
  const exeFolderPart = path.dirname(exeRelPath) === '.' ? '' : path.dirname(exeRelPath);
  const exeFileName = path.basename(exeRelPath);

  const gameFolder = path.join(paths.gamesRoot, appIdFolder, exeFolderPart);
  ensureDirSync(gameFolder);

  const destExePath = path.join(gameFolder, exeFileName);

  const sourceDir = path.dirname(dummySourceExe);
  const dummyBase = path.basename(dummySourceExe, path.extname(dummySourceExe));

  if (!fs.existsSync(destExePath)) {
    // Copy main exe but rename to target exe file name
    await fsp.copyFile(dummySourceExe, destExePath);
  }

  // Sidecar files DummyGame.* (dll, runtimeconfig, deps...). Missing ones are copied exactly as
  // before. Ones that already exist are refreshed only when the bundled template changed
  // (so fake games created by an older version pick up new DummyGame behaviour). A file that is
  // in use (game running) is simply left alone and refreshed on the next launch.
  const sidecars = await fsp.readdir(sourceDir);
  for (const fileName of sidecars) {
    if (!fileName.toLowerCase().startsWith(dummyBase.toLowerCase() + '.')) continue;
    if (fileName.toLowerCase() === path.basename(dummySourceExe).toLowerCase()) continue;

    const src = path.join(sourceDir, fileName);
    const dest = path.join(gameFolder, fileName);

    if (!fs.existsSync(dest)) {
      await fsp.copyFile(src, dest);
      continue;
    }

    try {
      const [srcStat, destStat] = await Promise.all([fsp.stat(src), fsp.stat(dest)]);
      if (isStaleCopy(srcStat, destStat)) await fsp.copyFile(src, dest);
    } catch {
      // Locked or unreadable: keep the existing copy.
    }
  }

  return { destExePath, workingDirectory: path.dirname(destExePath) };
}

let mainWindow = null;
let splashWindow = null;
let splashLifecycle = null;
let splashTickTimer = null;
let splashFadeTimer = null;
let alignedBounds = null;
let mainWindowReady = false;
let tray = null;
let quitting = false;

const DEFAULT_SETTINGS = { startWithWindows: false };
const startHiddenToTray = process.argv.includes('--minimized') || process.argv.includes('--start-minimized');
const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR);
let showMainWhenReady = !startHiddenToTray;

function clearSplashTimers() {
  if (splashTickTimer) {
    clearInterval(splashTickTimer);
    splashTickTimer = null;
  }
  if (splashFadeTimer) {
    clearInterval(splashFadeTimer);
    splashFadeTimer = null;
  }
}

function destroySplashWindow() {
  clearSplashTimers();
  if (splashWindow && !splashWindow.isDestroyed()) {
    try { splashWindow.close(); } catch { /* ignore */ }
  }
  splashWindow = null;
}

function closeSplashWindow() {
  if (splashLifecycle) {
    const lc = splashLifecycle;
    splashLifecycle = null;
    lc.forceClose();
    return;
  }
  destroySplashWindow();
}

function pushSplashProgress(pct) {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const wc = splashWindow.webContents;
  if (!wc || wc.isDestroyed()) return;
  const safePct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  wc.executeJavaScript(`window.__setSplashProgress && window.__setSplashProgress(${safePct})`).catch(() => {});
}

function revealMainWindowIfWanted() {
  if (!showMainWhenReady || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function startSplashFadeOut() {
  clearSplashTimers();
  // Reveal mainWindow behind the alwaysOnTop splash so there is zero white/black flash.
  revealMainWindowIfWanted();
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const wc = splashWindow.webContents;
  if (wc && !wc.isDestroyed()) {
    wc.executeJavaScript('window.__startSplashFadeOut && window.__startSplashFadeOut()').catch(() => {});
  }
  // Smooth native window opacity fade for the final handoff
  const start = Date.now();
  splashFadeTimer = setInterval(() => {
    if (!splashWindow || splashWindow.isDestroyed()) {
      clearSplashTimers();
      return;
    }
    const t = Math.min(1, (Date.now() - start) / SPLASH_FADE_OUT_MS);
    try { splashWindow.setOpacity(Math.max(0, 1 - t)); } catch { /* ignore */ }
    if (t >= 1) {
      clearSplashTimers();
    }
  }, 30);
}

async function getSplashDetectableApps() {
  const paths = getUserDataPaths();
  if (fs.existsSync(paths.gameListPath)) {
    const data = await readJsonIfExists(paths.gameListPath, []);
    if (Array.isArray(data) && data.length > 0) return data;
  }
  const seedCandidates = [];
  if (app.isPackaged) seedCandidates.push(path.join(process.resourcesPath, 'dummygame', 'gamelist.seed.json'));
  seedCandidates.push(path.resolve(app.getAppPath(), 'build-resources', 'dummygame', 'gamelist.seed.json'));
  for (const candidate of seedCandidates) {
    if (fs.existsSync(candidate)) {
      const data = await readJsonIfExists(candidate, []);
      if (Array.isArray(data) && data.length > 0) return data;
    }
  }
  return [];
}

function prefetchSplashIcons(games, cacheDir) {
  if (!Array.isArray(games) || games.length === 0) return;
  resolveIconsWithRetry({
    games,
    targetCount: 40,
    concurrency: 6,
    maxAttempts: 3,
    baseDelayMs: 150,
    fetchIconBuffer: async (g) => {
      const dest = path.join(cacheDir, `${g.id}.png`);
      if (fs.existsSync(dest)) {
        const existing = await fsp.readFile(dest);
        if (existing.length > 0) return existing;
      }
      const url = g.url || await withTimeout(iconResolver.resolve(g.id), 1500);
      if (!url) return null;
      const hiResUrl = url.replace(/size=\d+/, 'size=256');
      const res = await fetch(hiResUrl, {
        headers: { 'User-Agent': 'DiscordFakeGameLauncherUI/0.1.0' },
        signal: AbortSignal.timeout(1500)
      });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 0) {
        ensureDirSync(cacheDir);
        await fsp.writeFile(dest, buf);
        return buf;
      }
      return null;
    }
  }).catch(() => { /* best effort cache */ });
}

async function createSplashWindow(bounds) {
  if (!shouldShowSplash({ argv: process.argv, isPortable })) return;
  try {
    splashLifecycle = createSplashLifecycle({
      minVisibleMs: SPLASH_MIN_VISIBLE_MS,
      maxWaitMs: SPLASH_MAX_WAIT_MS,
      completeHoldMs: SPLASH_COMPLETE_HOLD_MS,
      fadeOutMs: SPLASH_FADE_OUT_MS,
      onProgress: (pct) => pushSplashProgress(pct),
      onFadeOut: () => startSplashFadeOut(),
      onClose: () => {
        destroySplashWindow();
        revealMainWindowIfWanted();
      }
    });

    const cacheDir = path.join(app.getPath('userData'), 'splash-icon-cache');
    const apps = await getSplashDetectableApps();
    const grid = computeMosaicGrid(bounds.width, bounds.height);
    const games = selectSplashGames(apps, { count: Math.max(56, grid.totalTiles + 16) });
    const cachedSources = new Map();
    for (const g of games) {
      const cachedFile = path.join(cacheDir, `${g.id}.png`);
      if (fs.existsSync(cachedFile)) {
        cachedSources.set(g.id, pathToFileURL(cachedFile).href);
      }
    }
    prefetchSplashIcons(games, cacheDir);
    splashLifecycle?.setStage('icons-ready');

    const tiles = buildSplashTiles({ games, cachedSources, totalTiles: grid.totalTiles });
    const hasCachedIcons = tiles.some(t => t.kind === 'image');

    const winOpts = {
      width: bounds.width,
      height: bounds.height,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: '#141526',
      icon: path.join(__dirname, 'assets', 'icon.png'),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    };
    if (Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
      winOpts.x = bounds.x;
      winOpts.y = bounds.y;
    }

    splashWindow = new BrowserWindow(winOpts);

    splashWindow.once('ready-to-show', () => {
      if (!splashWindow || splashWindow.isDestroyed()) return;
      splashWindow.show();
      splashLifecycle?.markVisible();
      splashTickTimer = setInterval(() => splashLifecycle?.tick(), 180);
      splashTickTimer.unref?.();
    });

    splashWindow.on('closed', () => {
      clearSplashTimers();
      splashWindow = null;
    });

    splashWindow.webContents.on('did-fail-load', () => {
      closeSplashWindow();
    });

    splashWindow.webContents.on('render-process-gone', () => {
      closeSplashWindow();
    });

    const query = {
      v: formatAppVersion(app.getVersion()),
      cols: String(grid.cols),
      rows: String(grid.rows),
      p: String(splashLifecycle?.getState().progress || 10)
    };
    if (hasCachedIcons) {
      query.tiles = JSON.stringify(tiles);
    }

    await splashWindow.loadFile(path.join(__dirname, 'renderer', 'splash.html'), { query });
  } catch (err) {
    console.error('splash error:', err);
    closeSplashWindow();
  }
}

async function readSettings() {
  const settings = await readJsonIfExists(getUserDataPaths().settingsPath, {});
  return { ...DEFAULT_SETTINGS, ...(settings && typeof settings === 'object' ? settings : {}) };
}

async function writeSettings(settings) {
  const settingsPath = getUserDataPaths().settingsPath;
  ensureDirSync(path.dirname(settingsPath));
  await writeJson(settingsPath, settings);
}

function applyLoginItemSettings(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled === true, args: enabled === true ? ['--minimized'] : [] });
  } catch { /* ignore */ }
}

function safeSend(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.send(channel, payload);
}

function showWindow() {
  showMainWhenReady = true;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindowReady) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  if (mainWindow && tray) mainWindow.hide();
  else mainWindow?.minimize();
}

function toggleWindow() {
  if (!mainWindow) return;
  if (mainWindow.isVisible() && mainWindow.isFocused()) hideToTray();
  else showWindow();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function trayLabel(key) {
  return I18N.translate(getUiLanguage(), key);
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: trayLabel('tray.open'), click: () => showWindow() },
    { type: 'separator' },
    { label: trayLabel('tray.quit'), click: () => quitApp() }
  ]));
}

function createTray() {
  if (tray) return;
  let icon = null;
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
    if (img && !img.isEmpty()) icon = img;
  } catch { icon = null; }
  try {
    tray = new Tray(icon || nativeImage.createEmpty());
  } catch {
    tray = null;
    return;
  }
  tray.setToolTip('Discord Fake Game Launcher');
  rebuildTrayMenu();
  tray.on('click', () => toggleWindow());
  tray.on('double-click', () => showWindow());
}

let pendingUpdateInfo = null;

function coerceReleaseNotesToText(releaseNotes) {
  if (!releaseNotes) return '';

  // electron-updater can provide string or array (for multi-platform notes)
  if (typeof releaseNotes === 'string') return releaseNotes;

  if (Array.isArray(releaseNotes)) {
    // Prefer Windows notes, else join whatever exists
    const win = releaseNotes.find(r => String(r?.path || '').toLowerCase().includes('win'));
    const chosen = win || releaseNotes[0];
    if (typeof chosen?.note === 'string') return chosen.note;
    return releaseNotes
      .map(r => (typeof r?.note === 'string' ? r.note : ''))
      .filter(Boolean)
      .join('\n\n');
  }

  return String(releaseNotes);
}

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
let updaterReady = false;
let updateDownloading = false;
let pendingUpdatePayload = null;

function setupAutoUpdater() {
  if (updaterReady) return;
  updaterReady = true;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    // No persisted dismissal: if the user picks "remind later", the prompt appears again
    // the next time the app starts (or from the "Update available" badge / check button).
    pendingUpdateInfo = info;
    pendingUpdatePayload = {
      version: String(info?.version || ''),
      releaseName: String(info?.releaseName || ''),
      releaseDate: info?.releaseDate ? String(info.releaseDate) : '',
      releaseNotes: coerceReleaseNotesToText(info?.releaseNotes)
    };

    safeSend('update/available', pendingUpdatePayload);
  });

  autoUpdater.on('update-not-available', () => {
    pendingUpdateInfo = null;
    pendingUpdatePayload = null;
  });

  autoUpdater.on('error', (err) => {
    updateDownloading = false;
    safeSend('update/error', { message: String(err?.message || err || 'Unknown error') });
  });

  autoUpdater.on('download-progress', (progress) => {
    safeSend('update/progress', {
      percent: Number(progress?.percent) || 0,
      transferred: Number(progress?.transferred) || 0,
      total: Number(progress?.total) || 0,
      bytesPerSecond: Number(progress?.bytesPerSecond) || 0
    });
  });

  autoUpdater.on('update-downloaded', () => {
    updateDownloading = false;
    safeSend('update/downloaded');
  });
}

// Looks for a newer release on GitHub. Returns { ok, available, version } (never throws).
async function checkForUpdatesNow({ silent = false } = {}) {
  // Updates only make sense in packaged builds.
  if (!app.isPackaged) return { ok: false, devBuild: true, error: 'Updates are only available in packaged builds.' };
  if (updateDownloading) return { ok: true, available: Boolean(pendingUpdatePayload), version: pendingUpdatePayload?.version || '' };

  setupAutoUpdater();
  try {
    const result = await autoUpdater.checkForUpdates();
    const available = Boolean(result?.isUpdateAvailable);
    return { ok: true, available, version: available ? String(result?.updateInfo?.version || '') : '' };
  } catch (e) {
    const message = String(e?.message || e || 'Unknown error');
    // Background checks stay quiet when the user is offline; manual checks report the problem.
    if (!silent) safeSend('update/error', { message });
    return { ok: false, error: message };
  }
}

async function maybeCheckForUpdates() {
  if (!app.isPackaged) return;

  await checkForUpdatesNow();

  // Users who keep the app open for days still get told about new releases.
  const timer = setInterval(() => { checkForUpdatesNow({ silent: true }); }, UPDATE_CHECK_INTERVAL_MS);
  timer.unref?.();
}


async function createWindow(bounds) {
  const winOpts = {
    width: bounds?.width || 1100,
    height: bounds?.height || 700,
    minWidth: Math.min(900, bounds?.width || 900),
    minHeight: Math.min(600, bounds?.height || 600),
    frame: false,
    show: false,
    backgroundColor: '#141526',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  };
  if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
    winOpts.x = bounds.x;
    winOpts.y = bounds.y;
  }

  mainWindow = new BrowserWindow(winOpts);
  splashLifecycle?.setStage('window-created');

  mainWindowReady = false;
  mainWindow.webContents.once('did-finish-load', () => {
    splashLifecycle?.setStage('did-finish-load');
  });

  mainWindow.once('ready-to-show', () => {
    mainWindowReady = true;
    if (splashLifecycle) {
      splashLifecycle.markMainReady();
    } else {
      revealMainWindowIfWanted();
    }
  });

  mainWindow.on('closed', () => {
    mainWindowReady = false;
    mainWindow = null;
  });

  mainWindow.webContents.on('did-fail-load', (_evt, _code, _desc, _url, isMainFrame) => {
    if (!isMainFrame) return;
    mainWindowReady = true;
    closeSplashWindow();
    revealMainWindowIfWanted();
  });

  mainWindow.webContents.on('render-process-gone', () => {
    mainWindowReady = true;
    closeSplashWindow();
  });

  mainWindow.on('minimize', (event) => {
    if (!tray) return;
    event.preventDefault();
    hideToTray();
  });

  // Links in release notes open in the default browser, never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) event.preventDefault();
  });

  try {
    await mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  } catch (err) {
    closeSplashWindow();
    throw err;
  }
}

app.on('second-instance', () => {
  showWindow();
});

app.whenReady().then(async () => {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  alignedBounds = computeAlignedBounds({ workArea: display.workArea, targetWidth: 1100, targetHeight: 700, margin: 48 });

  await createSplashWindow(alignedBounds);
  await createWindow(alignedBounds);
  createTray();

  try {
    const settings = await readSettings();
    applyLoginItemSettings(settings.startWithWindows === true);
  } catch { /* ignore */ }

  // Check for updates (packaged builds only)
  await maybeCheckForUpdates();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow(alignedBounds);
    } else {
      showWindow();
    }
  });
}).catch((err) => {
  console.error('app.whenReady error:', err);
  closeSplashWindow();
  killRunningGamesSafely();
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('app/window/minimize', () => {
  hideToTray();
});

ipcMain.handle('app/window/close', () => {
  quitting = true;
  mainWindow?.close();
  app.quit();
});

ipcMain.handle('app/getStartWithWindows', async () => {
  const settings = await readSettings();
  return settings.startWithWindows === true;
});

ipcMain.handle('app/setStartWithWindows', async (_evt, enabled) => {
  const settings = await readSettings();
  settings.startWithWindows = enabled === true;
  await writeSettings(settings);
  applyLoginItemSettings(settings.startWithWindows);
  return { ok: true, startWithWindows: settings.startWithWindows };
});

// A snapshot of Discord's list can be bundled with the installer at build time
// (resources/dummygame/gamelist.seed.json). It is only used when no local list exists yet,
// so a first launch without internet still has games to show.
async function seedGameListIfMissing(gameListPath) {
  if (fs.existsSync(gameListPath)) return false;

  const candidates = [];
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'dummygame', 'gamelist.seed.json'));
  candidates.push(path.resolve(app.getAppPath(), 'build-resources', 'dummygame', 'gamelist.seed.json'));

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      await fsp.copyFile(candidate, gameListPath);
      return true;
    } catch {
      // try next candidate
    }
  }
  return false;
}

ipcMain.handle('launcher/syncGameList', async () => {
  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);
  await seedGameListIfMissing(paths.gameListPath);

  let result;
  try {
    result = await syncGameList(paths.gameListPath);
  } catch (e) {
    // Offline / Discord API down: keep working with the local (or bundled) list.
    if (!fs.existsSync(paths.gameListPath)) throw e;
    await loadDatabaseCache(paths.gameListPath);
    return { updated: false, offline: true, gameListPath: paths.gameListPath };
  }

  await loadDatabaseCache(paths.gameListPath);
  return { ...result, gameListPath: paths.gameListPath };
});

ipcMain.handle('launcher/getDatabaseGames', async (_evt, { filter, offset, limit, recognizedOnly } = {}) => {
  const paths = getUserDataPaths();

  if (!databaseCache.loaded || databaseCache.gameListPath !== paths.gameListPath) {
    await loadDatabaseCache(paths.gameListPath);
  }

  return pageDatabaseGames({ filter, offset, limit, recognizedOnly });
});

ipcMain.handle('launcher/getMyGames', async () => {
  const paths = getUserDataPaths();
  const list = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(list) ? list : [];

  // Privacy/safety: remove any persisted artwork fields from older versions.
  let changed = false;
  for (const g of safeList) {
    if (g && typeof g === 'object') {
      if (Object.prototype.hasOwnProperty.call(g, 'icon')) { delete g.icon; changed = true; }
      if (Object.prototype.hasOwnProperty.call(g, 'thumbnail')) { delete g.thumbnail; changed = true; }
      if (Object.prototype.hasOwnProperty.call(g, 'igdbId')) { delete g.igdbId; changed = true; }
    }
  }
  if (changed) {
    try { await writeJson(paths.myGamesPath, safeList); } catch { /* ignore */ }
  }

  return safeList;
});

ipcMain.handle('launcher/addGame', async (_evt, game) => {
  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);

  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(myGames) ? myGames : [];

  const entry = {
    appId: String(game?.id || ''),
    name: String(game?.name || 'Game'),
    exe: String(game?.exe || ''),
    isFavorite: false
  };

  // Avoid duplicates by (appId + exe)
  const key = `${entry.appId}::${entry.exe}`;
  const existingKey = (g) => `${String(g?.appId || '')}::${String(g?.exe || '')}`;
  if (!safeList.some(g => existingKey(g) === key)) {
    safeList.push(entry);
    await writeJson(paths.myGamesPath, safeList);
  }

  return entry;
});

ipcMain.handle('launcher/toggleFavorite', async (_evt, { appId, exe }) => {
  const paths = getUserDataPaths();
  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(myGames) ? myGames : [];

  let updated = null;
  for (const g of safeList) {
    if (String(g?.appId || '') === String(appId || '') && String(g?.exe || '') === String(exe || '')) {
      g.isFavorite = !g.isFavorite;
      updated = g;
      break;
    }
  }

  await writeJson(paths.myGamesPath, safeList);
  return updated;
});

ipcMain.handle('launcher/deleteGame', async (_evt, { appId, exe }) => {
  const paths = getUserDataPaths();
  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(myGames) ? myGames : [];

  const before = safeList.length;
  const filtered = safeList.filter(g => !(
    String(g?.appId || '') === String(appId || '') &&
    String(g?.exe || '') === String(exe || '')
  ));

  if (filtered.length !== before) {
    await writeJson(paths.myGamesPath, filtered);
  }

  return { ok: true, removed: before - filtered.length };
});

ipcMain.handle('launcher/createShortcut', async (_evt, { appId, exe }) => {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Shortcuts are only supported on Windows.' };
  }

  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);

  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(myGames) ? myGames : [];

  const game = safeList.find(g =>
    String(g?.appId || '') === String(appId || '') &&
    String(g?.exe || '') === String(exe || '')
  );

  if (!game) return { ok: false, error: 'Game not found in library.' };

  try {
    const { destExePath, workingDirectory } = await ensureFakeExeForGame(game, paths);
    const desktopDir = app.getPath('desktop');

    const baseName = sanitizeFolderName(game.name || path.basename(destExePath, path.extname(destExePath))) || 'Game';
    let shortcutPath = path.join(desktopDir, `${baseName}.lnk`);

    // Avoid overwriting existing shortcuts: Game.lnk, Game (2).lnk, ...
    if (fs.existsSync(shortcutPath)) {
      for (let i = 2; i < 1000; i++) {
        const candidate = path.join(desktopDir, `${baseName} (${i}).lnk`);
        if (!fs.existsSync(candidate)) {
          shortcutPath = candidate;
          break;
        }
      }
    }

    const displayName = String(game?.name || path.basename(destExePath));
    const escaped = displayName.replace(/"/g, '\\"');
    const args = `"${escaped}"`;

    const ok = shell.writeShortcutLink(shortcutPath, {
      target: destExePath,
      cwd: workingDirectory,
      args
    });

    if (!ok) return { ok: false, error: 'Failed to create shortcut.' };
    return { ok: true, path: shortcutPath };
  } catch (e) {
    return { ok: false, error: String(e?.message || e || 'Failed to create shortcut') };
  }
});

ipcMain.handle('launcher/selectGame', async (_evt, game) => {
  // No per-game icons/thumbnails in the public build.
  return true;
});

function notifyGameExited(gameKey, game) {
  randomController.notifyExited(gameKey);
  safeSend('launcher/gameExited', {
    gameKey,
    appId: String(game?.appId || ''),
    exe: String(game?.exe || ''),
    name: String(game?.name || '')
  });
}

async function launchFakeGame(game) {
  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);

  const gameKey = makeGameKey(game);
  const existing = gameKey ? runningProcesses.get(gameKey) : null;
  if (existing && !existing.killed && existing.exitCode === null) {
    return { ok: true, exePath: existing.spawnargs?.[0] || '', gameKey, alreadyRunning: true };
  }

  const { destExePath, workingDirectory } = await ensureFakeExeForGame(game, paths);

  const displayName = String(game?.name || path.basename(destExePath));

  // "--hidden" is understood by the current DummyGame build; older builds just ignore it.
  // The fake window shows the game icon and uses the app language.
  const iconUrl = await withTimeout(iconResolver.resolve(game?.appId), 1500);
  const spawnArgs = [displayName, `--lang=${getUiLanguage()}`];
  if (iconUrl) spawnArgs.push(`--icon-url=${iconUrl}`);

  const proc = spawn(destExePath, spawnArgs, {
    cwd: workingDirectory,
    windowsHide: false,
    stdio: 'ignore'
  });

  runningProcesses.set(gameKey, proc);

  const forgetProcess = () => {
    // Only forget this exact process; a newer one for the same game may already exist.
    if (runningProcesses.get(gameKey) === proc) runningProcesses.delete(gameKey);
  };

  proc.once('exit', () => {
    forgetProcess();
    notifyGameExited(gameKey, game);
  });

  // Without this handler a failed spawn (missing/blocked exe) would raise an uncaught exception.
  proc.once('error', () => {
    forgetProcess();
    notifyGameExited(gameKey, game);
  });

  return { ok: true, exePath: destExePath, gameKey };
}

ipcMain.handle('launcher/launchGame', async (_evt, game) => {
  // Manual launches are only allowed while Random Mode is off.
  if (randomController.status().active) return { ok: false, error: 'Random Mode is on. Turn it off to launch games manually.' };
  return launchFakeGame(game);
});

// Stops one fake game and resolves once its process is gone (or after a short timeout).
function stopFakeGame(game) {
  const gameKey = makeGameKey(game);
  const proc = gameKey ? runningProcesses.get(gameKey) : null;
  if (!proc) return Promise.resolve(false);

  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve(true);
    };
    const timeout = setTimeout(finish, 3000);

    proc.once('exit', finish);
    proc.once('error', finish);
    try { proc.kill(); } catch { finish(); }
    if (runningProcesses.get(gameKey) === proc) runningProcesses.delete(gameKey);
  });
}

// Removes the fake exe folder of a game that is not in the user's library (random mode
// over the whole Discord database would otherwise leave one copy of DummyGame per game).
async function cleanupTransientGame(game) {
  try {
    const paths = getUserDataPaths();
    const myGames = await readJsonIfExists(paths.myGamesPath, []);
    const inLibrary = (Array.isArray(myGames) ? myGames : []).some(g => makeGameKey({ appId: g?.appId, exe: g?.exe }) === makeGameKey(game));
    if (inLibrary || !game?.appId) return;

    const stillRunning = [...runningProcesses.keys()].some(k => k.startsWith(`${String(game.appId)}::`));
    if (stillRunning) return;

    const root = path.resolve(paths.gamesRoot);
    const folder = path.resolve(root, String(game.appId));
    if (!folder.startsWith(root + path.sep)) return;

    await fsp.rm(folder, { recursive: true, force: true });
  } catch {
    // Best effort only.
  }
}

// ───────────────────────────────────────────────────────────
// Random mode
// ───────────────────────────────────────────────────────────
function getRandomPool(source) {
  const paths = getUserDataPaths();
  let library = [];
  if (source !== 'database') {
    try {
      const raw = fs.readFileSync(paths.myGamesPath, 'utf8');
      const parsed = JSON.parse(raw);
      library = Array.isArray(parsed) ? parsed : [];
    } catch {
      library = [];
    }
  }
  return buildPool({ source, library, databaseGames: databaseCache.games });
}

const randomController = createRandomController({
  getPool: getRandomPool,
  launch: (game) => launchFakeGame(game),
  stop: async (game) => {
    await stopFakeGame(game);
    await cleanupTransientGame(game);
  },
  getRunningKeys: () => new Set(runningProcesses.keys()),
  onChange: (status) => {
    safeSend('random/changed', status);
  }
});

async function ensureDatabaseLoaded() {
  const paths = getUserDataPaths();
  if (!databaseCache.loaded || databaseCache.gameListPath !== paths.gameListPath) {
    await loadDatabaseCache(paths.gameListPath);
  }
}

ipcMain.handle('random/start', async (_evt, { minutes, source } = {}) => {
  await ensureDatabaseLoaded();
  return randomController.start({ minutes, source });
});

ipcMain.handle('random/stop', async () => randomController.stop());

ipcMain.handle('random/status', async () => randomController.status());

ipcMain.handle('random/poolSize', async (_evt, { source } = {}) => {
  await ensureDatabaseLoaded();
  return { size: getRandomPool(source).length };
});

app.on('before-quit', () => {
  quitting = true;
  closeSplashWindow();
  // Random mode ends with the app: kill the process it started so it does not linger.
  const game = randomController.dispose();
  if (game) {
    const proc = runningProcesses.get(makeGameKey(game));
    try { proc?.kill(); } catch { /* ignore */ }
  }
  // No fake game process is left running after the app quits completely.
  for (const [gameKey, proc] of [...runningProcesses.entries()]) {
    try { proc?.kill(); } catch { /* ignore */ }
    runningProcesses.delete(gameKey);
  }
  try { tray?.destroy(); } catch { /* ignore */ }
  tray = null;
});

app.on('will-quit', () => {
  closeSplashWindow();
});

// ───────────────────────────────────────────────────────────
// Popular games pack
// ───────────────────────────────────────────────────────────
ipcMain.handle('launcher/addPopularGames', async () => {
  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);
  await ensureDatabaseLoaded();

  const matches = matchPopularGames(databaseCache.games);
  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const safeList = Array.isArray(myGames) ? myGames : [];

  const existingKeys = new Set(safeList.map(g => `${String(g?.appId || '')}::${String(g?.exe || '')}`));
  const added = [];

  for (const g of matches) {
    const key = `${g.id}::${g.exe}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    const entry = { appId: String(g.id), name: String(g.name), exe: String(g.exe), isFavorite: false };
    safeList.push(entry);
    added.push(entry.name);
  }

  if (added.length) await writeJson(paths.myGamesPath, safeList);

  return { ok: true, matched: matches.length, added: added.length, names: added };
});

// ───────────────────────────────────────────────────────────
// Add every game Discord recognizes (same rules as the random mode "database" pool)
// ───────────────────────────────────────────────────────────
ipcMain.handle('launcher/addAllGames', async () => {
  const paths = getUserDataPaths();
  ensureDirSync(paths.userData);
  await ensureDatabaseLoaded();

  const pool = buildPool({ source: 'database', library: [], databaseGames: databaseCache.games });
  if (pool.length === 0) {
    return { ok: false, error: 'No recognized games found in the Discord database. Try restarting to sync the game list.' };
  }

  const myGames = await readJsonIfExists(paths.myGamesPath, []);
  const { list, added } = mergeGamesIntoLibrary(
    myGames,
    pool.map(p => ({ id: p.appId, name: p.name, exe: p.exe }))
  );

  // Keep a copy of the previous library, just in case.
  if (added > 0) {
    try { await fsp.copyFile(paths.myGamesPath, paths.myGamesPath + '.bak'); } catch { /* no previous file */ }
    await writeJson(paths.myGamesPath, list);
  }

  return { ok: true, matched: pool.length, added };
});

// ───────────────────────────────────────────────────────────
// Game icons (Discord CDN, memory cache only)
// ───────────────────────────────────────────────────────────
async function fetchJsonWithTimeout(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'DiscordFakeGameLauncherUI/0.1.0',
      'Accept': 'application/json'
    },
    signal: AbortSignal.timeout(8000)
  });

  let json = null;
  if (res.ok) {
    try { json = await res.json(); } catch { json = null; }
  }
  return { status: res.status, json };
}

const iconResolver = createIconResolver({
  getKnownHash: (appId) => databaseCache.iconById.get(String(appId)) || '',
  fetchJson: fetchJsonWithTimeout,
  concurrency: 4
});

// Returns the icon url for one game, or '' when it has none (the UI then shows a letter).
ipcMain.handle('launcher/getGameIcon', async (_evt, { appId } = {}) => {
  try {
    await ensureDatabaseLoaded();
  } catch {
    // Icons are optional: keep going without the local list.
  }
  return { url: await iconResolver.resolve(appId) };
});

ipcMain.handle('launcher/stopGame', async (_evt, game) => {
  const requestedKey = game ? makeGameKey(game) : null;
  const randomState = randomController.status();
  if (randomState.active && (!requestedKey || requestedKey === randomState.current?.key)) {
    return { ok: false, error: 'Random Mode is on. Stop it to control games manually.' };
  }

  if (!requestedKey) {
    for (const [gameKey, proc] of [...runningProcesses.entries()]) {
      try { proc.kill(); } catch {}
      runningProcesses.delete(gameKey);
    }
    return { ok: true, stoppedAll: true };
  }

  const proc = runningProcesses.get(requestedKey);
  if (!proc) {
    return { ok: true, stopped: false, gameKey: requestedKey };
  }

  try {
    proc.kill();
  } catch {
    // ignore
  }

  runningProcesses.delete(requestedKey);
  return { ok: true, stopped: true, gameKey: requestedKey };
});

// ───────────────────────────────────────────────────────────
// Updates
// ───────────────────────────────────────────────────────────
ipcMain.handle('update/remindLater', async () => {
  // Intentionally not persisted: the update prompt will show again on the
  // next app startup since nothing is written to disk here.
  pendingUpdateInfo = null;
  return { ok: true };
});

ipcMain.handle('app/getVersion', () => app.getVersion());

ipcMain.handle('app/setLanguage', (_evt, language) => {
  uiLanguage = normalizeUiLanguage(language);
  rebuildTrayMenu();
  return uiLanguage;
});

ipcMain.handle('update/check', async () => checkForUpdatesNow());

ipcMain.handle('update/getPending', async () => pendingUpdatePayload);

ipcMain.handle('update/install', async () => {
  if (!app.isPackaged) return { ok: false, error: 'Updates are only available in packaged builds.' };
  if (updateDownloading) return { ok: true };

  try {
    setupAutoUpdater();
    updateDownloading = true;
    await autoUpdater.downloadUpdate();

    // When update-downloaded fires, renderer can call quitAndInstall.
    return { ok: true };
  } catch (e) {
    updateDownloading = false;
    return { ok: false, error: String(e?.message || e || 'Failed to download update') };
  }
});

ipcMain.handle('update/quitAndInstall', async () => {
  if (!app.isPackaged) return { ok: false, error: 'Not packaged.' };
  try {
    closeSplashWindow();
    autoUpdater.quitAndInstall(true, true);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e || 'Failed to install update') };
  }
});
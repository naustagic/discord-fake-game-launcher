const { POPULAR_GAME_NAMES, normalizeName } = require('./popular-games');

const GENERIC_ICONS = ['gamepad', 'keyboard', 'trophy', 'headset', 'sword'];
const VALID_ID_RE = /^[0-9]+$/;
const VALID_HASH_RE = /^[a-zA-Z0-9_-]+$/;

const SPLASH_MIN_VISIBLE_MS = 4500;
const SPLASH_MAX_WAIT_MS = 20000;
const SPLASH_FADE_IN_MS = 300;
const SPLASH_FADE_OUT_MS = 450;
const SPLASH_COMPLETE_HOLD_MS = 300;

const STAGE_PROGRESS = {
  init: 10,
  'window-created': 28,
  'did-finish-load': 55,
  'icons-ready': 75,
  'main-ready': 88,
  complete: 100
};

const POPULAR_RANK = new Map();
POPULAR_GAME_NAMES.forEach((name, idx) => {
  const key = normalizeName(name);
  if (key && !POPULAR_RANK.has(key)) POPULAR_RANK.set(key, idx);
});

/**
 * Pure decision for whether the Electron HTML splash window should be created.
 * Portable builds already display portable.splashImage during NSIS extraction,
 * and --minimized / --start-minimized launches straight to the tray.
 */
function shouldShowSplash({ argv = [], isPortable = false } = {}) {
  if (isPortable) return false;
  const list = Array.isArray(argv) ? argv : [];
  for (const arg of list) {
    const lower = String(arg || '').toLowerCase();
    if (lower === '--minimized' || lower === '--start-minimized') return false;
  }
  return true;
}

function formatAppVersion(version) {
  const raw = String(version || '').trim();
  if (!raw) return 'v0.0.0';
  return raw.startsWith('v') || raw.startsWith('V') ? `v${raw.slice(1)}` : `v${raw}`;
}

/**
 * Computes aligned bounds for both the splash window and the main window,
 * clamping to the target display workArea with a safe margin on small screens.
 */
function computeAlignedBounds({
  workArea,
  targetWidth = 1100,
  targetHeight = 700,
  margin = 48
} = {}) {
  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) {
    return { width: targetWidth, height: targetHeight };
  }

  const maxW = Math.max(320, workArea.width - margin);
  const maxH = Math.max(240, workArea.height - margin);
  const width = Math.min(targetWidth, maxW);
  const height = Math.min(targetHeight, maxH);
  const originX = Number.isFinite(workArea.x) ? workArea.x : 0;
  const originY = Number.isFinite(workArea.y) ? workArea.y : 0;

  return {
    width,
    height,
    x: Math.round(originX + (workArea.width - width) / 2),
    y: Math.round(originY + (workArea.height - height) / 2)
  };
}

/**
 * Computes mosaic grid dimensions (columns x rows) scaled to the window size.
 */
function computeMosaicGrid(width = 1100, height = 700) {
  const w = Math.max(320, Number(width) || 1100);
  const h = Math.max(240, Number(height) || 700);
  const cols = Math.max(5, Math.min(10, Math.round(w / 138)));
  const rows = Math.max(3, Math.min(6, Math.round(h / 140)));
  return { cols, rows, totalTiles: cols * rows };
}

/**
 * Computes monotonic progress in [0, 100]. Never reaches 100 unless `readyToComplete`
 * is true (mainWindow ready AND SPLASH_MIN_VISIBLE_MS elapsed), and advances
 * asymptotically toward 96% when loading or minimum time is still running.
 */
function computeSplashProgress({
  currentProgress = 0,
  stage = 'init',
  visibleElapsedMs = 0,
  minVisibleMs = SPLASH_MIN_VISIBLE_MS,
  readyToComplete = false
} = {}) {
  const prev = Math.max(0, Math.min(100, Number(currentProgress) || 0));
  if (readyToComplete) return 100;

  const stageFloor = STAGE_PROGRESS[stage] ?? 10;
  const ratio = minVisibleMs > 0 ? Math.max(0, visibleElapsedMs / minVisibleMs) : 1;
  // Asymptotic curve toward 96%: climbs smoothly over minVisibleMs and slows past 1.0
  const timeTarget = Math.min(96, 12 + 84 * (1 - Math.exp(-2.4 * ratio)));
  const candidate = Math.min(96, Math.max(stageFloor, Math.round(timeTarget)));
  return Math.max(prev, candidate);
}

/**
 * Pure state machine coordinating SPLASH_MIN_VISIBLE_MS, SPLASH_MAX_WAIT_MS,
 * completion hold and fade-out, with injectable timers for unit testing.
 */
function createSplashLifecycle({
  minVisibleMs = SPLASH_MIN_VISIBLE_MS,
  maxWaitMs = SPLASH_MAX_WAIT_MS,
  completeHoldMs = SPLASH_COMPLETE_HOLD_MS,
  fadeOutMs = SPLASH_FADE_OUT_MS,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  onProgress = () => {},
  onFadeOut = () => {},
  onClose = () => {}
} = {}) {
  let visibleAt = null;
  let mainReady = false;
  let closing = false;
  let closed = false;
  let progress = 10;
  let stage = 'init';
  let minTimer = null;
  let maxTimer = null;
  let holdTimer = null;
  let fadeTimer = null;

  function clearAllTimers() {
    if (minTimer) { clearTimer(minTimer); minTimer = null; }
    if (maxTimer) { clearTimer(maxTimer); maxTimer = null; }
    if (holdTimer) { clearTimer(holdTimer); holdTimer = null; }
    if (fadeTimer) { clearTimer(fadeTimer); fadeTimer = null; }
  }

  function emitProgress(next) {
    if (next <= progress) return;
    progress = next;
    onProgress(progress);
  }

  function startCloseSequence() {
    if (closing || closed) return;
    closing = true;
    clearAllTimers();
    emitProgress(100);

    holdTimer = setTimer(() => {
      holdTimer = null;
      if (closed) return;
      onFadeOut();
      fadeTimer = setTimer(() => {
        fadeTimer = null;
        if (closed) return;
        closed = true;
        onClose();
      }, fadeOutMs);
    }, completeHoldMs);
  }

  function checkReadyToComplete() {
    if (closing || closed || !mainReady) return;
    const elapsed = visibleAt == null ? 0 : Math.max(0, now() - visibleAt);
    if (visibleAt != null && elapsed >= minVisibleMs) {
      startCloseSequence();
    }
  }

  function markVisible() {
    if (closed || visibleAt != null) return;
    visibleAt = now();
    minTimer = setTimer(() => {
      minTimer = null;
      checkReadyToComplete();
    }, minVisibleMs);
    maxTimer = setTimer(() => {
      maxTimer = null;
      startCloseSequence();
    }, maxWaitMs);
    checkReadyToComplete();
  }

  function setStage(nextStage) {
    if (closing || closed) return;
    stage = nextStage;
    const elapsed = visibleAt == null ? 0 : Math.max(0, now() - visibleAt);
    const next = computeSplashProgress({
      currentProgress: progress,
      stage,
      visibleElapsedMs: elapsed,
      minVisibleMs,
      readyToComplete: false
    });
    emitProgress(next);
  }

  function tick() {
    if (closing || closed || visibleAt == null) return progress;
    const elapsed = Math.max(0, now() - visibleAt);
    const next = computeSplashProgress({
      currentProgress: progress,
      stage,
      visibleElapsedMs: elapsed,
      minVisibleMs,
      readyToComplete: false
    });
    emitProgress(next);
    return progress;
  }

  function markMainReady() {
    if (closing || closed) return;
    mainReady = true;
    setStage('main-ready');
    if (visibleAt == null) {
      // Splash never became visible (e.g. failed before ready-to-show): close immediately
      forceClose();
      return;
    }
    checkReadyToComplete();
  }

  function forceClose() {
    if (closed) return;
    closing = true;
    closed = true;
    clearAllTimers();
    onClose();
  }

  return {
    markVisible,
    setStage,
    tick,
    markMainReady,
    forceClose,
    getState: () => ({ visibleAt, mainReady, closing, closed, progress, stage })
  };
}

/**
 * Selects up to `count` detectable games, placing recognizable popular games
 * (from POPULAR_GAME_NAMES) first in priority order, then filling any remaining
 * slots evenly from the rest of Discord's detectable list.
 */
function selectSplashGames(detectableApps, { count = 56 } = {}) {
  if (!Array.isArray(detectableApps) || count <= 0) return [];

  const popularMatches = [];
  const otherWithIcons = [];
  const otherWithoutIcons = [];
  const seenIds = new Set();
  const seenPopularRanks = new Set();

  for (const entry of detectableApps) {
    const id = String(entry?.id || '').trim();
    const name = String(entry?.name || '').trim();
    if (!VALID_ID_RE.test(id) || !name || seenIds.has(id)) continue;
    seenIds.add(id);

    const icon = String(entry?.icon || '').trim();
    const hasHash = VALID_HASH_RE.test(icon);
    const item = {
      id,
      name,
      icon: hasHash ? icon : '',
      url: hasHash ? `https://cdn.discordapp.com/app-icons/${id}/${icon}.png?size=256` : ''
    };

    const rank = POPULAR_RANK.get(normalizeName(name));
    if (rank !== undefined && !seenPopularRanks.has(rank)) {
      seenPopularRanks.add(rank);
      popularMatches.push({ rank, item });
    } else if (hasHash) {
      otherWithIcons.push(item);
    } else {
      otherWithoutIcons.push(item);
    }
  }

  popularMatches.sort((a, b) => a.rank - b.rank);
  const picked = popularMatches.map(p => p.item).slice(0, count);

  if (picked.length < count) {
    const remaining = count - picked.length;
    const pool = otherWithIcons.length >= remaining
      ? otherWithIcons
      : otherWithIcons.concat(otherWithoutIcons);

    if (pool.length <= remaining) {
      picked.push(...pool);
    } else {
      const step = pool.length / remaining;
      for (let i = 0; i < remaining; i++) {
        picked.push(pool[Math.floor(i * step)]);
      }
    }
  }

  return picked;
}

/**
 * Builds the `totalTiles` items for the splash mosaic.
 * Uses all available cached/resolved game icons first (never leaving empty
 * placeholders between icons) and only falls back to original generic SVG
 * icons when fewer than `totalTiles` game icons are available.
 */
function buildSplashTiles({ games = [], cachedSources = new Map(), totalTiles = 40 } = {}) {
  const tiles = [];
  const list = Array.isArray(games) ? games : [];
  const hasMap = cachedSources instanceof Map;

  for (const g of list) {
    if (tiles.length >= totalTiles) break;
    if (!g) continue;
    const src = hasMap ? cachedSources.get(String(g.id)) : '';
    if (src) {
      tiles.push({ kind: 'image', src: String(src), name: String(g.name || '') });
    }
  }

  while (tiles.length < totalTiles) {
    const idx = tiles.length;
    tiles.push({ kind: 'generic', icon: GENERIC_ICONS[idx % GENERIC_ICONS.length] });
  }

  return tiles;
}

/**
 * Resolves up to `targetCount` game icon Buffers using injected fetchers,
 * with bounded concurrency and exponential-backoff retries.
 */
async function resolveIconsWithRetry({
  games = [],
  targetCount = 40,
  concurrency = 6,
  maxAttempts = 3,
  baseDelayMs = 150,
  fetchIconBuffer,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  const resolved = new Map();
  if (!Array.isArray(games) || games.length === 0 || typeof fetchIconBuffer !== 'function') {
    return resolved;
  }

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), games.length);

  async function attemptGame(game) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (resolved.size >= targetCount) return;
      try {
        const buf = await fetchIconBuffer(game);
        if (Buffer.isBuffer(buf) && buf.length > 0) {
          if (resolved.size < targetCount) {
            resolved.set(String(game.id), buf);
          }
          return;
        }
      } catch {
        // retry with backoff
      }
      if (attempt + 1 < maxAttempts) {
        await sleep(baseDelayMs * Math.pow(2, attempt));
      }
    }
  }

  async function worker() {
    while (resolved.size < targetCount) {
      const idx = cursor;
      cursor += 1;
      if (idx >= games.length) return;
      await attemptGame(games[idx]);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return resolved;
}

/**
 * Validates that a Buffer is a well-formed 24-bit uncompressed BMP.
 */
function validateBmpBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 54) return false;
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) return false; // 'BM'
  const dataOffset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  if (width <= 0 || height <= 0 || bpp !== 24 || compression !== 0) return false;
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  return buf.length >= dataOffset + rowStride * height;
}

module.exports = {
  GENERIC_ICONS,
  SPLASH_MIN_VISIBLE_MS,
  SPLASH_MAX_WAIT_MS,
  SPLASH_FADE_IN_MS,
  SPLASH_FADE_OUT_MS,
  SPLASH_COMPLETE_HOLD_MS,
  STAGE_PROGRESS,
  shouldShowSplash,
  formatAppVersion,
  computeAlignedBounds,
  computeMosaicGrid,
  computeSplashProgress,
  createSplashLifecycle,
  selectSplashGames,
  buildSplashTiles,
  resolveIconsWithRetry,
  validateBmpBuffer
};

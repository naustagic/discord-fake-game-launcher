const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  GENERIC_ICONS,
  SPLASH_MIN_VISIBLE_MS,
  SPLASH_MAX_WAIT_MS,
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
} = require('../src/splash-logic');
const {
  WIDTH,
  HEIGHT,
  decodePng,
  pngToBmp24Buffer,
  stampVersionOnBmp24,
  generateSplashBmpBuffer
} = require('../scripts/generate-splash-bmp');

test('SPLASH_MIN_VISIBLE_MS is 4500ms and lifecycle respects min, ready, hold and fade-out', () => {
  assert.equal(SPLASH_MIN_VISIBLE_MS, 4500);
  assert.ok(SPLASH_MAX_WAIT_MS >= SPLASH_MIN_VISIBLE_MS);

  let fakeNow = 1000;
  let nextId = 1;
  const timers = new Map();
  const events = [];

  const lc = createSplashLifecycle({
    minVisibleMs: SPLASH_MIN_VISIBLE_MS,
    maxWaitMs: 20000,
    completeHoldMs: 300,
    fadeOutMs: 450,
    now: () => fakeNow,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, runAt: fakeNow + ms });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    onProgress: (p) => events.push(`p:${p}`),
    onFadeOut: () => events.push('fade-out'),
    onClose: () => events.push('close')
  });

  const advanceTo = (targetMs) => {
    fakeNow = targetMs;
    while (true) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.runAt <= fakeNow)
        .sort((a, b) => a[1].runAt - b[1].runAt);
      if (due.length === 0) break;
      const [id, t] = due[0];
      timers.delete(id);
      t.fn();
    }
  };

  lc.markVisible();
  lc.setStage('window-created');
  advanceTo(2500); // 1500ms elapsed (< 4500ms)
  lc.markMainReady();
  assert.equal(lc.getState().closed, false);
  assert.equal(lc.getState().closing, false);
  assert.ok(lc.getState().progress < 100);

  // At 4500ms after markVisible (1000 + 4500 = 5500), complete starts
  advanceTo(5500);
  assert.equal(lc.getState().progress, 100);
  assert.equal(lc.getState().closing, true);
  assert.equal(lc.getState().closed, false);

  // After hold (300ms -> 5800), fade-out fires
  advanceTo(5800);
  assert.ok(events.includes('fade-out'));
  assert.equal(lc.getState().closed, false);

  // After fade-out (450ms -> 6250), close fires
  advanceTo(6250);
  assert.equal(lc.getState().closed, true);
  assert.ok(events.includes('close'));
});

test('splash lifecycle closes via maxWaitMs safety timeout if mainWindow never becomes ready', () => {
  let fakeNow = 0;
  let nextId = 1;
  const timers = new Map();
  let closed = false;

  const lc = createSplashLifecycle({
    minVisibleMs: 4500,
    maxWaitMs: 20000,
    completeHoldMs: 300,
    fadeOutMs: 450,
    now: () => fakeNow,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, runAt: fakeNow + ms });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    onClose: () => { closed = true; }
  });

  lc.markVisible();
  const limit = 20750;
  while (timers.size > 0) {
    const due = [...timers.entries()]
      .filter(([, t]) => t.runAt <= limit)
      .sort((a, b) => a[1].runAt - b[1].runAt);
    if (due.length === 0) break;
    const [id, t] = due[0];
    timers.delete(id);
    fakeNow = t.runAt;
    t.fn();
  }
  assert.equal(closed, true);
});

test('computeSplashProgress is monotonic, never hits 100 early and grows asymptotically', () => {
  let p = computeSplashProgress({ currentProgress: 0, stage: 'init', visibleElapsedMs: 0 });
  assert.ok(p >= 10 && p < 100);

  const p2 = computeSplashProgress({ currentProgress: p, stage: 'window-created', visibleElapsedMs: 2000 });
  assert.ok(p2 >= p && p2 < 100);

  // Even past minVisibleMs, if not readyToComplete, never reaches 100
  const p3 = computeSplashProgress({ currentProgress: p2, stage: 'main-ready', visibleElapsedMs: 12000, readyToComplete: false });
  assert.ok(p3 >= p2 && p3 <= 96);

  // Never regresses even with an earlier stage
  const p4 = computeSplashProgress({ currentProgress: p3, stage: 'init', visibleElapsedMs: 100, readyToComplete: false });
  assert.equal(p4, p3);

  // Reaches 100 only when readyToComplete is true
  assert.equal(computeSplashProgress({ currentProgress: p4, readyToComplete: true }), 100);
});

test('computeAlignedBounds centers on monitor and clamps for small screens', () => {
  const big = computeAlignedBounds({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } });
  assert.deepEqual(big, { width: 1100, height: 700, x: 410, y: 170 });

  const secondaryMonitor = computeAlignedBounds({ workArea: { x: 1920, y: 0, width: 1920, height: 1040 } });
  assert.deepEqual(secondaryMonitor, { width: 1100, height: 700, x: 2330, y: 170 });

  const smallLaptop = computeAlignedBounds({ workArea: { x: 0, y: 0, width: 1366, height: 728 } });
  assert.equal(smallLaptop.width, 1100);
  assert.equal(smallLaptop.height, 680);
  assert.equal(smallLaptop.x, 133);
  assert.equal(smallLaptop.y, 24);
});

test('computeMosaicGrid scales grid dimensions with window size', () => {
  const mainGrid = computeMosaicGrid(1100, 700);
  assert.equal(mainGrid.cols, 8);
  assert.equal(mainGrid.rows, 5);
  assert.equal(mainGrid.totalTiles, 40);

  const compactGrid = computeMosaicGrid(640, 380);
  assert.ok(compactGrid.cols >= 5 && compactGrid.rows >= 3);
  assert.equal(compactGrid.totalTiles, compactGrid.cols * compactGrid.rows);
});

test('shouldShowSplash returns false for --minimized, --start-minimized and portable', () => {
  assert.equal(shouldShowSplash({ argv: ['app.exe'], isPortable: false }), true);
  assert.equal(shouldShowSplash({ argv: ['app.exe', '--minimized'], isPortable: false }), false);
  assert.equal(shouldShowSplash({ argv: ['app.exe', '--START-MINIMIZED'], isPortable: false }), false);
  assert.equal(shouldShowSplash({ argv: ['app.exe'], isPortable: true }), false);
});

test('formatAppVersion normalizes version from package.json dynamically', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(formatAppVersion(pkg.version), `v${pkg.version}`);
  assert.equal(formatAppVersion('v1.2.3'), 'v1.2.3');
  assert.equal(formatAppVersion(''), 'v0.0.0');
});

test('selectSplashGames places popular games first in priority order and deduplicates', () => {
  const input = [
    { id: '9001', name: 'Obscure Game 1', icon: 'hash1' },
    { id: '9002', name: 'Minecraft' },
    { id: '9003', name: 'Obscure Game 2', icon: 'hash2' },
    { id: '9004', name: 'Fortnite', icon: 'fn_hash' },
    { id: '9005', name: 'VALORANT' },
    { id: '9004', name: 'Fortnite', icon: 'fn_hash' }
  ];

  const selected = selectSplashGames(input, { count: 5 });
  assert.equal(selected.length, 5);
  assert.deepEqual(
    selected.slice(0, 3).map(g => g.name),
    ['Fortnite', 'VALORANT', 'Minecraft']
  );
  assert.equal(selected[0].url, 'https://cdn.discordapp.com/app-icons/9004/fn_hash.png?size=256');
  assert.equal(selected[1].url, '');
});

test('buildSplashTiles packs all available game icons first with zero middle placeholders', () => {
  const games = [
    { id: '100', name: 'Game A' },
    { id: '200', name: 'No Cache B' },
    { id: '300', name: 'Game C' },
    { id: '400', name: 'Game D' },
    { id: '500', name: 'No Cache E' },
    { id: '600', name: 'Game F' }
  ];
  const cached = new Map([
    ['100', 'file:///cache/100.png'],
    ['300', 'file:///cache/300.png'],
    ['400', 'file:///cache/400.png'],
    ['600', 'file:///cache/600.png']
  ]);

  const fullTiles = buildSplashTiles({ games, cachedSources: cached, totalTiles: 4 });
  assert.equal(fullTiles.length, 4);
  assert.ok(fullTiles.every(t => t.kind === 'image'));
  assert.deepEqual(fullTiles.map(t => t.name), ['Game A', 'Game C', 'Game D', 'Game F']);

  const partialTiles = buildSplashTiles({ games, cachedSources: cached, totalTiles: 6 });
  assert.equal(partialTiles.length, 6);
  assert.ok(partialTiles.slice(0, 4).every(t => t.kind === 'image'));
  assert.ok(partialTiles.slice(4, 6).every(t => t.kind === 'generic' && GENERIC_ICONS.includes(t.icon)));
});

test('resolveIconsWithRetry retries transient failures with backoff and stops at targetCount', async () => {
  const attempts = new Map();
  const games = [
    { id: '1', name: 'Flaky' },
    { id: '2', name: 'AlwaysFails' },
    { id: '3', name: 'Immediate' },
    { id: '4', name: 'ExtraUnused' }
  ];

  const resolved = await resolveIconsWithRetry({
    games,
    targetCount: 2,
    concurrency: 2,
    maxAttempts: 3,
    baseDelayMs: 1,
    sleep: async () => {},
    fetchIconBuffer: async (g) => {
      const n = (attempts.get(g.id) || 0) + 1;
      attempts.set(g.id, n);
      if (g.id === '1') return n >= 2 ? Buffer.from('ok1') : null;
      if (g.id === '2') throw new Error('network error');
      return Buffer.from(`ok${g.id}`);
    }
  });

  assert.equal(resolved.size, 2);
  assert.equal(resolved.get('1').toString(), 'ok1');
  assert.equal(resolved.get('3').toString(), 'ok3');
  assert.equal(attempts.get('2'), 3);
});

function makeTinyPngRgba(w, h) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const scanlines = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    scanlines[y * (1 + w * 4)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (1 + w * 4) + 1 + x * 4;
      scanlines[o] = 120; scanlines[o + 1] = 140; scanlines[o + 2] = 255; scanlines[o + 3] = 255;
    }
  }
  const idat = zlib.deflateSync(scanlines);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('generateSplashBmpBuffer and pngToBmp24Buffer produce valid 24-bit BMPs', () => {
  const fallbackBmp = generateSplashBmpBuffer({ version: '0.1.0', decodedIcons: [] });
  assert.equal(validateBmpBuffer(fallbackBmp), true);
  assert.equal(fallbackBmp.readInt32LE(18), WIDTH);
  assert.equal(fallbackBmp.readInt32LE(22), HEIGHT);
  assert.equal(fallbackBmp.readUInt16LE(28), 24);
  assert.equal(fallbackBmp.length, 54 + Math.ceil((WIDTH * 3) / 4) * 4 * HEIGHT);

  const tinyPng = makeTinyPngRgba(6, 4);
  const decoded = decodePng(tinyPng);
  assert.ok(decoded);
  assert.equal(decoded.width, 6);
  assert.equal(decoded.height, 4);

  const converted = pngToBmp24Buffer(tinyPng);
  assert.equal(validateBmpBuffer(converted), true);
  assert.equal(converted.readInt32LE(18), 6);
  assert.equal(converted.readInt32LE(22), 4);
  assert.equal(validateBmpBuffer(Buffer.from('not-a-bmp')), false);

  // Version stamping modifies bottom-right corner pixels without breaking BMP structure
  const versionless = generateSplashBmpBuffer({ version: '', decodedIcons: [], includeVersion: false });
  const stamped = stampVersionOnBmp24(versionless, '9.9.9');
  assert.equal(validateBmpBuffer(stamped), true);
  assert.equal(stamped.length, versionless.length);
  assert.equal(Buffer.compare(versionless, stamped) !== 0, true);
  assert.equal(stampVersionOnBmp24(Buffer.from('bad'), '1.0.0'), null);
});

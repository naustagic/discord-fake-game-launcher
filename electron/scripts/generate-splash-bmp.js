const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

let splashLogic;
try {
  splashLogic = require('../src/splash-logic');
} catch (err) {
  console.warn(`warning: could not load splash-logic (${err.message}); using inline fallback`);
  splashLogic = {
    formatAppVersion: (v) => (v ? (String(v).startsWith('v') ? String(v) : `v${v}`) : 'v0.0.0'),
    selectSplashGames: () => [],
    buildSplashTiles: () => [],
    resolveIconsWithRetry: async () => new Map(),
    validateBmpBuffer: (buf) => Buffer.isBuffer(buf) && buf.length >= 54 && buf[0] === 0x42 && buf[1] === 0x4d
  };
}
const {
  formatAppVersion,
  selectSplashGames,
  buildSplashTiles,
  resolveIconsWithRetry,
  validateBmpBuffer
} = splashLogic;

if (require.main === module) {
  process.on('uncaughtException', (err) => {
    console.warn(`warning: uncaughtException in generate-splash-bmp: ${err?.message || err}`);
    process.exitCode = 0;
  });
  process.on('unhandledRejection', (reason) => {
    console.warn(`warning: unhandledRejection in generate-splash-bmp: ${reason?.message || reason}`);
    process.exitCode = 0;
  });
  const hardTimeout = setTimeout(() => {
    console.warn('warning: generate-splash-bmp timed out; exiting cleanly');
    process.exit(0);
  }, 45000);
  hardTimeout.unref();
}

const WIDTH = 1100;
const HEIGHT = 700;

// 5x7 bitmap font covering ASCII used by title, Dev credit and version.
const FONT_5X7 = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  ':': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  '_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  'D': [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  'a': [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  'b': [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x1e],
  'c': [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e],
  'd': [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  'e': [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  'f': [0x06, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x08],
  'g': [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x0e],
  'h': [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x11],
  'i': [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  'j': [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  'k': [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  'l': [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  'm': [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11],
  'n': [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
  'o': [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  'p': [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  'q': [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x01],
  'r': [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  's': [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  't': [0x08, 0x08, 0x1e, 0x08, 0x08, 0x09, 0x06],
  'u': [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  'v': [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  'w': [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
  'x': [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  'y': [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  'z': [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f]
};

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) return null;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) return null;

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) return null;
    const data = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (bitDepth !== 8 || interlace !== 0 || width <= 0 || height <= 0 || width > 2048 || height > 2048) {
        return null;
      }
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || idatChunks.length === 0) return null;

  const channelsMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsMap[colorType];
  if (!bpp) return null;

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  if (inflated.length < height * (stride + 1)) return null;

  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    const prevOff = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = inflated[srcOff + x];
      const left = x >= bpp ? raw[dstOff + x - bpp] : 0;
      const up = y > 0 ? raw[prevOff + x] : 0;
      const upLeft = (y > 0 && x >= bpp) ? raw[prevOff + x - bpp] : 0;

      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
      raw[dstOff + x] = recon;
    }
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * bpp;
      const o = (y * width + x) * 4;
      if (colorType === 6) {
        rgba[o] = raw[i]; rgba[o + 1] = raw[i + 1]; rgba[o + 2] = raw[i + 2]; rgba[o + 3] = raw[i + 3];
      } else if (colorType === 2) {
        rgba[o] = raw[i]; rgba[o + 1] = raw[i + 1]; rgba[o + 2] = raw[i + 2]; rgba[o + 3] = 255;
      } else if (colorType === 0) {
        rgba[o] = raw[i]; rgba[o + 1] = raw[i]; rgba[o + 2] = raw[i]; rgba[o + 3] = 255;
      } else if (colorType === 4) {
        rgba[o] = raw[i]; rgba[o + 1] = raw[i]; rgba[o + 2] = raw[i]; rgba[o + 3] = raw[i + 1];
      } else if (colorType === 3 && plte) {
        const idx = raw[i] * 3;
        rgba[o] = plte[idx] || 0;
        rgba[o + 1] = plte[idx + 1] || 0;
        rgba[o + 2] = plte[idx + 2] || 0;
        rgba[o + 3] = trns && raw[i] < trns.length ? trns[raw[i]] : 255;
      }
    }
  }

  return { width, height, rgba };
}

function encodeBmp24(rgb, width, height) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const out = Buffer.alloc(fileSize);

  out.write('BM', 0, 2, 'ascii');
  out.writeUInt32LE(fileSize, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(0, 30);
  out.writeUInt32LE(pixelBytes, 34);

  for (let y = 0; y < height; y++) {
    const bmpRow = height - 1 - y;
    const dstBase = 54 + bmpRow * rowStride;
    const srcBase = y * width * 3;
    for (let x = 0; x < width; x++) {
      out[dstBase + x * 3] = rgb[srcBase + x * 3 + 2];
      out[dstBase + x * 3 + 1] = rgb[srcBase + x * 3 + 1];
      out[dstBase + x * 3 + 2] = rgb[srcBase + x * 3];
    }
  }

  return out;
}

function pngToBmp24Buffer(pngBuf) {
  const decoded = decodePng(pngBuf);
  if (!decoded) return null;
  const { width, height, rgba } = decoded;
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) {
    rgb[o] = rgba[i];
    rgb[o + 1] = rgba[i + 1];
    rgb[o + 2] = rgba[i + 2];
  }
  return encodeBmp24(rgb, width, height);
}

function blendPixel(rgb, width, height, x, y, r, g, b, alpha) {
  if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
  const idx = (y * width + x) * 3;
  const a = Math.min(1, Math.max(0, alpha));
  rgb[idx] = Math.round(rgb[idx] * (1 - a) + r * a);
  rgb[idx + 1] = Math.round(rgb[idx + 1] * (1 - a) + g * a);
  rgb[idx + 2] = Math.round(rgb[idx + 2] * (1 - a) + b * a);
}

function fillRoundRect(rgb, w, h, rx, ry, rw, rh, radius, r, g, b, alpha) {
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const dx = Math.max(0, rx + radius - x, x - (rx + rw - 1 - radius));
      const dy = Math.max(0, ry + radius - y, y - (ry + rh - 1 - radius));
      if (dx * dx + dy * dy <= radius * radius) {
        blendPixel(rgb, w, h, x, y, r, g, b, alpha);
      }
    }
  }
}

function drawGenericGlyph(rgb, w, h, cx, cy, size, variant) {
  const colors = [
    [157, 146, 255],
    [110, 193, 255],
    [255, 209, 102],
    [92, 225, 230],
    [255, 122, 162]
  ];
  const [r, g, b] = colors[variant % colors.length];
  const half = Math.floor(size / 2);
  fillRoundRect(rgb, w, h, cx - half, cy - Math.floor(half * 0.65), size, Math.floor(size * 0.65), 4, r, g, b, 0.55);
  fillRoundRect(rgb, w, h, cx - Math.floor(half * 0.4), cy - 2, Math.floor(size * 0.4), 4, 1, 255, 255, 255, 0.6);
}

function drawText(rgb, w, h, text, startX, startY, scale, r, g, b, alpha = 1) {
  let cursor = startX;
  for (const ch of String(text || '')) {
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits & (1 << (4 - col))) === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            blendPixel(rgb, w, h, cursor + col * scale + sx, startY + row * scale + sy, r, g, b, alpha);
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

function drawSmoothText(rgb, w, h, text, startX, startY, scale, r, g, b) {
  // Subtle drop shadow + soft 1px AA halo + crisp foreground
  drawText(rgb, w, h, text, startX + 1, startY + 1, scale, 6, 8, 16, 0.72);
  drawText(rgb, w, h, text, startX - 1, startY, scale, r, g, b, 0.16);
  drawText(rgb, w, h, text, startX + 1, startY, scale, r, g, b, 0.16);
  drawText(rgb, w, h, text, startX, startY - 1, scale, r, g, b, 0.16);
  drawText(rgb, w, h, text, startX, startY + 1, scale, r, g, b, 0.16);
  drawText(rgb, w, h, text, startX, startY, scale, r, g, b, 1);
}

function measureTextWidth(text, scale) {
  const len = String(text || '').length;
  return len > 0 ? len * 6 * scale - scale : 0;
}

/**
 * Stamps the version string in the bottom-right corner of an existing 24-bit BMP
 * buffer in pure Node (no network, no Electron), preserving the rest of the image.
 */
function stampVersionOnBmp24(bmpBuf, version) {
  if (!validateBmpBuffer(bmpBuf)) return null;
  const out = Buffer.from(bmpBuf);
  const dataOffset = out.readUInt32LE(10);
  const width = out.readInt32LE(18);
  const rawHeight = out.readInt32LE(22);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const rowStride = Math.ceil((width * 3) / 4) * 4;

  const verText = formatAppVersion(version);
  const scale = width >= 900 ? 2 : 1;
  const textW = measureTextWidth(verText, scale);
  const marginX = width >= 900 ? 24 : 18;
  const marginY = width >= 900 ? 18 : 16;
  const startX = Math.max(0, width - marginX - textW);
  const startY = Math.max(0, height - marginY - 7 * scale);

  const blendBmp = (x, y, r, g, b, alpha) => {
    if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
    const bmpRow = topDown ? y : height - 1 - y;
    const idx = dataOffset + bmpRow * rowStride + x * 3;
    const a = Math.min(1, Math.max(0, alpha));
    out[idx] = Math.round(out[idx] * (1 - a) + b * a);
    out[idx + 1] = Math.round(out[idx + 1] * (1 - a) + g * a);
    out[idx + 2] = Math.round(out[idx + 2] * (1 - a) + r * a);
  };

  const drawCharPass = (dx, dy, r, g, b, alpha) => {
    let cursor = startX + dx;
    for (const ch of verText) {
      const glyph = FONT_5X7[ch] || FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        for (let col = 0; col < 5; col++) {
          if ((bits & (1 << (4 - col))) === 0) continue;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              blendBmp(cursor + col * scale + sx, startY + dy + row * scale + sy, r, g, b, alpha);
            }
          }
        }
      }
      cursor += 6 * scale;
    }
  };

  drawCharPass(1, 1, 6, 8, 16, 0.78);
  drawCharPass(-1, 0, 139, 200, 255, 0.16);
  drawCharPass(1, 0, 139, 200, 255, 0.16);
  drawCharPass(0, -1, 139, 200, 255, 0.16);
  drawCharPass(0, 1, 139, 200, 255, 0.16);
  drawCharPass(0, 0, 139, 200, 255, 1);

  return out;
}

function generateSplashBmpBuffer({ version, decodedIcons = [], includeVersion = true } = {}) {
  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const nx = (x - WIDTH / 2) / (WIDTH / 2);
      const ny = (y - HEIGHT * 0.42) / (HEIGHT * 0.6);
      const dist = Math.min(1, Math.sqrt(nx * nx + ny * ny));
      const t = 1 - dist;
      const idx = (y * WIDTH + x) * 3;
      rgb[idx] = Math.round(14 + t * 18);
      rgb[idx + 1] = Math.round(16 + t * 20);
      rgb[idx + 2] = Math.round(32 + t * 40);
    }
  }

  const cols = 8;
  const rows = 5;
  const tileW = 118;
  const tileH = 118;
  const gap = 14;
  const gridW = cols * tileW + (cols - 1) * gap;
  const gridH = rows * tileH + (rows - 1) * gap;
  const originX = Math.floor((WIDTH - gridW) / 2);
  const originY = Math.floor((HEIGHT - gridH) / 2);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const tx = originX + col * (tileW + gap);
      const ty = originY + row * (tileH + gap);
      fillRoundRect(rgb, WIDTH, HEIGHT, tx, ty, tileW, tileH, 16, 124, 108, 255, 0.14);

      const icon = decodedIcons[idx];
      if (icon && icon.rgba && icon.width > 0 && icon.height > 0) {
        for (let py = 0; py < tileH; py++) {
          const sy = Math.min(icon.height - 1, Math.floor((py / tileH) * icon.height));
          for (let px = 0; px < tileW; px++) {
            const sx = Math.min(icon.width - 1, Math.floor((px / tileW) * icon.width));
            const sIdx = (sy * icon.width + sx) * 4;
            const alpha = (icon.rgba[sIdx + 3] / 255) * 0.58;
            blendPixel(rgb, WIDTH, HEIGHT, tx + px, ty + py, icon.rgba[sIdx], icon.rgba[sIdx + 1], icon.rgba[sIdx + 2], alpha);
          }
        }
      } else {
        drawGenericGlyph(rgb, WIDTH, HEIGHT, tx + Math.floor(tileW / 2), ty + Math.floor(tileH / 2), 40, idx);
      }
    }
  }

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const nx = (x - WIDTH / 2) / (WIDTH / 2);
      const ny = (y - HEIGHT / 2) / (HEIGHT / 2);
      const dist = Math.min(1, Math.sqrt(nx * nx + ny * ny));
      const darken = 0.42 + dist * 0.48;
      blendPixel(rgb, WIDTH, HEIGHT, x, y, 10, 12, 22, darken);
    }
  }

  const badgeW = 680;
  const badgeH = 92;
  const badgeX = Math.floor((WIDTH - badgeW) / 2);
  const badgeY = Math.floor((HEIGHT - badgeH) / 2) - 16;
  fillRoundRect(rgb, WIDTH, HEIGHT, badgeX - 1, badgeY - 1, badgeW + 2, badgeH + 2, 18, 124, 108, 255, 0.45);
  fillRoundRect(rgb, WIDTH, HEIGHT, badgeX, badgeY, badgeW, badgeH, 18, 13, 15, 28, 0.88);

  const title = 'Discord Fake Game Launcher';
  const titleScale = 3;
  const titleW = measureTextWidth(title, titleScale);
  const titleX = Math.floor((WIDTH - titleW) / 2);
  const titleY = badgeY + Math.floor((badgeH - 7 * titleScale) / 2);
  drawSmoothText(rgb, WIDTH, HEIGHT, title, titleX, titleY, titleScale, 255, 255, 255);

  const barW = 360;
  const barX = Math.floor((WIDTH - barW) / 2);
  const barY = badgeY + badgeH + 24;
  fillRoundRect(rgb, WIDTH, HEIGHT, barX, barY, barW, 7, 3, 92, 140, 255, 0.92);

  for (let x = 0; x < WIDTH; x++) {
    blendPixel(rgb, WIDTH, HEIGHT, x, 0, 124, 108, 255, 0.55);
    blendPixel(rgb, WIDTH, HEIGHT, x, HEIGHT - 1, 62, 166, 255, 0.55);
  }
  for (let y = 0; y < HEIGHT; y++) {
    blendPixel(rgb, WIDTH, HEIGHT, 0, y, 124, 108, 255, 0.55);
    blendPixel(rgb, WIDTH, HEIGHT, WIDTH - 1, y, 62, 166, 255, 0.55);
  }

  drawSmoothText(rgb, WIDTH, HEIGHT, 'Dev: SaraLapia', 24, HEIGHT - 32, 2, 180, 185, 224);

  const bmp = encodeBmp24(rgb, WIDTH, HEIGHT);
  return includeVersion ? stampVersionOnBmp24(bmp, version) : bmp;
}

async function fetchGameIconBuffer(game, cacheDir, timeoutMs = 1500) {
  const cachedFile = path.join(cacheDir, `${game.id}.png`);
  if (fs.existsSync(cachedFile)) {
    const buf = fs.readFileSync(cachedFile);
    if (buf.length > 0) return buf;
  }

  let url = game.url;
  if (!url) {
    const rpcRes = await fetch(`https://discord.com/api/v10/applications/${game.id}/rpc`, {
      headers: { 'User-Agent': 'DiscordFakeGameLauncherBuild/0.1.0', 'Accept': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!rpcRes.ok) return null;
    const json = await rpcRes.json();
    if (!json || typeof json.icon !== 'string' || !/^[A-Za-z0-9_-]{4,64}$/.test(json.icon)) return null;
    url = `https://cdn.discordapp.com/app-icons/${game.id}/${json.icon}.png?size=256`;
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': 'DiscordFakeGameLauncherBuild/0.1.0' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 0) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachedFile, buf);
    return buf;
  }
  return null;
}

function tryCaptureViaElectron({ version = '', tiles, tmpDir, bgOnly = false, progress = 100 }) {
  if (process.env.DFGL_FORCE_ELECTRON_FAIL === '1') return null;
  try {
    const electronExe = require('electron');
    const captureScript = path.resolve(__dirname, 'capture-splash.js');
    const payloadPath = path.join(tmpDir, 'splash-payload.json');
    const outPngPath = path.join(tmpDir, 'splash-captured.png');
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(payloadPath, JSON.stringify({
      width: WIDTH,
      height: HEIGHT,
      cols: 8,
      rows: 5,
      progress,
      version,
      bgOnly,
      tiles
    }));

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;

    const result = spawnSync(electronExe, [captureScript, payloadPath, outPngPath], {
      stdio: 'pipe',
      timeout: 20000,
      env
    });
    if (result.status !== 0 || !fs.existsSync(outPngPath)) return null;

    const pngBuf = fs.readFileSync(outPngPath);
    const bmpBuf = pngToBmp24Buffer(pngBuf);
    if (bmpBuf && validateBmpBuffer(bmpBuf)) return bmpBuf;
  } catch {
    // Fall back to pure-Node BMP renderer
  }
  return null;
}

async function main() {
  const isCi = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
  const generateBaseMode = process.argv.includes('--generate-base');
  const offline = isCi || process.argv.includes('--offline') || process.env.DFGL_OFFLINE === '1';

  const rootDir = path.resolve(__dirname, '..');
  const pkgPath = path.join(rootDir, 'package.json');
  const baseBmpPath = path.join(rootDir, 'build', 'splash-bg.bmp');
  const outPath = path.join(rootDir, 'build', 'splash.bmp');
  const packedBgPath = path.join(rootDir, 'src', 'assets', 'splash-bg.jpg');
  const seedPath = path.join(rootDir, 'build-resources', 'dummygame', 'gamelist.seed.json');

  const pkg = (() => {
    try { return JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { return { version: '0.0.0' }; }
  })();
  const versionText = formatAppVersion(pkg?.version);

  // Fast deterministic path (CI or dist when splash-bg.bmp is already present and not --generate-base)
  if (!generateBaseMode && fs.existsSync(baseBmpPath)) {
    const baseBuf = fs.readFileSync(baseBmpPath);
    if (validateBmpBuffer(baseBuf) && baseBuf.readInt32LE(18) === WIDTH && Math.abs(baseBuf.readInt32LE(22)) === HEIGHT) {
      const stamped = stampVersionOnBmp24(baseBuf, versionText);
      if (stamped && validateBmpBuffer(stamped)) {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        try {
          if (fs.existsSync(outPath)) fs.chmodSync(outPath, 0o666);
        } catch { /* ignore */ }
        fs.writeFileSync(outPath, stamped);
        console.log(`Generated ${outPath} (${stamped.length} bytes, mode=${isCi ? 'ci-stamped' : 'stamped-base'}, version=${versionText})`);
        return;
      }
    }
    console.warn(`warning: ${baseBmpPath} is invalid or wrong dimensions; falling back to pure-Node BMP generation`);
  }

  // In CI without a valid splash-bg.bmp, never hit network or Electron
  if (isCi && !generateBaseMode) {
    const fallback = generateSplashBmpBuffer({ version: versionText, decodedIcons: [], includeVersion: true });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    try { if (fs.existsSync(outPath)) fs.chmodSync(outPath, 0o666); } catch { /* ignore */ }
    fs.writeFileSync(outPath, fallback);
    console.log(`Generated ${outPath} (${fallback.length} bytes, mode=ci-node-fallback, version=${versionText})`);
    return;
  }

  // Manual generation (--generate-base) or local dist without splash-bg.bmp
  const cacheDir = path.join(os.tmpdir(), 'dfgl-build-splash-cache');
  const captureTmpDir = path.join(os.tmpdir(), 'dfgl-build-splash-capture');

  let games = [];
  let resolvedMap = new Map();

  if (!offline) {
    try {
      let apps = [];
      if (fs.existsSync(seedPath)) {
        apps = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      } else {
        const res = await fetch('https://discord.com/api/applications/detectable', {
          headers: { 'User-Agent': 'DiscordFakeGameLauncherBuild/0.1.0' },
          signal: AbortSignal.timeout(4000)
        });
        if (res.ok) apps = await res.json();
      }
      games = selectSplashGames(apps, { count: 65 });
      resolvedMap = await resolveIconsWithRetry({
        games,
        targetCount: 40,
        concurrency: 8,
        maxAttempts: 3,
        baseDelayMs: 150,
        fetchIconBuffer: (g) => fetchGameIconBuffer(g, cacheDir, 1500)
      });
    } catch {
      resolvedMap = new Map();
    }
  }

  const cachedSources = new Map();
  const decodedIcons = [];
  for (const g of games) {
    const buf = resolvedMap.get(String(g.id));
    if (!buf) continue;
    const filePath = path.join(cacheDir, `${g.id}.png`);
    if (fs.existsSync(filePath)) {
      cachedSources.set(String(g.id), pathToFileURL(filePath).href);
    }
    const decoded = decodePng(buf);
    if (decoded) decodedIcons.push(decoded);
  }

  const tiles = buildSplashTiles({ games, cachedSources, totalTiles: 40 });

  if (generateBaseMode) {
    // Generate versionless splash-bg.bmp + packed src/assets/splash-bg.jpg
    let baseBmp = tryCaptureViaElectron({ version: '', tiles, tmpDir: captureTmpDir, bgOnly: false, progress: 100 });
    let mode = 'electron-offscreen';
    if (!baseBmp) {
      mode = 'node-fallback';
      baseBmp = generateSplashBmpBuffer({ version: '', decodedIcons, includeVersion: false });
    }
    fs.mkdirSync(path.dirname(baseBmpPath), { recursive: true });
    fs.writeFileSync(baseBmpPath, baseBmp);

    // Also refresh packed background JPG when Electron capture succeeds
    try {
      const electronExe = require('electron');
      const captureScript = path.resolve(__dirname, 'capture-splash.js');
      const pBg = path.join(captureTmpDir, 'packed-bg.json');
      fs.writeFileSync(pBg, JSON.stringify({ width: WIDTH, height: HEIGHT, cols: 8, rows: 5, bgOnly: true, tiles }));
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      if (process.env.DFGL_FORCE_ELECTRON_FAIL !== '1') {
        spawnSync(electronExe, [captureScript, pBg, packedBgPath], { stdio: 'pipe', timeout: 20000, env });
      }
    } catch { /* keep existing splash-bg.jpg */ }

    const stamped = stampVersionOnBmp24(baseBmp, versionText);
    fs.writeFileSync(outPath, stamped);
    console.log(`Generated ${baseBmpPath} and ${outPath} (${resolvedMap.size} icons, mode=${mode}, version=${versionText})`);
    return;
  }

  let bmp = tryCaptureViaElectron({ version: versionText, tiles, tmpDir: captureTmpDir, bgOnly: false, progress: 100 });
  let mode = 'electron-offscreen';

  if (!bmp) {
    mode = 'node-fallback';
    bmp = generateSplashBmpBuffer({ version: versionText, decodedIcons, includeVersion: true });
  }

  if (!validateBmpBuffer(bmp)) {
    throw new Error('Generated splash.bmp failed validation');
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bmp);
  console.log(`Generated ${outPath} (${bmp.length} bytes, ${resolvedMap.size} game icons, mode=${mode}, version=${versionText})`);
}

if (require.main === module) {
  main().catch((err) => {
    console.warn(`warning: failed to generate splash.bmp (${err.message}); writing fallback BMP`);
    try {
      const rootDir = path.resolve(__dirname, '..');
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
      const fallback = generateSplashBmpBuffer({ version: pkg.version, decodedIcons: [], includeVersion: true });
      fs.writeFileSync(path.join(rootDir, 'build', 'splash.bmp'), fallback);
    } catch { /* never fail the build */ }
    process.exitCode = 0;
  });
}

module.exports = {
  WIDTH,
  HEIGHT,
  decodePng,
  encodeBmp24,
  pngToBmp24Buffer,
  stampVersionOnBmp24,
  generateSplashBmpBuffer
};

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.disableHardwareAcceleration();

const [, , payloadPath, outImagePath] = process.argv;

app.whenReady().then(async () => {
  const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));
  const width = Number(payload.width) || 1100;
  const height = Number(payload.height) || 700;

  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    frame: false,
    show: false,
    backgroundColor: '#141526',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: true
    }
  });

  const query = {
    v: String(payload.version || ''),
    cols: String(payload.cols || 8),
    rows: String(payload.rows || 5),
    p: String(payload.progress ?? 100),
    static: '1'
  };
  if (Array.isArray(payload.tiles) && payload.tiles.length > 0) {
    query.tiles = JSON.stringify(payload.tiles);
  }
  if (payload.bgOnly) query.bgOnly = '1';
  if (payload.noPackedBg) query.noPackedBg = '1';

  await win.loadFile(path.resolve(__dirname, '..', 'src', 'renderer', 'splash.html'), { query });

  await new Promise((r) => setTimeout(r, 350));
  const image = await win.webContents.capturePage();
  const isJpg = /\.jpe?g$/i.test(outImagePath);
  const outBuf = isJpg ? image.toJPEG(86) : image.toPNG();
  if (!outBuf || outBuf.length === 0) throw new Error('capturePage returned empty image');

  fs.mkdirSync(path.dirname(outImagePath), { recursive: true });
  fs.writeFileSync(outImagePath, outBuf);
  win.destroy();
  app.exit(0);
}).catch((err) => {
  console.error('capture-splash failed:', err);
  app.exit(1);
});

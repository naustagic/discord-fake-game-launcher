const fs = require('fs');
const path = require('path');
const {
  DEFAULT_TEMP_KB,
  DEFAULT_DEST_KB,
  formatSpaceLabel,
  computeRequiredSpaceKb,
  generateSpaceNshContent
} = require('../src/space-logic');

function getDirSizeBytes(dirPath) {
  let total = 0;
  if (!fs.existsSync(dirPath)) return 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try { total += fs.statSync(full).size; } catch { /* ignore */ }
      }
    }
  }
  return total;
}

function main() {
  const rootDir = path.resolve(__dirname, '..');
  const unpackedDir = path.join(rootDir, 'dist', 'win-unpacked');
  const outPath = path.join(rootDir, 'build', 'space-requirements.nsh');

  const unpackedBytes = getDirSizeBytes(unpackedDir);
  const { tempKb, destKb } = computeRequiredSpaceKb({ unpackedBytes });
  const content = generateSpaceNshContent({ tempKb, destKb });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, 'utf8');
  console.log(`Generated ${outPath} (temp=${formatSpaceLabel(tempKb)}, dest=${formatSpaceLabel(destKb)})`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.warn(`warning: failed to generate space-requirements.nsh (${err.message}); writing defaults`);
    try {
      const outPath = path.resolve(__dirname, '..', 'build', 'space-requirements.nsh');
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, generateSpaceNshContent({ tempKb: DEFAULT_TEMP_KB, destKb: DEFAULT_DEST_KB }), 'utf8');
    } catch { /* never fail build */ }
    process.exitCode = 0;
  }
}

module.exports = {
  DEFAULT_TEMP_KB,
  DEFAULT_DEST_KB,
  formatSpaceLabel,
  computeRequiredSpaceKb,
  generateSpaceNshContent
};

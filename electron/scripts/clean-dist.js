const fs = require('fs');
const path = require('path');

const out = path.resolve(__dirname, '..', 'dist');

try {
  fs.rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
} catch (e) {
  console.error(`warning: could not fully clean ${out}: ${e.message}`);
}

fs.mkdirSync(out, { recursive: true });

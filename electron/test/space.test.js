const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_TEMP_KB,
  DEFAULT_DEST_KB,
  formatSpaceLabel,
  computeRequiredSpaceKb,
  generateSpaceNshContent,
  chooseTempRedirectDrive,
  getSpaceMessages
} = require('../src/space-logic');

test('formatSpaceLabel formats MB and GB with one decimal place and never KB', () => {
  assert.equal(formatSpaceLabel(430080), '420.0 MB');
  assert.equal(formatSpaceLabel(1048576), '1.0 GB');
  assert.equal(formatSpaceLabel(64405), '62.9 MB');
  assert.equal(formatSpaceLabel(0), '0.0 MB');
});

test('computeRequiredSpaceKb uses defaults when unpackedBytes <= 0 and adds 20% margin otherwise', () => {
  assert.deepEqual(computeRequiredSpaceKb({ unpackedBytes: 0 }), {
    tempKb: DEFAULT_TEMP_KB,
    destKb: DEFAULT_DEST_KB
  });

  const calc = computeRequiredSpaceKb({
    unpackedBytes: 270 * 1024 * 1024,
    archiveBytes: 76 * 1024 * 1024,
    marginRatio: 0.2
  });
  assert.equal(calc.destKb, Math.ceil(270 * 1024 * 1.2));
  assert.equal(calc.tempKb, Math.ceil((270 + 76) * 1024 * 1.2));
});

test('generateSpaceNshContent produces valid NSIS !define directives', () => {
  const nsh = generateSpaceNshContent({ tempKb: 430080, destKb: 340992 });
  assert.ok(nsh.includes('!define DFGL_REQ_TEMP_KB 430080'));
  assert.ok(nsh.includes('!define DFGL_REQ_DEST_KB 340992'));
  assert.ok(nsh.includes('!define DFGL_REQ_TEMP_LABEL "420.0 MB"'));
  assert.ok(nsh.includes('!define DFGL_REQ_DEST_LABEL "333.0 MB"'));
});

test('chooseTempRedirectDrive picks largest writable fixed drive, ignores removable/unwritable and breaks ties', () => {
  // Multiple drives, removable ignored, largest fixed chosen
  const pick1 = chooseTempRedirectDrive({
    tempDrive: 'C',
    destDrive: 'C',
    requiredTempKb: 430080,
    drives: [
      { letter: 'C', type: 'fixed', writable: true, freeKb: 60000 },
      { letter: 'D', type: 'removable', writable: true, freeKb: 50000000 },
      { letter: 'E', type: 'fixed', writable: false, freeKb: 20000000 },
      { letter: 'F', type: 'fixed', writable: true, freeKb: 10000000 },
      { letter: 'G', type: 'fixed', writable: true, freeKb: 4000000 }
    ]
  });
  assert.deepEqual(pick1, { letter: 'F', freeKb: 10000000 });

  // Tie-breaker prefers drive != destDrive
  const pickTie = chooseTempRedirectDrive({
    tempDrive: 'C',
    destDrive: 'E',
    requiredTempKb: 430080,
    drives: [
      { letter: 'E', type: 'fixed', writable: true, freeKb: 5000000 },
      { letter: 'F', type: 'fixed', writable: true, freeKb: 5000000 }
    ]
  });
  assert.deepEqual(pickTie, { letter: 'F', freeKb: 5000000 });

  // Only TEMP drive exists or none has enough space -> null
  assert.equal(chooseTempRedirectDrive({
    tempDrive: 'C',
    requiredTempKb: 430080,
    drives: [
      { letter: 'C', type: 'fixed', writable: true, freeKb: 5000000 },
      { letter: 'D', type: 'fixed', writable: true, freeKb: 100000 }
    ]
  }), null);
});

test('getSpaceMessages returns localized messages for pt-BR, en and es', () => {
  for (const lang of ['pt-BR', 'en', 'es']) {
    const msgs = getSpaceMessages(lang);
    assert.ok(msgs.redirectConfirm.includes('{tempDrive}'));
    assert.ok(msgs.destInsufficient.includes('{missing}'));
  }
});

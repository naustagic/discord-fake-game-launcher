const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSearchText, compactSearchText, matchesGameQuery, gameSearchKey } = require('../src/search');

test('normalizeSearchText strips accents, punctuation, symbols and case', () => {
  assert.equal(normalizeSearchText('Pokémon: Let\'s GO!'), 'pokémon let s go'.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  assert.equal(normalizeSearchText('Call of Duty™: Modern Warfare 4'), 'call of duty modern warfare 4');
  assert.equal(normalizeSearchText('  MIR   4  '), 'mir 4');
  assert.equal(normalizeSearchText('ARC Raiders'), 'arc raiders');
});

test('compactSearchText removes spaces', () => {
  assert.equal(compactSearchText('MIR 4'), 'mir4');
  assert.equal(compactSearchText('Call of Duty: Modern Warfare 4'), 'callofdutymodernwarfare4');
});

test('empty query matches everything', () => {
  assert.equal(matchesGameQuery({ name: 'Anything' }, ''), true);
  assert.equal(matchesGameQuery({ name: 'Anything' }, '   '), true);
  assert.equal(matchesGameQuery(null, ''), true);
});

test('matches by case-insensitive substring on name', () => {
  const game = { name: 'Call of Duty: Modern Warfare 4', exe: 'cod26-cod.exe', id: '1511443377927880775' };
  assert.equal(matchesGameQuery(game, 'modern warfare'), true);
  assert.equal(matchesGameQuery(game, 'MODERN WARFARE'), true);
  assert.equal(matchesGameQuery(game, 'call of duty'), true);
});

test('matches ignoring spaces and punctuation (mir4 vs MIR 4, arc vs ARC)', () => {
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'win64/mir4s.exe', id: '1124351982908493894' }, 'mir4'), true);
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'win64/mir4s.exe' }, 'mir 4'), true);
  assert.equal(matchesGameQuery({ name: 'ARC Raiders', exe: 'pioneergame.exe' }, 'arc raiders'), true);
  assert.equal(matchesGameQuery({ name: 'ARC Raiders', exe: 'pioneergame.exe' }, 'arcraiders'), true);
});

test('matches accents-insensitively', () => {
  assert.equal(matchesGameQuery({ name: 'Pokémon', exe: 'pokemon.exe' }, 'pokemon'), true);
  assert.equal(matchesGameQuery({ name: 'Pokemon', exe: 'x.exe' }, 'pokémon'), true);
});

test('matches by executable name and id', () => {
  const game = { name: 'Some Game', exe: 'bin/cod26-cod.exe', id: '1511443377927880775', exes: ['sp26-cod.exe'] };
  assert.equal(matchesGameQuery(game, 'cod26-cod'), true);
  assert.equal(matchesGameQuery(game, 'cod26-cod.exe'), true);
  assert.equal(matchesGameQuery(game, 'sp26-cod'), true);
  assert.equal(matchesGameQuery(game, '1511443377927880775'), true);
});

test('token AND matching: all tokens must be present', () => {
  const game = { name: 'Call of Duty: Modern Warfare 4', exe: 'cod26-cod.exe' };
  assert.equal(matchesGameQuery(game, 'call warfare'), true);
  assert.equal(matchesGameQuery(game, 'call battle'), false);
});

test('does not match unrelated terms', () => {
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'mir4s.exe' }, 'arch raiders'), false);
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'mir4s.exe' }, 'xyz'), false);
});

test('gameSearchKey combines normalized name and executable basename', () => {
  assert.equal(gameSearchKey('MIR 4', 'win64/mir4s.exe'), 'mir 4 mir4s exe');
});

test('mw4 finds Call of Duty: Modern Warfare 4 via acronym', () => {
  const game = { name: 'Call of Duty: Modern Warfare 4', exe: 'cod26-cod.exe', id: '1511443377927880775' };
  assert.equal(matchesGameQuery(game, 'mw4'), true);
  assert.equal(matchesGameQuery(game, 'MW4'), true);
  assert.equal(matchesGameQuery(game, 'modern warfare 4'), true);
  assert.equal(matchesGameQuery(game, 'modern warfare'), true);
});

test('acronym matching for other games', () => {
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'mir4s.exe' }, 'mir4'), true);
  assert.equal(matchesGameQuery({ name: 'ARC Raiders', exe: 'pioneergame.exe' }, 'ar'), true);
});

test('fuzzy matching tolerates small typos (arch -> arc, raidr -> raiders)', () => {
  const arc = { name: 'ARC Raiders', exe: 'pioneergame.exe' };
  assert.equal(matchesGameQuery(arc, 'arch raiders'), true);
  assert.equal(matchesGameQuery(arc, 'ARC Raiders'), true);
  assert.equal(matchesGameQuery(arc, 'arc raider'), true);
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'mir4s.exe' }, 'mir 4'), true);
});

test('fuzzy does not match totally unrelated games', () => {
  assert.equal(matchesGameQuery({ name: 'ARC Raiders', exe: 'pioneergame.exe' }, 'arch raiders simulator'), false);
  assert.equal(matchesGameQuery({ name: 'MIR 4', exe: 'mir4s.exe' }, 'arc raiders'), false);
});

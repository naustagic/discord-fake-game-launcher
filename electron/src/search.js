'use strict';

function normalizeSearchText(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compactSearchText(value) {
  return normalizeSearchText(value).replace(/\s+/g, '');
}

function exeParts(exe) {
  const value = String(exe == null ? '' : exe).replace(/\\/g, '/');
  const parts = value.split('/').filter(Boolean);
  const base = parts.length ? parts[parts.length - 1] : value;
  return [value, base];
}

function gameSearchKey(name, exe) {
  return normalizeSearchText(name) + ' ' + normalizeSearchText(exeParts(exe)[1]);
}

const ACRONYM_STOPWORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'in', 'on', 'for', 'to', 'or', 'le', 'la', 'les', 'de', 'du', 'des', 'el', 'los', 'las', 'der', 'die', 'das', 'und', 'e', 'o', 'os', 'as', 'do', 'da'
]);

function buildAcronyms(name) {
  const words = normalizeSearchText(name).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const full = words.map(w => w[0] || '').join('');
  const noStop = words.filter(w => !ACRONYM_STOPWORDS.has(w)).map(w => w[0] || '').join('');
  const out = [full];
  if (noStop && noStop !== full) out.push(noStop);
  return out.filter(a => a.length >= 2);
}

function levenshtein(a, b) {
  a = String(a || '');
  b = String(b || '');
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prevPrev = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, prevPrev[j - 2] + 1);
      }
      cur[j] = best;
    }
    prevPrev = prev;
    prev = cur;
  }
  return prev[b.length];
}

function tokenMatchesFuzzy(tok, words) {
  if (tok.length < 4) return words.includes(tok);
  const maxDist = tok.length >= 7 ? 2 : 1;
  for (const w of words) {
    if (w === tok) return true;
    if (Math.abs(w.length - tok.length) > maxDist) continue;
    if (levenshtein(w, tok) <= maxDist) return true;
  }
  return false;
}

function matchesGameQuery(game, term) {
  const rawTerm = String(term == null ? '' : term).trim();
  if (!rawTerm) return true;
  if (!game) return false;

  const name = normalizeSearchText(game.name || game.title || '');
  const id = String(game.id || game.appId || '').trim().toLowerCase();
  const exes = [];
  if (game.exe) exes.push(String(game.exe));
  if (Array.isArray(game.exes)) {
    for (const e of game.exes) {
      if (typeof e === 'string') exes.push(e);
      else if (e && typeof e.name === 'string') exes.push(e.name);
    }
  }

  const exeHay = [];
  for (const exe of exes) {
    for (const part of exeParts(exe)) exeHay.push(normalizeSearchText(part));
  }

  const hayTokens = (name + ' ' + exeHay.join(' ') + ' ' + id).trim();
  const hayCompact = compactSearchText(hayTokens);

  const termNorm = normalizeSearchText(rawTerm);
  const termCompact = compactSearchText(rawTerm);

  if (termNorm && hayTokens.includes(termNorm)) return true;
  if (termCompact && hayCompact.includes(termCompact)) return true;
  if (id && id.includes(rawTerm.toLowerCase())) return true;

  const tokens = termNorm.split(' ').filter(Boolean);
  if (tokens.length > 0) {
    const allInHay = tokens.every(tok => hayTokens.includes(tok) || hayCompact.includes(tok));
    if (allInHay) return true;
  }

  if (termCompact.length >= 2) {
    for (const acronym of buildAcronyms(name)) {
      if (acronym === termCompact || acronym.includes(termCompact)) return true;
    }
  }

  const nameWords = name.split(' ').filter(Boolean);
  if (tokens.length > 0 && tokens.every(tok => tokenMatchesFuzzy(tok, nameWords))) return true;

  return false;
}

const api = { normalizeSearchText, compactSearchText, matchesGameQuery, gameSearchKey };

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.DiscordSearch = api;

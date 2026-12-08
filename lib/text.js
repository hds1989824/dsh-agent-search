/**
 * Text helpers: normalization, character-n-gram generation, snippet extraction
 * and file-path discovery. Shared by the readers and the index.
 */

/** Lowercase and collapse whitespace; keeps CJK and Latin mixed text intact. */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build the searchable gram set for a piece of text.
 *
 * - Latin / digit runs: the whole token plus its character bigrams, so both
 *   exact words and partially mistyped words match.
 * - CJK runs: character bigrams and trigrams, which need no word segmentation
 *   and tolerate a wrong character inside a phrase.
 */
export function gramsOf(text) {
  const s = normalize(text);
  const grams = new Set();
  for (const m of s.matchAll(/[a-z0-9_./@\\-]{1,}/g)) {
    const token = m[0];
    // Whole token, plus a punctuation-stripped variant so `a-b` and `a_b`
    // collide. Short tokens also contribute bigrams for typo tolerance; long
    // ones do not, because 2-character Latin grams match almost everything.
    grams.add(token);
    const compact = token.replace(/[^a-z0-9]/g, '');
    if (compact && compact !== token) grams.add(compact);
    if (token.length <= 6) {
      for (let i = 0; i + 2 <= token.length; i++) grams.add(token.slice(i, i + 2));
    }
  }
  for (const m of s.matchAll(/[㐀-䶿一-鿿]+/g)) {
    const run = m[0];
    for (let i = 0; i + 2 <= run.length; i++) grams.add(run.slice(i, i + 2));
    for (let i = 0; i + 3 <= run.length; i++) grams.add(run.slice(i, i + 3));
  }
  return grams;
}

/** Pull the values of path-like keys out of a tool-call argument object. */
export function pathsOf(value, out = []) {
  if (value === null || value === undefined) return out;
  if (typeof value === 'string') {
    if (looksLikePath(value)) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) pathsOf(item, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (/path|file|notebook|dir|folder|uri|url/i.test(key)) pathsOf(item, out);
      else if (key === 'command' && typeof item === 'string') out.push(...pathsFromCommand(item));
    }
  }
  return out;
}

export function looksLikePath(s) {
  if (typeof s !== 'string') return false;
  const v = s.trim();
  if (v.length < 3 || v.length > 400) return false;
  if (/^https?:/i.test(v)) return false;
  if (/[{}\"'`]/.test(v)) return false;
  return /^(?:[a-z]:[\\/]|\.{0,2}[\\/]|\/|[~])/i.test(v) || /[\\/]/.test(v) && /[.\w]/.test(v);
}

/** Best-effort path extraction from a shell command string. */
export function pathsFromCommand(cmd) {
  const out = [];
  const re = /(?:"([^"]+)"|'([^']+)'|(\S*[\\/]\S*))/g;
  for (const m of cmd.matchAll(re)) {
    const v = m[1] || m[2] || m[3];
    if (v && looksLikePath(v)) out.push(v);
  }
  return out;
}

/** Every path-looking token in free text (used as a fallback). */
export function pathsFromText(text) {
  const out = [];
  const re = /[A-Za-z]:[\\/][^\s"'`]+|(?:^|[\s"'`(])(\.{0,2}[\\/][^\s"'`]+|\/(?:[\w.@+-]+\/)+[\w.@+-]+)/gm;
  for (const m of text.matchAll(re)) {
    const v = (m[1] || m[0]).trim();
    if (looksLikePath(v)) out.push(v);
  }
  return out;
}

/** A short snippet of `text` centred on the first query gram hit, or null. */
export function snippet(text, query, radius = 70) {
  const src = String(text ?? '');
  const q = normalize(query);
  const lower = src.toLowerCase();
  let at = -1;
  let matched = q;
  if (q && lower.includes(q)) {
    at = lower.indexOf(q);
  } else {
    const grams = [...gramsOf(query)].sort((a, b) => b.length - a.length);
    for (const g of grams) {
      const i = lower.indexOf(g);
      if (i >= 0) { at = i; matched = g; break; }
    }
  }
  if (at < 0) return null;
  const start = Math.max(0, at - radius);
  const end = Math.min(src.length, at + matched.length + radius);
  return `${start > 0 ? '…' : ''}${src.slice(start, end).replace(/\s+/g, ' ')}${end < src.length ? '…' : ''}`;
}

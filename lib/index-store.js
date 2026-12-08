/**
 * Persistent bigram index over local agent sessions.
 *
 * The index stores session metadata, a truncated text blob (for snippets) and a
 * gram -> session postings map. Per-session gram sets are rebuilt on load from
 * the postings, which keeps the file compact.
 */

import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { gramsOf, normalize, snippet } from './text.js';

const INDEX_VERSION = 1;
const MAX_BLOB_CHARS = 32_000;

export function defaultIndexPath() {
  return join(homedir(), '.dsh', 'agent-usage-search', 'index.json');
}

function sessionText(session) {
  return [
    session.title || '',
    ...session.docs.map((d) => d.text),
    ...session.files,
  ].join('\n');
}

/** Build and persist the index. Returns statistics about what was written. */
export async function buildIndex(sessions, indexPath = defaultIndexPath(), range = {}) {
  const postings = new Map();
  const stored = [];
  for (const session of sessions) {
    const index = stored.length;
    const text = sessionText(session);
    const blob = text.length > MAX_BLOB_CHARS ? `${text.slice(0, MAX_BLOB_CHARS)}…` : text;
    for (const gram of gramsOf(text)) {
      let list = postings.get(gram);
      if (!list) postings.set(gram, list = []);
      list.push(index);
    }
    stored.push({
      platform: session.platform,
      id: session.id,
      title: session.title || '',
      file: session.file,
      first: session.first,
      last: session.last,
      files: session.files,
      blob,
    });
  }
  const index = {
    version: INDEX_VERSION,
    builtAt: Math.floor(Date.now() / 1000),
    range: { since: range.since ?? null, until: range.until ?? null },
    sessions: stored,
    postings: Object.fromEntries(postings),
  };
  await mkdir(dirname(indexPath), { recursive: true });
  const tmp = `${indexPath}.tmp`;
  await writeFile(tmp, JSON.stringify(index));
  await rename(tmp, indexPath);
  return { sessions: stored.length, grams: postings.size, indexPath };
}

export async function loadIndex(indexPath = defaultIndexPath()) {
  let raw;
  try {
    raw = await readFile(indexPath, 'utf8');
  } catch {
    return null;
  }
  const index = JSON.parse(raw);
  if (index.version !== INDEX_VERSION) return null;
  // rebuild per-session gram sets from the postings
  const sets = index.sessions.map(() => new Set());
  for (const [gram, list] of Object.entries(index.postings)) {
    for (const idx of list) sets[idx].add(gram);
  }
  index.sessionGrams = sets;
  return index;
}

export async function indexFreshness(indexPath = defaultIndexPath()) {
  try {
    return (await stat(indexPath)).mtimeMs / 1000;
  } catch {
    return null;
  }
}

/** Rank sessions by bigram overlap with the query. */
export function searchSessions(index, query, { limit = 20, platform } = {}) {
  const queryGrams = new Set(gramsOf(query));
  if (queryGrams.size === 0) return [];
  const hits = new Map();
  for (const gram of queryGrams) {
    const list = index.postings[gram];
    if (!list) continue;
    for (const idx of list) hits.set(idx, (hits.get(idx) || 0) + 1);
  }
  let results = [];
  for (const [idx, hit] of hits) {
    const session = index.sessions[idx];
    if (!session) continue;
    const overlap = hit / queryGrams.size;
    const exact = session.blob.toLowerCase().includes(normalize(query));
    results.push({ session, score: overlap + (exact ? 0.5 : 0), hits: hit, exact });
  }
  // Filter by platform before truncating, so a platform never loses its own
  // matches to a global top-N cut.
  if (platform) results = results.filter((r) => r.session.platform === platform);
  results.sort((a, b) => b.score - a.score || (b.session.last ?? 0) - (a.session.last ?? 0));
  return results.slice(0, limit).map((r) => ({
    platform: r.session.platform,
    id: r.session.id,
    title: r.session.title,
    file: r.session.file,
    last: r.session.last,
    score: r.score,
    exactHit: r.exact,
    snippet: snippet(r.session.blob, query),
  }));
}

/** Find sessions that touched a path (exact, then basename, then substring). */
export function searchFiles(index, query, { limit = 30, platform } = {}) {
  const q = normalize(query);
  if (!q) return [];
  const results = [];
  for (const session of index.sessions) {
    if (platform && session.platform !== platform) continue;
    if (!session.files.length) continue;
    const exact = [];
    const partial = [];
    for (const file of session.files) {
      const f = normalize(file);
      if (f === q || f.endsWith(`/${q}`) || f.endsWith(`\\${q}`)) exact.push(file);
      else if (f.includes(q) || normalize(basenameOf(file)).includes(q)) partial.push(file);
    }
    if (exact.length || partial.length) {
      results.push({ session, exact, partial, count: exact.length + partial.length });
    }
  }
  results.sort((a, b) => b.count - a.count || (b.session.last ?? 0) - (a.session.last ?? 0));
  return results.slice(0, limit);
}

function basenameOf(path) {
  return String(path).split(/[\\/]/).pop() || path;
}

/**
 * Host half of the Agent search bundle.
 *
 * Builds and keeps a persistent bigram index over the local agent-client
 * session logs, and exposes authenticated JSON routes for the sidebar panel:
 *
 *   GET /plugins/agent-search/query?q=<kw>&mode=message|file&platform=<id>&limit=<n>
 *   GET /plugins/agent-search/stats
 *   GET /plugins/agent-search/reindex?start=YYYY-MM-DD&end=YYYY-MM-DD
 *
 * The index is refreshed in the background when it is missing or older than a
 * day, so a search normally answers from memory.
 */

import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { collectSessions } from './lib/readers.js';
import {
  buildIndex,
  loadIndex,
  searchSessions,
  searchFiles,
  indexFreshness,
} from './lib/index-store.js';
import { gramsOf } from './lib/text.js';
import { decompressZstdFrames } from './lib/zstd.js';

const INDEX_PATH = join(homedir(), '.dsh', 'agent-search', 'index.json');
const DEFAULT_DAYS = 30;
const STALE_SECONDS = 24 * 3600;

let index = null;
let building = null;

/** Parse YYYY-MM-DD into a local epoch; the end of the day when `endOfDay`. */
function dayToEpoch(value, endOfDay) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;
  return Math.floor(date.getTime() / 1000) + (endOfDay ? 86399 : 0);
}

function defaultRange() {
  const now = Math.floor(Date.now() / 1000);
  return { since: now - DEFAULT_DAYS * 86400, until: now };
}

async function rebuild(range) {
  if (building) return building;
  const bounds = range && (range.since || range.until) ? range : defaultRange();
  building = (async () => {
    const started = Date.now();
    const sessions = await collectSessions({ since: bounds.since ?? null, until: bounds.until ?? null });
    const stats = await buildIndex(sessions, INDEX_PATH, bounds);
    index = await loadIndex(INDEX_PATH);
    return {
      sessions: stats.sessions,
      grams: stats.grams,
      indexPath: stats.indexPath,
      tookMs: Date.now() - started,
      builtAt: index ? index.builtAt : null,
      range: index ? index.range : bounds,
    };
  })();
  try {
    return await building;
  } finally {
    building = null;
  }
}

async function ensureIndex() {
  if (index) return index;
  const loaded = await loadIndex(INDEX_PATH);
  if (loaded) {
    index = loaded;
    return index;
  }
  await rebuild();
  return index;
}

async function rawTextOf(platform, file) {
  if (!file || /\.db$/i.test(file)) return null;
  try {
    if (platform === 'dsh') {
      return (await decompressZstdFrames(await readFile(file))).toString('utf8');
    }
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Snippet from the indexed blob, or from the raw log when the hit is deeper. */
async function snippetFor(session, query, fallback) {
  if (fallback) return fallback;
  const raw = await rawTextOf(session.platform, session.file);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const grams = [...gramsOf(query)].sort((a, b) => b.length - a.length);
  for (const gram of grams) {
    const at = lower.indexOf(gram);
    if (at < 0) continue;
    const start = Math.max(0, at - 80);
    const end = Math.min(raw.length, at + gram.length + 80);
    return `${start > 0 ? '…' : ''}${raw.slice(start, end).replace(/\s+/g, ' ')}${end < raw.length ? '…' : ''}`;
  }
  return null;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

export function apply(ctx) {
  let registered = false;

  const registerRoutes = () => {
    if (registered) return;
    const webServer = ctx.get('webServer') ?? ctx.get('httpServer');
    const connection = ctx.get('connection');
    if (!webServer) return;
    registered = true;

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/plugins/agent-search/stats',
      auth: 'required',
      handler: async (req, res) => {
        if (connection && typeof connection.requestRejection === 'function') {
          const rejection = connection.requestRejection(req);
          if (rejection !== undefined) {
            sendJson(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' });
            return;
          }
        }
        try {
          await ensureIndex();
          const freshness = await indexFreshness(INDEX_PATH);
          sendJson(res, 200, {
            sessions: index ? index.sessions.length : 0,
            grams: index ? Object.keys(index.postings).length : 0,
            builtAt: index ? index.builtAt : null,
            updatedAt: freshness,
            platforms: index ? [...new Set(index.sessions.map((s) => s.platform))] : [],
            range: index ? index.range : null,
            days: DEFAULT_DAYS,
          });
        } catch (error) {
          ctx.logger.warn(`agent-search: stats failed: ${String(error)}`);
          sendJson(res, 500, { error: 'index unavailable' });
        }
      },
    }), 'agent-search: stats route');

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/plugins/agent-search/reindex',
      auth: 'required',
      handler: async (req, res) => {
        if (connection && typeof connection.requestRejection === 'function') {
          const rejection = connection.requestRejection(req);
          if (rejection !== undefined) {
            sendJson(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' });
            return;
          }
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const start = dayToEpoch(url.searchParams.get('start'), false);
        const end = dayToEpoch(url.searchParams.get('end'), true);
        try {
          const stats = await rebuild({ since: start, until: end });
          sendJson(res, 200, { ok: true, ...stats });
        } catch (error) {
          ctx.logger.warn(`agent-search: reindex failed: ${String(error)}`);
          sendJson(res, 500, { error: 'reindex failed' });
        }
      },
    }), 'agent-search: reindex route');

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/plugins/agent-search/query',
      auth: 'required',
      handler: async (req, res) => {
        if (connection && typeof connection.requestRejection === 'function') {
          const rejection = connection.requestRejection(req);
          if (rejection !== undefined) {
            sendJson(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' });
            return;
          }
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const q = (url.searchParams.get('q') ?? '').trim();
        const mode = url.searchParams.get('mode') === 'file' ? 'file' : 'message';
        const platform = url.searchParams.get('platform') || undefined;
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        if (!q) {
          sendJson(res, 400, { error: 'missing query parameter q' });
          return;
        }
        const started = Date.now();
        try {
          await ensureIndex();
          if (mode === 'file') {
            const rows = searchFiles(index, q, { limit, platform })
              .map((r) => ({
                platform: r.session.platform,
                id: r.session.id,
                title: r.session.title,
                file: r.session.file,
                last: r.session.last,
                exact: r.exact,
                partial: r.partial,
              }));
            sendJson(res, 200, { query: q, mode, tookMs: Date.now() - started, results: rows });
            return;
          }
          const rows = await Promise.all(searchSessions(index, q, { limit, platform }).map(async (r) => ({
            ...r,
            snippet: await snippetFor(r, q, r.snippet),
          })));
          sendJson(res, 200, { query: q, mode, tookMs: Date.now() - started, results: rows });
        } catch (error) {
          ctx.logger.warn(`agent-search: query failed: ${String(error)}`);
          sendJson(res, 500, { error: 'search failed' });
        }
      },
    }), 'agent-search: query route');
  };

  registerRoutes();
  ctx.on('internal/service', (name) => {
    if (name === 'webServer' || name === 'httpServer' || name === 'connection') registerRoutes();
  });

  // Refresh the index in the background once the host is up; never block boot.
  void (async () => {
    try {
      const freshness = await indexFreshness(INDEX_PATH);
      if (!freshness || Date.now() / 1000 - freshness > STALE_SECONDS) {
        await rebuild();
      } else {
        await ensureIndex();
      }
    } catch (error) {
      ctx.logger.warn(`agent-search: initial index failed: ${String(error)}`);
    }
  })();
}

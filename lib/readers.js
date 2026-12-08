/**
 * Read one searchable session record per agent-client session:
 *   { platform, id, title, file, first, last, docs: [{kind,time,text}], files: [] }
 *
 * The readers are intentionally independent from the published plugin so the
 * prototype can move fast; they will be unified later.
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { join, basename, dirname, extname } from 'node:path';
import { homedir } from 'node:os';
import { decompressZstdFrames } from './zstd.js';
import { pathsOf, pathsFromText, normalize } from './text.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'Cache', 'GPUCache', 'Code Cache']);
const MAX_DOC_CHARS = 4000;
const MAX_DOCS_PER_SESSION = 400;

function toEpoch(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return value > 1e11 ? value / 1000 : value;
  const s = String(value).trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms / 1000;
}

function pushDoc(session, kind, time, text) {
  if (!text) return;
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (!t) return;
  if (session.docs.length >= MAX_DOCS_PER_SESSION) return;
  session.docs.push({ kind, time: time ?? null, text: t.length > MAX_DOC_CHARS ? `${t.slice(0, MAX_DOC_CHARS)}…` : t });
}

function addFiles(session, paths) {
  for (const p of paths) {
    const v = normalize(p);
    if (v && !session.files.includes(v)) session.files.push(v);
  }
}

function newSession(platform, id, file) {
  return { platform, id, title: '', file, first: null, last: null, docs: [], files: [] };
}

function touch(session, ts) {
  if (ts === null || ts === undefined) return;
  if (session.first === null || ts < session.first) session.first = ts;
  if (session.last === null || ts > session.last) session.last = ts;
}

/* ------------------------------------------------------------------ walking */

async function walkFiles(dir, suffix, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walkFiles(p, suffix, out);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      out.push(p);
    }
  }
  return out;
}

async function claudeProjectDirs(root) {
  const out = [];
  if (!root) return out;
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    if (depth > 8) continue;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const p = join(dir, entry.name);
      if (entry.name === 'projects') out.push(...await walkFiles(p, '.jsonl'));
      else stack.push([p, depth + 1]);
    }
  }
  return out;
}

/** Pull readable text and tool calls out of a Claude-style message object. */
function claudeMessageParts(message) {
  const texts = [];
  const toolCalls = [];
  const content = message?.content;
  if (typeof content === 'string') texts.push(content);
  else if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (typeof block.text === 'string') texts.push(block.text);
      else if (typeof block.thinking === 'string') texts.push(block.thinking);
      else if (block.type === 'tool_use') {
        toolCalls.push({ name: block.name, input: block.input });
      }
    }
  }
  return { texts, toolCalls };
}

/* ------------------------------------------------------------------ claude */

async function readClaudeJsonl(fp, platform) {
  let text;
  try {
    text = await readFile(fp, 'utf8');
  } catch {
    return null;
  }
  const session = newSession(platform, basename(fp, '.jsonl'), fp);
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = toEpoch(o.timestamp);
    touch(session, ts);
    if (o.type === 'user') {
      const { texts, toolCalls } = claudeMessageParts(o.message);
      if (texts.length) pushDoc(session, 'user', ts, texts.join('\n'));
      for (const call of toolCalls) addFiles(session, pathsOf(call.input));
    } else if (o.type === 'assistant') {
      const { texts, toolCalls } = claudeMessageParts(o.message);
      if (texts.length) pushDoc(session, 'assistant', ts, texts.join('\n'));
      for (const call of toolCalls) {
        addFiles(session, pathsOf(call.input));
        pushDoc(session, 'tool', ts, `${call.name} ${JSON.stringify(call.input ?? {}).slice(0, 500)}`);
      }
    }
  }
  return session;
}

/* ------------------------------------------------------------------ qwen */

async function readQwenDb(dbPath) {
  let sqlite;
  try {
    sqlite = (await import('node:sqlite')).DatabaseSync;
  } catch {
    return [];
  }
  let db;
  try {
    db = new sqlite(dbPath, { readOnly: true });
  } catch {
    return [];
  }
  try {
    const sessions = new Map();
    for (const row of db.prepare('select id, title, time_created, time_updated from session').all()) {
      sessions.set(row.id, {
        platform: 'qwenwork',
        id: row.id,
        title: row.title || '',
        file: dbPath,
        first: row.time_created / 1000,
        last: row.time_updated / 1000,
        docs: [],
        files: [],
      });
    }
    const rows = db.prepare(`
      select session_id, time_created, data from message
      order by time_created asc
    `).all();
    for (const row of rows) {
      const session = sessions.get(row.session_id);
      if (!session) continue;
      let o;
      try {
        o = JSON.parse(row.data);
      } catch {
        continue;
      }
      const ts = (row.time_created ?? o?.time?.created) / 1000;
      touch(session, ts);
      const content = o?.content;
      if (typeof content === 'string') pushDoc(session, o.role, ts, content);
      else if (Array.isArray(content)) {
        for (const block of content) {
          if (block && typeof block.text === 'string') pushDoc(session, o.role, ts, block.text);
        }
      }
      if (Array.isArray(o?.toolCalls)) {
        for (const call of o.toolCalls) {
          addFiles(session, pathsOf(call?.arguments ?? call?.input));
          pushDoc(session, 'tool', ts, `${call?.name ?? ''} ${JSON.stringify(call?.arguments ?? call?.input ?? {}).slice(0, 400)}`);
        }
      }
    }
    return [...sessions.values()];
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/* --------------------------------------------------------------- workbuddy */

async function readWorkBuddyJsonl(fp) {
  let text;
  try {
    text = await readFile(fp, 'utf8');
  } catch {
    return null;
  }
  const session = newSession('workbuddy', basename(fp, '.jsonl'), fp);
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = toEpoch(o.timestamp);
    touch(session, ts);
    if (o.type === 'message') {
      const role = o.role || o.message?.role;
      const content = o.content ?? o.message?.content;
      if (typeof content === 'string') pushDoc(session, role, ts, content);
      else if (Array.isArray(content)) {
        for (const block of content) if (block && typeof block.text === 'string') pushDoc(session, role, ts, block.text);
      }
      if (o.message && typeof o.message === 'object') {
        const c = o.message.content;
        if (typeof c === 'string') pushDoc(session, role, ts, c);
      }
    } else if (o.type === 'function_call') {
      addFiles(session, pathsOf(o.arguments));
      pushDoc(session, 'tool', ts, `${o.name} ${JSON.stringify(o.arguments ?? {}).slice(0, 500)}`);
    }
  }
  return session;
}

/* ---------------------------------------------------------------- minimax */

async function readMiniMaxJsonl(fp) {
  let text;
  try {
    text = await readFile(fp, 'utf8');
  } catch {
    return null;
  }
  const dir = dirname(fp);
  const session = newSession('minimax-code', basename(dir), fp);
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const m = o?.message;
    if (!m) continue;
    const ts = toEpoch(m.timestamp ?? o.timestamp);
    touch(session, ts);
    const content = m.content;
    if (typeof content === 'string') pushDoc(session, m.role, ts, content);
    else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (typeof block.text === 'string') pushDoc(session, m.role, ts, block.text);
        else if (typeof block.thinking === 'string') pushDoc(session, 'assistant', ts, block.thinking);
      }
    }
    if (Array.isArray(m.toolCalls)) {
      for (const call of m.toolCalls) {
        addFiles(session, pathsOf(call?.arguments ?? call?.input));
        pushDoc(session, 'tool', ts, `${call?.name ?? ''} ${JSON.stringify(call?.arguments ?? call?.input ?? {}).slice(0, 400)}`);
      }
    }
  }
  return session;
}

/* -------------------------------------------------------------------- dsh */

async function readDshFile(fp) {
  let buf;
  try {
    buf = await readFile(fp);
  } catch {
    return null;
  }
  let text;
  try {
    text = (await decompressZstdFrames(buf)).toString('utf8');
  } catch {
    return null;
  }
  const session = newSession('dsh', basename(dirname(fp)), fp);
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = o.time ? o.time / 1000 : null;
    touch(session, ts);
    if (o.type === 'session' && o.id) session.id = o.id;
    if (o.type === 'session/title' && o.data?.title) session.title = o.data.title;
    if (o.type === 'user/message' || o.type === 'developer/message') {
      const c = o.data?.content;
      if (typeof c === 'string') pushDoc(session, 'user', ts, c);
      else if (Array.isArray(c)) for (const b of c) if (b && typeof b.text === 'string') pushDoc(session, 'user', ts, b.text);
    } else if (o.type === 'assistant/message') {
      const c = o.data?.message?.content;
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b && typeof b.text === 'string') pushDoc(session, 'assistant', ts, b.text);
          else if (b && typeof b.thinking === 'string') pushDoc(session, 'assistant', ts, b.thinking);
        }
      } else if (typeof c === 'string') pushDoc(session, 'assistant', ts, c);
    } else if (o.type === 'tool/call') {
      addFiles(session, pathsOf(o.data?.arguments));
      pushDoc(session, 'tool', ts, `${o.data?.name ?? ''} ${JSON.stringify(o.data?.arguments ?? {}).slice(0, 500)}`);
    }
  }
  return session;
}

/* ------------------------------------------------------------------- codex */

async function readCodexJsonl(fp) {
  let text;
  try {
    text = await readFile(fp, 'utf8');
  } catch {
    return null;
  }
  const session = newSession('codex', basename(fp, '.jsonl'), fp);
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = toEpoch(o.timestamp);
    touch(session, ts);
    const payload = o.payload;
    if (!payload || typeof payload !== 'object') continue;
    if (typeof payload.message === 'string') pushDoc(session, payload.role ?? 'assistant', ts, payload.message);
    if (Array.isArray(payload.content)) {
      for (const b of payload.content) if (b && typeof b.text === 'string') pushDoc(session, payload.role ?? 'assistant', ts, b.text);
    }
    if (payload.type === 'function_call') {
      addFiles(session, pathsOf(payload.arguments));
      pushDoc(session, 'tool', ts, `${payload.name ?? ''} ${String(payload.arguments ?? '').slice(0, 400)}`);
    }
  }
  return session;
}

/* ------------------------------------------------------------------ driver */

async function platformSessions(platform) {
  const home = homedir();
  const local = process.env.LOCALAPPDATA || '';
  const roaming = process.env.APPDATA || '';
  const out = [];

  if (platform === 'claude') {
    const files = [
      ...await claudeProjectDirs(join(home, '.claude')),
      ...await claudeProjectDirs(join(local, 'Claude-3p')),
      ...await claudeProjectDirs(join(roaming, 'Claude-3p')),
      ...await claudeProjectDirs(join(local, 'Claude')),
      ...await claudeProjectDirs(join(roaming, 'Claude')),
    ];
    const seen = new Set();
    for (const fp of files) {
      if (seen.has(fp)) continue;
      seen.add(fp);
      const label = /Claude-3p|[\\/]Claude[\\/]/i.test(fp) && !fp.startsWith(join(home, '.claude'))
        ? 'claude-desktop' : (fp.startsWith(join(home, '.claude')) ? 'claude-code' : 'claude-desktop');
      const s = await readClaudeJsonl(fp, label);
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  if (platform === 'qwenwork') {
    const dbPath = join(home, '.qwenworkcn', '.harness', 'flash-cli', 'qwenwork', 'qwenwork.db');
    let sessions = [];
    try {
      if ((await stat(dbPath)).isFile()) sessions = await readQwenDb(dbPath);
    } catch { /* fall through to the JSONL layout */ }
    if (sessions.length) return sessions;
    for (const fp of await walkFiles(join(home, '.qwenworkcn', 'projects'), '.jsonl')) {
      const s = await readClaudeJsonl(fp, 'qwenwork');
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  if (platform === 'workbuddy') {
    for (const fp of await walkFiles(join(home, '.workbuddy', 'projects'), '.jsonl')) {
      const s = await readWorkBuddyJsonl(fp);
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  if (platform === 'minimax-code') {
    for (const fp of await walkFiles(join(home, '.minimax', 'v2', 'sessions'), 'messages.jsonl')) {
      const s = await readMiniMaxJsonl(fp);
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  if (platform === 'dsh') {
    for (const fp of await walkFiles(join(home, '.dsh', 'sessions'), '.jsonl.zstd')) {
      const s = await readDshFile(fp);
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  if (platform === 'codex') {
    for (const fp of await walkFiles(join(home, '.codex', 'sessions'), '.jsonl')) {
      const s = await readCodexJsonl(fp);
      if (s && s.docs.length) out.push(s);
    }
    return out;
  }

  return out;
}

export const PLATFORMS = ['claude', 'qwenwork', 'workbuddy', 'minimax-code', 'dsh', 'codex'];

const SYSTEM_PREFIX = /<(system-reminder|user_info|identity_context|agent-context|memory-v2-summary|expert_selection)\b/i;

function cleanTitleText(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickTitle(session) {
  for (const doc of session.docs) {
    if (doc.kind === 'tool') continue;
    if (SYSTEM_PREFIX.test(String(doc.text).slice(0, 300))) continue;
    const t = cleanTitleText(doc.text);
    if (t.length >= 4) return t.slice(0, 60);
  }
  for (const doc of session.docs) {
    const t = cleanTitleText(doc.text);
    if (t.length >= 4) return t.slice(0, 60);
  }
  return session.id;
}

export async function collectSessions({ platforms = PLATFORMS, sinceDays = null, since = null, until = null } = {}) {
  let start = since;
  if (start === null && sinceDays && sinceDays > 0) {
    start = Math.floor(Date.now() / 1000) - sinceDays * 86400;
  }
  const all = [];
  for (const platform of platforms) {
    let sessions = [];
    try {
      sessions = await platformSessions(platform);
    } catch {
      sessions = [];
    }
    for (const s of sessions) {
      if (start !== null || until !== null) {
        const last = s.last ?? s.first;
        const first = s.first ?? s.last;
        if (last !== null && start !== null && last < start) continue;
        if (first !== null && until !== null && first > until) continue;
      }
      // file paths mentioned in prose are as useful as those in tool arguments
      for (const doc of s.docs) addFiles(s, pathsFromText(doc.text));
      s.title = pickTitle(s);
      all.push(s);
    }
  }
  return all;
}

/** Re-read one session file so the CLI can show a snippet from deep inside it. */
export async function readSessionFile(platform, file) {
  if (!file) return null;
  try {
    if (platform === 'claude-code' || platform === 'claude-desktop' || platform === 'qwenwork') {
      return /\.db$/i.test(file) ? null : await readClaudeJsonl(file, platform);
    }
    if (platform === 'workbuddy') return await readWorkBuddyJsonl(file);
    if (platform === 'minimax-code') return await readMiniMaxJsonl(file);
    if (platform === 'dsh') return await readDshFile(file);
    if (platform === 'codex') return await readCodexJsonl(file);
  } catch {
    return null;
  }
  return null;
}

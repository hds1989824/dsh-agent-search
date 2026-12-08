/**
 * Client half of the Agent search bundle.
 *
 * Registers a left-sidebar entry (sidebar.panellist) whose id addresses a main
 * panel (main) with a search box: fuzzy message search and file reverse lookup
 * across the local agent clients, backed by the Host index.
 */

window.__ModuleLoader__.load({
  id: 'dsh-agent-search',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'agentSearch';
    const STATS_ROUTE = '/plugins/agent-search/stats';
    const QUERY_ROUTE = '/plugins/agent-search/query';
    const REINDEX_ROUTE = '/plugins/agent-search/reindex';

    const en = {
      'panel.title': 'Local agent task & file search',
      'panel.subtitle': 'Search session content, or reverse-lookup a file, across your local agent clients.',
      'panel.placeholder': 'Search session content or file paths…',
      'panel.range': 'Index range',
      'panel.rangeStart': 'Start',
      'panel.rangeEnd': 'End',
      'panel.buildIndex': 'Build index',
      'panel.mode': 'Search mode',
      'panel.modeMessage': 'Content',
      'panel.modeFile': 'File',
      'panel.allPlatforms': 'All clients',
      'panel.platform': 'Agent client',
      'panel.emptyIndex': 'The index is empty. Rebuild it.',
      'panel.noResults': 'No matching sessions.',
      'panel.loading': 'Searching…',
      'panel.buildingIndex': 'Building index…',
      'panel.error': 'Search failed.',
      'panel.errorAuth': 'Your sign-in expired. Reload the page to sign in again.',
      'panel.errorHost': 'The host search failed. Try again in a moment.',
      'panel.reindex': 'Rebuild index',
      'panel.reindexing': 'Rebuilding…',
      'panel.reindexDone': 'Index rebuilt',
      'panel.buildSuccess': 'Index rebuilt',
      'panel.buildFailed': 'Rebuild failed',
      'panel.sessionUnit': 'sessions',
      'panel.secondsUnit': 's',
      'panel.dismiss': 'Dismiss',
      'panel.indexInfo': 'Index',
      'panel.statsUnknown': 'Index status unknown',
      'panel.results': 'results',
      'panel.hint': 'Reads local session logs only; nothing leaves this machine.',
      'panel.copyPath': 'Copy log path',
      'panel.copyFile': 'Copy path',
      'panel.copied': 'Copied',
      'panel.copyFailed': 'Copy failed',
      'panel.snippetMissing': 'Match is inside the session; snippet not available.',
      'panel.exact': 'exact path',
      'panel.partial': 'partial match',
      'panel.moreFiles': 'more',
    };
    const zh = {
      'panel.title': '本机 Agent 任务 & 文件搜索',
      'panel.subtitle': '搜索会话内容，或反查文件，跨本地各 Agent 客户端。',
      'panel.placeholder': '搜索会话内容或文件路径…',
      'panel.range': '索引范围',
      'panel.rangeStart': '开始',
      'panel.rangeEnd': '结束',
      'panel.buildIndex': '创建索引',
      'panel.mode': '搜索模式',
      'panel.modeMessage': '内容',
      'panel.modeFile': '文件',
      'panel.allPlatforms': '全部客户端',
      'panel.platform': 'Agent 客户端',
      'panel.emptyIndex': '索引为空，请重建索引。',
      'panel.noResults': '没有找到匹配的会话。',
      'panel.loading': '搜索中…',
      'panel.buildingIndex': '正在构建索引…',
      'panel.error': '搜索失败。',
      'panel.errorAuth': '登录已过期，请重新加载页面并登录。',
      'panel.errorHost': '主机搜索失败，请稍后重试。',
      'panel.reindex': '重建索引',
      'panel.reindexing': '重建中…',
      'panel.reindexDone': '索引已重建',
      'panel.buildSuccess': '索引已重建',
      'panel.buildFailed': '索引重建失败',
      'panel.sessionUnit': '个会话',
      'panel.secondsUnit': '秒',
      'panel.dismiss': '关闭',
      'panel.indexInfo': '索引',
      'panel.statsUnknown': '索引状态未知',
      'panel.results': '条结果',
      'panel.hint': '仅读取本地会话日志，数据不出本机。',
      'panel.copyPath': '复制日志路径',
      'panel.copyFile': '复制路径',
      'panel.copied': '已复制',
      'panel.copyFailed': '复制失败',
      'panel.snippetMissing': '命中在会话中，暂未取到片段。',
      'panel.exact': '精确路径',
      'panel.partial': '部分匹配',
      'panel.moreFiles': '更多',
    };

    const PLATFORM_NAMES = {
      'claude-desktop': 'Claude 桌面端',
      'claude-code': 'Claude Code',
      qwenwork: '千问办公',
      workbuddy: 'WorkBuddy',
      'minimax-code': 'MiniMax Code',
      dsh: 'DeepSeek Harness',
      codex: 'Codex',
    };

    const styles = {
      wrap: {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden',
        width: '100%', maxWidth: 900, margin: '0 auto', boxSizing: 'border-box',
        color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit',
      },
      top: { flex: '0 0 auto', padding: '18px 20px 0' },
      scroll: {
        flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
        padding: '14px 20px 8px', WebkitOverflowScrolling: 'touch',
      },
      bottom: { flex: '0 0 auto', padding: '6px 20px 16px' },
      masonry: { columnCount: 2, columnGap: 12 },
      masonryItem: { breakInside: 'avoid', marginBottom: 12 },
      toast: {
        position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)',
        zIndex: 9999, display: 'flex', alignItems: 'center', gap: 10,
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10, padding: '11px 12px 11px 14px', maxWidth: '86vw',
        fontSize: 12.5, color: 'var(--dsw-alias-label-primary)',
      },
      toastOk: { borderLeft: '3px solid var(--dsw-alias-state-success-primary)' },
      toastErr: { borderLeft: '3px solid var(--dsw-alias-state-error-primary)' },
      toastText: { flex: 1, lineHeight: 1.5 },
      toastClose: {
        appearance: 'none', border: 'none', background: 'none', padding: 0,
        color: 'var(--dsw-alias-label-secondary)', fontSize: 15, cursor: 'pointer', lineHeight: 1,
      },
      hero: { paddingTop: '9vh', display: 'flex', flexDirection: 'column', gap: 16 },
      heroTitle: { margin: 0, fontSize: 27, fontWeight: 700, textAlign: 'center', letterSpacing: '-0.01em' },
      header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 14 },
      headerBlock: { marginBottom: 14 },
      title: { margin: 0, fontSize: 18, fontWeight: 650 },
      subtitle: { margin: '4px 0 0', fontSize: 12.5, color: 'var(--dsw-alias-label-secondary)' },
      searchRow: { display: 'flex', gap: 8, marginBottom: 10 },
      input: {
        flex: 1,
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 9,
        padding: '9px 12px',
        fontSize: 13.5,
      },
      searchInputHero: {
        flex: 1,
        minWidth: 0,
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 999,
        padding: '15px 24px',
        fontSize: 16.5,
      },
      select: {
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 9,
        padding: '9px 10px',
        fontSize: 12.5,
        maxWidth: 132,
      },
      modeRow: { display: 'inline-flex', gap: 4, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: 3, marginBottom: 14, background: 'var(--dsw-alias-bg-layer-1)' },
      modeButton: {
        appearance: 'none', border: 'none', background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)', borderRadius: 6, padding: '5px 14px',
        fontSize: 12.5, cursor: 'pointer',
      },
      modeButtonActive: { background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', fontWeight: 600 },
      list: { display: 'flex', flexDirection: 'column', gap: 8 },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        borderRadius: 10,
        padding: '11px 13px',
      },
      cardTop: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 },
      badge: {
        fontSize: 11.5, fontWeight: 600, color: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 999, padding: '2px 8px',
        whiteSpace: 'nowrap',
      },
      cardTitle: { fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
      cardTime: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
      snippet: { fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' },
      fileList: { marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 },
      fileRow: { display: 'flex', alignItems: 'center', gap: 8 },
      fileItem: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
      fileMore: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' },
      pathRow: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 7 },
      path: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 },
      copy: {
        appearance: 'none', border: 'none', background: 'none', padding: 0,
        color: 'var(--dsw-alias-brand-primary)', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      mark: {
        background: 'var(--dsw-alias-state-warn-tertiary)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 3, padding: '0 2px',
      },
      muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.7 },
      statusLine: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 },
      statusText: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
      errorBanner: {
        margin: '0 0 12px', padding: '8px 12px',
        border: '1px solid var(--dsw-alias-state-error-primary)', borderRadius: 8,
        color: 'var(--dsw-alias-state-error-primary)', fontSize: 12.5,
      },
      footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 16 },
      footerText: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.6 },
      linkButton: {
        appearance: 'none', border: 'none', background: 'none', padding: 0,
        color: 'var(--dsw-alias-brand-primary)', fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      rangeRow: {
        display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
        borderRadius: 10, padding: '8px 10px', marginBottom: 14,
      },
      rangeLabel: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' },
      rangeField: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' },
      dateInput: {
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 7,
        padding: '5px 7px',
        fontSize: 11.5,
        colorScheme: 'dark',
      },
      rangeButton: {
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 7,
        padding: '6px 12px',
        fontSize: 11.5,
        cursor: 'pointer',
        marginLeft: 'auto',
        whiteSpace: 'nowrap',
      },
    };

    function fmtTime(epoch) {
      if (!epoch) return '—';
      const d = new Date(epoch * 1000);
      const pad = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function dayOf(epoch) {
      if (!epoch) return '';
      const d = new Date(epoch * 1000);
      const pad = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    function dayOffset(days) {
      const d = new Date();
      d.setDate(d.getDate() + days);
      const pad = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    function describeError(e, t) {
      const msg = String(e && e.message ? e.message : e);
      if (msg.includes('401')) return t('panel.errorAuth');
      if (msg.includes('500')) return t('panel.errorHost');
      return `${t('panel.error')} ${msg}`;
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(ta);
          return ok;
        } catch {
          return false;
        }
      }
    }

    function CopyButton({ text, label, t }) {
      const [state, setState] = useState('idle');
      const onClick = async () => {
        const ok = await copyText(text);
        setState(ok ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 1500);
      };
      return h('button', { type: 'button', style: styles.copy, 'aria-label': label, onClick },
        state === 'ok' ? t('panel.copied') : state === 'fail' ? t('panel.copyFailed') : label);
    }

    function Highlight({ text, query }) {
      const src = String(text ?? '');
      if (!src) return null;
      const q = query.trim().toLowerCase();
      if (!q) return h('span', null, src);
      const lower = src.toLowerCase();
      const parts = [];
      let i = 0;
      let hit = 0;
      for (;;) {
        const at = lower.indexOf(q, i);
        if (at < 0) { parts.push(h('span', { key: `t${i}` }, src.slice(i))); break; }
        if (at > i) parts.push(h('span', { key: `t${i}` }, src.slice(i, at)));
        parts.push(h('mark', { key: `m${hit++}`, style: styles.mark }, src.slice(at, at + q.length)));
        i = at + q.length;
      }
      return h('span', null, parts);
    }

    function ResultCard({ row, query, t }) {
      // File mode carries arrays; message mode carries a boolean `exactHit`.
      const isFile = Array.isArray(row.exact) || Array.isArray(row.partial);
      const exact = Array.isArray(row.exact) ? row.exact : [];
      const partial = Array.isArray(row.partial) ? row.partial : [];
      const shown = partial.slice(0, 6);
      return h('div', { style: styles.card },
        h('div', { style: styles.cardTop },
          h('span', { style: styles.badge }, PLATFORM_NAMES[row.platform] || row.platform),
          h('span', { style: styles.cardTitle, title: row.title }, row.title || row.id),
          h('span', { style: styles.cardTime }, fmtTime(row.last))),
        !isFile && row.snippet
          ? h('div', { style: styles.snippet }, h(Highlight, { text: row.snippet, query }))
          : null,
        !isFile && !row.snippet
          ? h('div', { style: styles.snippet }, t('panel.snippetMissing'))
          : null,
        isFile
          ? h('div', { style: styles.fileList },
              exact.map((f, i) => h('div', { key: `e${i}`, style: styles.fileRow },
                h('span', { style: styles.fileItem, title: f }, `${t('panel.exact')}  ${f}`),
                h(CopyButton, { text: f, label: t('panel.copyFile'), t }))),
              shown.map((f, i) => h('div', { key: `p${i}`, style: styles.fileRow },
                h('span', { style: styles.fileItem, title: f }, f),
                h(CopyButton, { text: f, label: t('panel.copyFile'), t }))),
              partial.length > shown.length
                ? h('div', { style: styles.fileMore }, `+${partial.length - shown.length} ${t('panel.moreFiles')}`)
                : null)
          : null,
        h('div', { style: styles.pathRow },
          h('span', { style: styles.path, title: row.file }, row.file),
          h(CopyButton, { text: row.file, label: t('panel.copyPath'), t })));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'agent-search: dictionaries');

        function PanelIcon({ size, active }) {
          return h('svg', {
            width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
            style: { display: 'block', opacity: active ? 1 : 0.72 },
          },
          h('circle', { cx: 10.5, cy: 10.5, r: 6.5, stroke: 'currentColor', strokeWidth: 1.8 }),
          h('line', { x1: 15.5, y1: 15.5, x2: 21, y2: 21, stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }));
        }

        function Panel() {
          const [query, setQuery] = useState('');
          const [mode, setMode] = useState('message');
          const [platform, setPlatform] = useState('');
          const [rows, setRows] = useState([]);
          const [state, setState] = useState('idle'); // idle | loading | done | error
          const [message, setMessage] = useState('');
          const [took, setTook] = useState(null);
          const [stats, setStats] = useState(null);
          const [statsError, setStatsError] = useState(false);
          const [reindexing, setReindexing] = useState(false);
          const [reindexNote, setReindexNote] = useState('');
          const [toast, setToast] = useState(null);
          const toastTimer = useRef(null);
          const [rangeStart, setRangeStart] = useState(() => dayOffset(-30));
          const [rangeEnd, setRangeEnd] = useState(() => dayOffset(0));
          const [rangeTouched, setRangeTouched] = useState(false);
          const seqRef = useRef(0);
          const tRef = useRef(t);
          const modeRef = useRef(mode);
          const platformRef = useRef(platform);
          tRef.current = t;
          modeRef.current = mode;
          platformRef.current = platform;

          const loadStats = useCallback(async () => {
            try {
              const res = await fetch(STATS_ROUTE, { headers: { accept: 'application/json' } });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              setStats(await res.json());
              setStatsError(false);
            } catch {
              setStats(null);
              setStatsError(true);
            }
          }, []);

          const runSearch = useCallback(async (kw) => {
            const seq = ++seqRef.current;
            if (!kw) { setRows([]); setTook(null); setState('idle'); return; }
            setState('loading');
            setMessage('');
            try {
              const params = new URLSearchParams({ q: kw, mode: modeRef.current, limit: '50' });
              if (platformRef.current) params.set('platform', platformRef.current);
              const res = await fetch(`${QUERY_ROUTE}?${params.toString()}`, { headers: { accept: 'application/json' } });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const json = await res.json();
              if (seq !== seqRef.current) return;
              setRows(json.results || []);
              setTook(typeof json.tookMs === 'number' ? json.tookMs : null);
              setState('done');
            } catch (e) {
              if (seq !== seqRef.current) return;
              setRows([]);
              setTook(null);
              setMessage(describeError(e, tRef.current));
              setState('error');
            }
          }, []);

          useEffect(() => { void loadStats(); }, [loadStats]);

          const rangeSince = stats && stats.range ? stats.range.since : null;
          useEffect(() => {
            if (rangeTouched || !rangeSince) return;
            setRangeStart(dayOf(rangeSince));
            setRangeEnd(dayOf(stats.range.until));
          }, [rangeSince]);

          useEffect(() => {
            const timer = setTimeout(() => void runSearch(query.trim()), 350);
            return () => clearTimeout(timer);
          }, [query, mode, platform, runSearch]);

          const showToast = (kind, text) => {
            setToast({ kind, text });
            if (toastTimer.current) clearTimeout(toastTimer.current);
            toastTimer.current = setTimeout(() => setToast(null), 5000);
          };

          useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

          const build = async () => {
            setReindexing(true);
            setReindexNote('');
            try {
              const params = new URLSearchParams({ start: rangeStart, end: rangeEnd });
              const res = await fetch(`${REINDEX_ROUTE}?${params.toString()}`, { headers: { accept: 'application/json' } });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const json = await res.json();
              setRangeTouched(false);
              const rangeText = json.range
                ? ` · ${dayOf(json.range.since)} ~ ${dayOf(json.range.until)}`
                : '';
              const took = typeof json.tookMs === 'number'
                ? ` · ${(json.tookMs / 1000).toFixed(1)}${tRef.current('panel.secondsUnit')}`
                : '';
              const summary = `${tRef.current('panel.buildSuccess')} · ${json.sessions ?? 0} ${tRef.current('panel.sessionUnit')}${rangeText}${took}`;
              setReindexNote(summary);
              showToast('ok', summary);
            } catch (e) {
              const text = `${tRef.current('panel.buildFailed')} · ${describeError(e, tRef.current)}`;
              setReindexNote(text);
              showToast('err', text);
            } finally {
              setReindexing(false);
            }
            await loadStats();
            void runSearch(query.trim());
          };

          const platforms = stats && stats.platforms ? stats.platforms : [];
          const emptyIndex = stats && stats.sessions === 0;
          const loadingLabel = stats === null && !statsError
            ? t('panel.buildingIndex')
            : t('panel.loading');
          const countLabel = state === 'done'
            ? `${rows.length} ${t('panel.results')}${took != null ? ` · ${took} ms` : ''}`
            : '';

          const hero = state === 'idle';
          const searchBox = h('div', { style: styles.searchRow },
            h('input', {
              type: 'search',
              style: hero ? styles.searchInputHero : styles.input,
              value: query,
              placeholder: t('panel.placeholder'),
              'aria-label': t('panel.title'),
              onChange: (e) => setQuery(e.target.value),
            }),
            platforms.length > 1
              ? h('select', {
                  style: styles.select,
                  value: platform,
                  'aria-label': t('panel.platform'),
                  onChange: (e) => setPlatform(e.target.value),
                },
                  h('option', { value: '' }, t('panel.allPlatforms')),
                  platforms.map((p) => h('option', { key: p, value: p }, PLATFORM_NAMES[p] || p)))
              : null);
          const modeRow = h('div', { style: styles.modeRow, role: 'group', 'aria-label': t('panel.mode') },
            h('button', {
              type: 'button',
              'aria-pressed': mode === 'message',
              style: mode === 'message' ? { ...styles.modeButton, ...styles.modeButtonActive } : styles.modeButton,
              onClick: () => setMode('message'),
            }, t('panel.modeMessage')),
            h('button', {
              type: 'button',
              'aria-pressed': mode === 'file',
              style: mode === 'file' ? { ...styles.modeButton, ...styles.modeButtonActive } : styles.modeButton,
              onClick: () => setMode('file'),
            }, t('panel.modeFile')));

          return h('div', { style: styles.wrap },
            h('div', { style: styles.top },
              hero
                ? h('div', { style: styles.hero },
                    h('h1', { style: styles.heroTitle }, t('panel.title')),
                    searchBox,
                    modeRow)
                : h('div', { style: styles.headerBlock },
                    h('h2', { style: styles.title }, t('panel.title')),
                    searchBox,
                    modeRow),
              h('div', { style: styles.rangeRow },
                h('span', { style: styles.rangeLabel }, t('panel.range')),
                h('label', { style: styles.rangeField },
                  t('panel.rangeStart'),
                  h('input', {
                    type: 'date',
                    style: styles.dateInput,
                    value: rangeStart,
                    max: rangeEnd,
                    onChange: (e) => { setRangeTouched(true); setRangeStart(e.target.value); },
                  })),
                h('label', { style: styles.rangeField },
                  t('panel.rangeEnd'),
                  h('input', {
                    type: 'date',
                    style: styles.dateInput,
                    value: rangeEnd,
                    min: rangeStart,
                    onChange: (e) => { setRangeTouched(true); setRangeEnd(e.target.value); },
                  })),
                h('button', {
                  type: 'button',
                  style: styles.rangeButton,
                  disabled: reindexing,
                  onClick: () => void build(),
                }, reindexing ? t('panel.reindexing') : t('panel.buildIndex')))),
            h('div', { style: styles.scroll, 'aria-busy': state === 'loading' },              h('div', { role: 'status', 'aria-live': 'polite' },
                state === 'loading' ? h('div', { style: styles.muted }, loadingLabel) : null,
                state === 'error' ? h('div', { style: styles.errorBanner, role: 'alert' }, message) : null,
                state === 'done' && rows.length > 0
                  ? h('div', { style: styles.statusLine },
                      h('span', { style: styles.statusText }, countLabel))
                  : null,
                state === 'done' && rows.length === 0
                  ? h('div', { style: styles.muted }, emptyIndex ? t('panel.emptyIndex') : t('panel.noResults'))
                  : null),
              rows.length > 0
                ? h('div', { style: styles.masonry }, rows.map((row, i) =>
                    h('div', { key: `${row.platform}-${row.id}-${i}`, style: styles.masonryItem },
                      h(ResultCard, { row, query, t }))))
                : null),
            h('div', { style: styles.bottom },
              h('div', { style: styles.footerText },
                stats && !statsError
                  ? `${t('panel.indexInfo')}: ${stats.sessions} · ${dayOf(stats.range && stats.range.since)} ~ ${dayOf(stats.range && stats.range.until)}`
                  : t('panel.statsUnknown'),
                h('br'),
                reindexNote ? `${reindexNote} · ${t('panel.hint')}` : t('panel.hint'))),
            toast
              ? h('div', {
                  style: { ...styles.toast, ...(toast.kind === 'ok' ? styles.toastOk : styles.toastErr) },
                  role: 'alert',
                },
                  h('span', { style: styles.toastText }, toast.text),
                  h('button', {
                    type: 'button',
                    style: styles.toastClose,
                    'aria-label': t('panel.dismiss'),
                    onClick: () => setToast(null),
                  }, '×'))
              : null);
        }

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'agent-search',
          order: 20,
          label: () => t('panel.title'),
        }, PanelIcon));

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'agent-search',
        }, Panel));
      },
    };
  },
});

const ROW = 32, LANE = 20, REFW = 190, MAXLANES = 22;
const COLORS = ['#15a0bf','#0669f7','#8e00c2','#c517b6','#d90171','#cd0101','#f25d2e','#f2ca33','#7bd938','#2ece9d'];
const ICON = {
  local: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="8" rx="1"/><path d="M5 14h6"/></svg>',
  remote: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4.5 12.5h7.5a2.5 2.5 0 0 0 .3-5A4 4 0 0 0 4.6 6.6 3 3 0 0 0 4.5 12.5z"/></svg>',
  tag: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 2h6l6 6-6 6-6-6z"/><circle cx="5.5" cy="5.5" r="1"/></svg>',
  branch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="4" cy="3" r="1.6"/><circle cx="4" cy="13" r="1.6"/><circle cx="12" cy="5" r="1.6"/><path d="M4 4.6v6.8M12 6.6c0 3-8 1.5-8 4.8"/></svg>',
  stash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="3"/><path d="M3 6v7h10V6M6.5 9h3"/></svg>',
  clock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
  file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 1.5h5l3 3v10H4z"/><path d="M9 1.5v3h3"/></svg>',
  compare: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4" cy="12" r="1.6"/><circle cx="12" cy="4" r="1.6"/><circle cx="4" cy="4" r="1.6"/><path d="M4 5.6v4.8M12 5.6c0 3.5-8 2-8 4.8"/></svg>',
};

// since/until: a custom date range from the timeline (unix seconds; until is exclusive).
const NO_FILTER = () => ({ author: '', branch: '', days: 0, since: 0, until: 0, path: '', changes: '', newOnly: false });
const PAGE = 1500, MAX_COMMITS = 20000;
const S = { repo: null, repos: [], repoName: null, all: [], limit: PAGE, hasMore: false, range: null, filter: NO_FILTER(), compare: null, pathSet: new Set(), segs: [],
  hide: lsGet('hide') === '1', list: [], refs: null, status: null, nodes: [], sel: -1, cache: new Map(),
  ctx: null, fileIdx: -1, mode: lsGet('mode') || 'hunk', matches: [], mi: -1, sig: null };
const $ = id => document.getElementById(id);

function lsGet(k) { try { return localStorage.getItem('kl.' + k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem('kl.' + k, v); } catch {} }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
// A short note; with `sticky`, an error that stays until clicked (or 15 s).
function toast(msg, sticky = false) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show'); t.classList.toggle('sticky', sticky);
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), sticky ? 15000 : 2200);
}
$('toast').addEventListener('click', () => $('toast').classList.remove('show'));
// The same UI runs in three places: served by server.py (fetch /api/...), as
// Repo Radar's History window, and as a tab inside Loom (an iframe), where
// Tauri commands named kl_<cmd> do the work. Tauri only injects its bridge
// into the top-level page, so inside Loom's iframe we borrow the parent's.
// A cross-origin parent (any other page framing server.py's UI) throws on
// access, so that counts as standalone.
const PARENT = (() => { try { return window.parent !== window && window.parent.document ? window.parent : null; } catch { return null; } })();
const EMBEDDED = !!PARENT;
const TAURI = window.__TAURI_INTERNALS__ || PARENT?.__TAURI_INTERNALS__;
// Write actions exist only inside Repo Radar and Loom, whose Rust side has
// write.rs. server.py has no write commands, so the standalone page stays read-only.
const CAN_WRITE = !!TAURI;
const PARAMS = new URLSearchParams(location.search);
const APP_NAME = document.title;
async function api(cmd, args = {}) {
  if (TAURI) {
    try { return await TAURI.invoke('kl_' + cmd, { root: PARAMS.get('root'), ...args }); }
    catch (e) { throw new Error(String(e)); }
  }
  const q = new URLSearchParams(Object.entries(args).filter(([, v]) => v != null));
  const r = await fetch(`/api/${cmd}?${q}`); const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText); return j;
}
const repoApi = (cmd, args = {}) => api(cmd, { repo: S.repoName, ...args });

// Inside Loom, follow the IDE's theme: copy its colours over ours (app.css
// derives the in-between shades under [data-themed]) and copy again whenever
// it switches themes. Anything the parent doesn't define keeps our dark palette.
const THEME_VARS = { bg: 'bg', panel: 'panel', border: 'border', text: 'text', muted: 'muted',
  accent: 'accent', add: 'added', del: 'error', mod: 'modified' };
function syncTheme() {
  const pcs = PARENT.getComputedStyle(PARENT.document.documentElement), root = document.documentElement;
  let any = false;
  for (const [ours, theirs] of Object.entries(THEME_VARS)) {
    const v = pcs.getPropertyValue('--' + theirs).trim();
    if (v) { root.style.setProperty('--' + ours, v); any = true; } else root.style.removeProperty('--' + ours);
  }
  root.toggleAttribute('data-themed', any);
  root.style.colorScheme = any ? pcs.colorScheme : '';
}
if (EMBEDDED) {
  syncTheme();
  new MutationObserver(syncTheme).observe(PARENT.document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-scheme'] });
}

// In Repo Radar this page is a separate window that covers the dashboard, so give it a way back.
const backToDashboard = TAURI && !EMBEDDED && (() => TAURI.invoke('show_dashboard').catch(e => toast(String(e))));
if (backToDashboard) {
  const back = document.createElement('button');
  back.className = 'btn'; back.textContent = '← Repo Radar'; back.title = 'Back to the dashboard (Esc)';
  back.onclick = backToDashboard;
  document.querySelector('header').prepend(back);
}
function initials(name) {
  const p = (name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : (p[0][1] || ''))).toUpperCase();
}
function hashColor(s) { let h = 0; for (const c of s || '') h = (h * 31 + c.charCodeAt(0)) | 0; return COLORS[Math.abs(h) % COLORS.length]; }
function relTime(t) {
  const d = Date.now() / 1000 - t;
  if (d < 60) return 'just now';
  if (d < 3600) return Math.floor(d / 60) + 'm ago';
  if (d < 86400) return Math.floor(d / 3600) + 'h ago';
  if (d < 86400 * 7) return Math.floor(d / 86400) + 'd ago';
  return new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function fullTime(t) { return new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); }

/* ---------- Loading ---------- */
async function loadAll(keep) {
  const prevHash = keep && S.list[S.sel] ? S.list[S.sel].hash : null;
  const [repo, lg, st] = await Promise.all([repoApi('repo'), repoApi('log', { limit: S.limit }), repoApi('status')]);
  S.repo = repo; S.refs = lg.refs; S.status = st;
  S.hasMore = lg.commits.length >= S.limit && S.limit < MAX_COMMITS;
  if (!keep) S.cache.clear();
  // Conflicted files have their own list, and an operation in progress needs
  // the row even once every conflict is resolved and staged.
  const dirty = st.staged.length + st.unstaged.length + (st.conflicted?.length || 0) > 0 || !!st.operation;
  S.all = (dirty ? [{ hash: 'WIP', wip: true, parents: repo.head ? [repo.head] : [], subject: '// WIP',
    author: '', time: Date.now() / 1000, refs: [] }] : []).concat(lg.commits);
  S.allIndex = new Map(S.all.map((c, i) => [c.hash, i]));
  S.cache.delete('WIP');
  computeNew();
  if (S.filter.path) await loadPathSet(S.filter.path);
  if (S.filter.changes) await loadChangeSet(S.filter.changes);
  renderHeader(); renderSide(); renderFilterBar(); renderActions();
  const range = keep && S.range;
  applyFilters(prevHash ?? (dirty ? 'WIP' : repo.head), !keep);
  loadCi();
  // A live refresh keeps an open two-commit comparison open.
  if (range && S.index.has(range.from) && S.index.has(range.to)) showRange(range.from, range.to);
  if (!S.all.length) $('details').innerHTML = '<div class="empty">No commits yet.</div>';
}

/* ---------- Filters ---------- */
// Dim mode keeps the full graph and fades commits that don't match. Hide mode
// drops them and reconnects each kept commit to its nearest kept ancestors,
// the way `git log --author=...` rewrites parents.
function passes(c, ignoreDates = false) {
  const f = S.filter;
  if (c.wip) return !S.compare && !f.newOnly && !f.changes && (!f.path || [...S.status.staged, ...S.status.unstaged].some(x => x.path === f.path));
  return (!f.author || c.author === f.author)
    && (ignoreDates || !f.days || c.time >= Date.now() / 1000 - f.days * 86400)
    && (ignoreDates || !f.since || (c.time >= f.since && c.time < f.until))
    && (!f.newOnly || S.newSet.has(c.hash))
    && (!f.branch || S.reach.has(c.hash))
    && (!f.path || S.pathSet.has(c.hash))
    && (!f.changes || S.changeSet.has(c.hash))
    && (!S.compare || S.cmp.keep.has(c.hash));
}
function filtering() { const f = S.filter; return !!(f.author || f.branch || f.days || f.since || f.path || f.changes || f.newOnly || S.compare); }
// Comparing always hides the shared history: the point is to see the two sides.
const hiding = () => S.hide || !!S.compare;

function reachable(tip) {
  const seen = new Set(), stack = [tip];
  while (stack.length) {
    const h = stack.pop(), i = S.allIndex.get(h);
    if (i === undefined || seen.has(h)) continue;
    seen.add(h); stack.push(...S.all[i].parents);
  }
  return seen;
}

function rewriteParents(kept) {
  const memo = new Map();
  const nearest = h => {
    if (kept.has(h)) return [h];
    const i = S.allIndex.get(h);
    if (i === undefined) return [];  // beyond the loaded history, through a hidden commit
    if (memo.has(h)) return memo.get(h);
    memo.set(h, []);
    const r = [...new Set(S.all[i].parents.flatMap(nearest))];
    memo.set(h, r); return r;
  };
  const list = S.all.filter(c => kept.has(c.hash)).map(c => ({ ...c,
    parents: [...new Set(c.parents.flatMap(p => S.allIndex.has(p) ? nearest(p) : [p]))] }));
  // Drop a parent that is already an ancestor of another parent: it adds a
  // redundant line (and usually a whole extra lane) without adding information.
  const byHash = new Map(list.map(c => [c.hash, c]));
  const reaches = (from, target) => {
    const seen = new Set(), stack = [from];
    while (stack.length) {
      const h = stack.pop();
      if (h === target) return true;
      if (seen.has(h)) continue;
      seen.add(h); stack.push(...(byHash.get(h)?.parents || []));
    }
    return false;
  };
  for (const c of list) {
    if (c.parents.length > 1)
      c.parents = c.parents.filter(p => !c.parents.some(q => q !== p && reaches(q, p)));
  }
  return list;
}

function applyFilters(selectHash, scroll = true) {
  const prev = selectHash ?? S.list[S.sel]?.hash;
  const on = filtering();
  if (S.compare) computeCompare();
  S.pass = new Set(S.all.filter(c => passes(c)).map(c => c.hash));
  S.list = on && hiding() ? rewriteParents(S.pass) : S.all;
  S.index = new Map(S.list.map((c, i) => [c.hash, i]));
  renderGraph(); runSearch(false);
  const shown = S.all.filter(c => !c.wip && S.pass.has(c.hash)).length, total = S.all.filter(c => !c.wip).length;
  $('fCount').textContent = on ? `${shown} of ${total} commits` : `${total} commits`;
  $('fClear').hidden = !on;
  renderPathChip(); renderChangeChip(); renderCompareBar(); renderNewChip(); renderTimeline(); filtersToUrl();
  document.querySelectorAll('.fbar .seg button').forEach(b => b.classList.toggle('on', (b.dataset.fmode === 'hide') === S.hide));
  let i = S.index.get(prev);
  if (i === undefined || !S.pass.has(prev)) i = S.list.findIndex(c => S.pass.has(c.hash));
  S.sel = -1;
  if (i >= 0) select(i, { scroll, center: scroll });
  else $('details').innerHTML = '<div class="empty">No commits match these filters.</div>';
}

// Filters live in the URL, so a refresh (or a copied link) keeps them.
function filtersToUrl() {
  const f = S.filter;
  const vals = { author: f.author, branch: f.branch, days: f.days || '', file: f.path, changes: f.changes,
    since: f.since ? ymd(f.since) : '', until: f.since ? ymd(f.until - 1) : '',
    compare: S.compare?.a || '', with: S.compare?.b || '' };
  for (const [k, v] of Object.entries(vals)) v ? PARAMS.set(k, v) : PARAMS.delete(k);
  history.replaceState(null, '', '?' + PARAMS);
}
// Dates in the URL are local calendar days, YYYY-MM-DD.
const ymd = t => { const d = new Date(t * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayStart = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]) / 1000 : 0; };
function filtersFromUrl() {
  const since = dayStart(PARAMS.get('since')), until = dayStart(PARAMS.get('until'));
  S.filter = { ...NO_FILTER(), author: PARAMS.get('author') || '', branch: PARAMS.get('branch') || '',
    days: +PARAMS.get('days') || 0, path: PARAMS.get('file') || '', changes: PARAMS.get('changes') || '' };
  if (since && until >= since) Object.assign(S.filter, { since, until: until + 86400, days: 0 });
  const a = PARAMS.get('compare'), b = PARAMS.get('with');
  S.compare = a && b ? { a, b } : null;
}

function renderFilterBar() {
  const counts = new Map();
  for (const c of S.all) if (!c.wip) counts.set(c.author, (counts.get(c.author) || 0) + 1);
  const authors = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const f = S.filter;
  if (f.author && !counts.has(f.author)) f.author = '';
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  $('fAuthor').innerHTML = opt('', 'Everyone', f.author) + authors.map(([a, n]) => opt(a, `${a} (${n})`, f.author)).join('');
  const R = S.refs, names = [...R.local.map(b => b.name), ...R.remote.map(b => b.name)];
  if (f.branch && !names.includes(f.branch)) f.branch = '';
  $('fBranch').innerHTML = opt('', 'All branches', f.branch)
    + (R.local.length ? `<optgroup label="Local">${R.local.map(b => opt(b.name, b.name, f.branch)).join('')}</optgroup>` : '')
    + (R.remote.length ? `<optgroup label="Remote">${R.remote.map(b => opt(b.name, b.name, f.branch)).join('')}</optgroup>` : '');
  $('fDays').querySelector('[value=custom]')?.remove();
  if (f.since) {
    const label = `${ymd(f.since)} – ${ymd(f.until - 1)}`;
    $('fDays').append(Object.assign(document.createElement('option'), { value: 'custom', textContent: label }));
    $('fDays').value = 'custom';
  } else $('fDays').value = String(f.days);
  setBranchReach();
}
function setBranchReach() {
  const f = S.filter, R = S.refs;
  const tip = f.branch && [...R.local, ...R.remote].find(b => b.name === f.branch)?.hash;
  S.reach = tip ? reachable(tip) : new Set();
}
function setFilter(patch) {
  Object.assign(S.filter, patch);
  if ('branch' in patch) setBranchReach();
  renderFilterBar(); applyFilters();
}
$('fAuthor').onchange = e => setFilter({ author: e.target.value });
$('fBranch').onchange = e => setFilter({ branch: e.target.value });
$('fDays').onchange = e => { if (e.target.value !== 'custom') setFilter({ days: +e.target.value, since: 0, until: 0 }); };
$('fClear').onclick = () => { S.compare = null; setFilter(NO_FILTER()); };
document.querySelectorAll('.fbar .seg button').forEach(b => b.onclick = () => {
  S.hide = b.dataset.fmode === 'hide'; lsSet('hide', S.hide ? '1' : '0'); applyFilters();
});

function jumpToHead() {
  const h = S.repo.head, i = S.index.get(h);
  if (i === undefined) return toast(S.allIndex.has(h) ? 'HEAD is hidden by the filters' : 'HEAD is older than the loaded history');
  select(i, { scroll: true, center: true });
}
$('branchPill').setAttribute('role', 'button');
$('branchPill').tabIndex = 0;
$('branchPill').onclick = jumpToHead;
$('branchPill').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jumpToHead(); } };

function renderHeader() {
  const r = S.repo;
  $('repoSel').innerHTML = S.repos.map(n => `<option ${n === r.name ? 'selected' : ''}>${esc(n)}</option>`).join('');
  const branch = r.branch === 'HEAD' ? 'detached @ ' + r.head.slice(0, 7) : r.branch;
  $('branchPill').innerHTML = ICON.branch + `<span>${esc(branch)}</span>`;
  $('branchPill').title = `${branch}: click to jump to HEAD (h)`;
  document.title = `${r.name} — ${APP_NAME}`;
  repoGh.innerHTML = ghLink(r.github && (ghBranch(r.branch) || gh('')), '↗', `Open ${r.github} on GitHub`);
  renderSync();
}

/* ---------- CI status on commits (Repo Radar and Loom, through gh) ---------- */
// The newest GitHub Actions run for each recent commit (push and pull-request
// runs), fetched at most once a minute per repo. Uses your own `gh` login.
S.ci = new Map();
async function loadCi() {
  if (!TAURI || !S.repo?.github) { S.ci = new Map(); return; }
  if (S.ciFor === S.repoName && Date.now() - S.ciAt < 60000) return;
  const repo = S.repoName;
  S.ciFor = repo; S.ciAt = Date.now();
  let runs;
  try { runs = await api('ci_runs', { repo }); } catch { return; }  // no gh, not logged in, offline: just no marks
  if (S.repoName !== repo) return;
  S.ci = new Map(Object.entries(runs));
  // Put the marks on the rows already drawn, and on the open commit.
  [...$('rows').children].forEach((r, i) => {
    const c = S.list[i], msg = r.querySelector('.c-msg');
    if (!c || c.wip || !msg) return;
    msg.querySelector('.ci')?.remove();
    msg.insertAdjacentHTML('afterbegin', ciMark(c.hash));
  });
  const d = S.ctxs?.c && S.cache.get(S.ctxs.c.sha);
  if (d && !S.form && S.list[S.sel]?.hash === d.hash) renderCommit(d);
}
const ciState = r => r.status !== 'completed' ? 'running' : r.conclusion === 'success' ? 'ok' : ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion) ? 'bad' : 'other';
const CI_GLYPH = { ok: '✓', bad: '✗', running: '●', other: '–' };
function ciMark(hash) {
  const r = S.ci.get(hash);
  if (!r) return '';
  const st = ciState(r);
  return `<a class="gh ci ci-${st}" data-url="${esc(r.url)}" title="${esc(`${r.workflowName}: ${r.status === 'completed' ? r.conclusion : r.status.replace('_', ' ')}`)}">${CI_GLYPH[st]}</a>`;
}
function ciLine(hash) {
  const r = S.ci.get(hash);
  if (!r) return '';
  const st = ciState(r), what = r.status === 'completed' ? r.conclusion : r.status.replace('_', ' ');
  return `<div class="d-ci ci-${st}">${CI_GLYPH[st]} CI ${esc(what)} · ${esc(r.workflowName)} ${ghLink(r.url, '↗ run', 'Open this run on GitHub')}</div>`;
}

/* ---------- Open on GitHub ---------- */
// Links for repos whose origin is on GitHub. In the apps they open in your
// browser (through a command that only accepts github.com pages).
const gh = (...parts) => S.repo?.github && `https://github.com/${S.repo.github}/${parts.join('/')}`;
const ghPath = p => p.split('/').map(encodeURIComponent).join('/');
// A branch's page: remote branches on origin, or a local branch's origin upstream.
function ghBranch(name) {
  const local = S.refs?.local.find(b => b.name === name);
  const remote = local ? local.upstream : name;
  return remote?.startsWith('origin/') ? gh('tree', ghPath(remote.slice(7))) : null;
}
function openUrl(url) {
  if (!url) return;
  if (TAURI) api('open_url', { url }).catch(e => toast(e.message, true));
  else window.open(url, '_blank', 'noopener');
}
const ghLink = (url, label = '↗ GitHub', title = 'Open on GitHub') => url ? `<a class="gh" data-url="${esc(url)}" title="${esc(title)}">${label}</a>` : '';
document.addEventListener('click', e => {
  const a = e.target.closest('a.gh[data-url]');
  if (a) { e.preventDefault(); e.stopPropagation(); openUrl(a.dataset.url); }
}, true);
const repoGh = Object.assign(document.createElement('span'), { className: 'repo-gh' });
$('repoSel').after(repoGh);

/* ---------- Fetch / pull / push (Repo Radar and Loom) ---------- */
// Next to the branch name, with how far ahead / behind its upstream it is
// (as of the last fetch). Never forces a push.
const syncBox = Object.assign(document.createElement('span'), { className: 'sync', hidden: !CAN_WRITE });
$('branchPill').after(syncBox);
function renderSync() {
  if (!CAN_WRITE || !S.repo) return;
  const cur = S.refs?.local.find(b => b.name === S.repo.branch);
  const a = +(/ahead (\d+)/.exec(cur?.track || '')?.[1] || 0), b = +(/behind (\d+)/.exec(cur?.track || '')?.[1] || 0);
  const blocked = !cur || !!S.status?.operation;
  const why = !cur ? 'Check out a branch first' : S.status?.operation ? `Finish the ${S.status.operation} first` : '';
  const pop = S.forceAsk && cur?.upstream && a && b ? `<div class="forcepop">
      <b>${esc(S.repo.branch)} and ${esc(cur.upstream)} have diverged.</b> ${a} commit${a === 1 ? ' is' : 's are'} only here and ${b} only on
      ${esc(cur.upstream)}, as happens after an amend or a rebase.
      <ul><li><b>Pull</b> merges them, keeping both.</li>
        <li><b>Force push</b> replaces ${esc(cur.upstream)} with your ${esc(S.repo.branch)}: the ${b} commit${b === 1 ? '' : 's'} only there ${b === 1 ? 'is' : 'are'} dropped from it.
          It's refused if anyone pushed since your last fetch.</li></ul>
      <div class="cb-row"><button class="btn" data-force="pull">Pull</button><button class="btn danger" data-force="push">Force push</button><button class="btn" data-force="cancel">Cancel</button></div></div>` : '';
  syncBox.innerHTML = pop + `<button class="btn" data-sync="fetch" title="Fetch every remote (changes nothing locally)">Fetch</button>`
    + (cur?.upstream
      ? `<button class="btn" data-sync="pull" ${blocked ? 'disabled' : ''} title="${esc(why || `Bring in ${cur.upstream}`)}">Pull${b ? ` ↓${b}` : ''}</button>`
        + `<button class="btn ${a && b ? 'diverged' : ''}" data-sync="push" ${blocked ? 'disabled' : ''} title="${esc(why || (a && b ? `${S.repo.branch} and ${cur.upstream} have diverged` : `Push to ${cur.upstream}`))}">Push${a ? ` ↑${a}` : ''}${a && b ? ` ↓${b}` : ''}</button>`
      : `<button class="btn" data-sync="push" ${blocked ? 'disabled' : ''} title="${esc(why || 'Push this branch and connect it to the remote')}">Publish</button>`);
}
syncBox.addEventListener('click', e => {
  const f = e.target.closest('[data-force]');
  if (f) {
    S.forceAsk = false;
    if (f.dataset.force === 'cancel') return renderSync();
    if (f.dataset.force === 'pull') { renderSync(); return syncBox.querySelector('[data-sync="pull"]').click(); }
    syncBox.classList.add('busy');
    return write('push', { force: true }, up => remember(`Force-pushed ${S.repo.branch} to ${up}`));
  }
  const btn = e.target.closest('[data-sync]'); if (!btn || writing) return;
  const kind = btn.dataset.sync, cur = S.refs.local.find(x => x.name === S.repo.branch);
  if (kind === 'push' && btn.classList.contains('diverged')) { S.forceAsk = true; return renderSync(); }
  btn.textContent = { fetch: 'Fetching…', pull: 'Pulling…', push: 'Pushing…' }[kind];
  syncBox.classList.add('busy');
  const done = () => syncBox.classList.remove('busy');
  if (kind === 'fetch') write('fetch', {}, () => { done(); remember('Fetched every remote'); });
  else if (kind === 'pull') write('pull', { keep: false }, (res, before) => { done(); pullResult(res, before, cur.upstream); });
  else write('push', { force: false }, up => { done(); remember(`Pushed ${S.repo.branch} to ${up}`); });
});
const pullResult = (res, before, upstream) => {
  if (res.hash === before.head) return remember(`Pulled: ${before.branch} was already up to date`);
  if (res.hash) { jumpToHead(); return undoMove(`Pulled ${upstream} into ${before.branch}`, res.hash, before.head, false); }
  integrateConflict('pull', upstream, res, before);
};

/* ---------- Sidebar ---------- */
function renderSide() {
  const R = S.refs, head = S.repo.branch;
  const trk = br => {
    const t = br.track; if (!t) return '';
    const a = /ahead (\d+)/.exec(t), b = /behind (\d+)/.exec(t);
    const label = `${a ? '↑' + a[1] : ''}${a && b ? ' ' : ''}${b ? '↓' + b[1] : ''}`;
    if (!label || !br.upstream) return `<span class="trk">${label}</span>`;
    return `<button class="trk cmp" data-compare="${esc(br.name)}" data-upstream="${esc(br.upstream)}" title="Compare with ${esc(br.upstream)}">${label}</button>`;
  };
  const item = (icon, name, hash, extra = '', cls = '', checkout = '') =>
    `<div class="ref ${cls}" data-hash="${hash}" title="${esc(name)}">${icon}<span class="nm">${esc(name)}</span>${extra}`
    + `${checkout && ghBranch(checkout) ? `<a class="gh ref-act" data-url="${esc(ghBranch(checkout))}" title="Open on GitHub">↗</a>` : ''}`
    + `${CAN_WRITE && checkout ? `<button class="ref-act" data-checkout="${esc(checkout)}" title="Check out ${esc(checkout)}">Checkout</button>` : ''}`
    + `${CAN_WRITE && checkout && S.repo.branch !== 'HEAD' ? `<button class="ref-act" data-merge="${esc(checkout)}" title="Merge ${esc(checkout)} into ${esc(S.repo.branch)}">Merge</button>`
      + `<button class="ref-act" data-rebase="${esc(checkout)}" title="Rebase ${esc(S.repo.branch)} onto ${esc(checkout)}">Rebase</button>` : ''}</div>`;
  const byRemote = {};
  for (const r of R.remote) { const k = r.name.split('/')[0]; (byRemote[k] ||= []).push(r); }
  const sec = (title, n, body, open = true) =>
    `<details class="sec" ${open ? 'open' : ''}><summary>${title}<span class="n">${n}</span></summary>${body}</details>`;
  let html = '';
  if (S.list[0]?.wip) {
    const n = S.status.staged.length + S.status.unstaged.length + (S.status.conflicted?.length || 0);
    html += `<div class="ref" data-hash="WIP" style="padding-left:12px">${ICON.stash}<span class="nm">Uncommitted changes</span><span class="trk">${n}</span></div>`;
  }
  html += sec('Local', R.local.length, R.local.map(b => item(ICON.local, b.name, b.hash, trk(b), b.name === head ? 'head' : '', b.name === head ? '' : b.name)).join(''));
  html += sec('Remote', R.remote.length, Object.entries(byRemote).map(([k, list]) =>
    `<div class="subhead">${esc(k)}</div>` + list.map(b => item(ICON.remote, b.name.slice(k.length + 1), b.hash, '', '', b.name)).join('')).join(''));
  html += sec('Tags', R.tags.length, R.tags.map(t => {
    const acts = !CAN_WRITE ? '' : S.tagAsk === t.name
      ? `<span class="confirm">Delete? <button data-tag-del="${esc(t.name)}">Yes</button><button data-tag-cancel>No</button></span>`
      : `<span class="stash-acts"><button class="ref-act" data-tag-push="${esc(t.name)}" title="Push this tag to the remote">Push</button>`
        + `<button class="ref-act" data-tag-ask="${esc(t.name)}" title="Delete this tag here (not on the remote)">Delete</button></span>`;
    return `<div class="ref" data-hash="${t.hash}" title="${esc(t.name)}">${ICON.tag}<span class="nm">${esc(t.name)}</span>${acts}</div>`;
  }).join(''), R.tags.length < 15);
  if (R.stashes) html += sec('Stashes', R.stashes, (R.stashList || []).map(st => {
    const msg = st.message.replace(/^(WIP on|On) [^:]+: /, '');
    const acts = !CAN_WRITE ? '' : S.dropAsk === st.index
      ? `<span class="confirm">Drop? <button data-stash-drop="${st.index}">Yes</button><button data-stash-cancel>No</button></span>`
      : `<span class="stash-acts"><button class="ref-act" data-stash-apply="${st.index}" title="Apply and keep the stash">Apply</button>`
        + `<button class="ref-act" data-stash-pop="${st.index}" title="Apply and remove the stash">Pop</button>`
        + `<button class="ref-act" data-stash-ask="${st.index}" title="Delete this stash">Drop</button></span>`;
    return `<div class="ref stash" data-hash="${st.hash}" title="${esc(st.message)}">${ICON.stash}<span class="nm">${esc(msg)}</span><span class="trk">${relTime(st.time)}</span>${acts}</div>`;
  }).join(''), true);
  $('side').innerHTML = html;
}
const sideBtn = document.createElement('button');
sideBtn.id = 'sideBtn'; sideBtn.className = 'btn'; sideBtn.title = 'Branches and tags';
sideBtn.innerHTML = ICON.branch + 'Branches';
sideBtn.onclick = () => toggleSide();
document.querySelector('.logo').before(sideBtn);
const sideOpen = () => document.body.classList.contains('side-open');
function toggleSide(open = !sideOpen()) { document.body.classList.toggle('side-open', open); }
document.addEventListener('mousedown', e => {
  if (sideOpen() && !e.target.closest('#side, #sideBtn')) toggleSide(false);
});
$('side').addEventListener('click', e => {
  const st = e.target.closest('[data-stash-apply], [data-stash-pop], [data-stash-ask], [data-stash-drop], [data-stash-cancel]');
  if (st) {
    const d = st.dataset;
    if (d.stashAsk !== undefined) { S.dropAsk = +d.stashAsk; return renderSide(); }
    if (d.stashCancel !== undefined) { S.dropAsk = null; return renderSide(); }
    S.dropAsk = null;
    if (d.stashDrop !== undefined) return write('stash_drop', { index: +d.stashDrop }, () => remember('Dropped a stash'));
    const pop = d.stashPop !== undefined, index = +(pop ? d.stashPop : d.stashApply);
    return write('stash_apply', { index, pop }, kept => remember(`Stash ${pop ? 'popped' : 'applied'}${kept ? '' : ', with every change unstaged (the staged part couldn’t be restored)'}`));
  }
  const tg = e.target.closest('[data-tag-push], [data-tag-ask], [data-tag-del], [data-tag-cancel]');
  if (tg) {
    const d = tg.dataset;
    if (d.tagAsk !== undefined) { S.tagAsk = d.tagAsk; return renderSide(); }
    S.tagAsk = null;
    if (d.tagCancel !== undefined) return renderSide();
    if (d.tagPush) return write('push_tag', { name: d.tagPush }, remote => remember(`Pushed tag ${d.tagPush} to ${remote}`));
    // Undo puts back exactly the same tag (message and all).
    return write('delete_tag', { name: d.tagDel }, object =>
      remember(`Deleted tag ${d.tagDel}`, [{ cmd: 'restore_tag', args: { name: d.tagDel, object } }]));
  }
  const mg = e.target.closest('[data-merge], [data-rebase]');
  if (mg) { toggleSide(false); return mg.dataset.merge ? integrate('merge', mg.dataset.merge, false) : integrate('rebase', mg.dataset.rebase, false); }
  const co = e.target.closest('[data-checkout]');
  if (co) {
    toggleSide(false);
    return write('checkout', { branch: co.dataset.checkout }, (local, before) => {
      jumpToHead();
      const back = before.branch && before.branch !== 'HEAD' && before.branch !== local;
      remember(`Switched to ${local}`, back ? [{ cmd: 'checkout', args: { branch: before.branch } }] : null);
    });
  }
  const cmp = e.target.closest('[data-compare]');
  if (cmp) return startCompare(cmp.dataset.compare, cmp.dataset.upstream);
  const el = e.target.closest('.ref'); if (!el) return;
  toggleSide(false);
  const i = S.index.get(el.dataset.hash);
  if (i === undefined) toast(el.classList.contains('stash') && !S.allIndex.has(el.dataset.hash)
    ? 'Only the newest stash appears in the graph' : 'That commit is ' + olderHint(el.dataset.hash));
  else select(i, { scroll: true, center: true, user: true });
});

/* ---------- Graph layout ---------- */
function layout(list) {
  const lanes = []; let colorN = 0, maxL = 1;
  const nodes = [], paths = {}, segs = [];
  const X = c => LANE / 2 + c * LANE + 4, Y = i => i * ROW + ROW / 2;
  // Each segment also records the child -> parent link it draws, so a branch's
  // path can be picked out later (highlight on hover).
  const seg = (c1, r1, c2, r2, l) => {
    const x1 = X(c1), y1 = Y(r1), x2 = X(c2), y2 = Y(r2);
    const d = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${y1 + ROW * .55} ${x2} ${y2 - ROW * .55} ${x2} ${y2}`;
    paths[l.color] = (paths[l.color] || '') + d;
    segs.push({ d, color: l.color, child: l.child, parent: l.hash });
  };
  list.forEach((c, i) => {
    let col = lanes.findIndex(l => l && l.hash === c.hash), color;
    if (col < 0) {
      col = lanes.indexOf(null); if (col < 0) { col = lanes.length; lanes.push(null); }
      color = colorN++ % COLORS.length;
    } else color = lanes[col].color;
    // edges from the previous row into this one
    lanes.forEach((l, j) => { if (l) seg(l.from, i - 1, l.hash === c.hash ? col : j, i, l); });
    lanes.forEach((l, j) => { if (l && l.hash === c.hash) lanes[j] = null; else if (l) l.from = j; });
    nodes.push({ col, color });
    c.parents.forEach((p, k) => {
      if (k === 0) { lanes[col] = { hash: p, color, from: col, child: c.hash }; return; }
      const existing = lanes.find(l => l && l.hash === p);
      let j = lanes.indexOf(null); if (j < 0) { j = lanes.length; lanes.push(null); }
      lanes[j] = { hash: p, color: existing ? existing.color : colorN++ % COLORS.length, from: col, child: c.hash };
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    maxL = Math.max(maxL, lanes.length, col + 1);
  });
  // lanes that continue past the loaded history fade out downward
  lanes.forEach((l, j) => { if (l) seg(l.from, list.length - 1, j, list.length - .5, l); });
  return { nodes, paths, segs, maxL, X, Y };
}

function renderGraph() {
  const { nodes, paths, segs, maxL, X, Y } = layout(S.list);
  S.nodes = nodes; S.segs = segs; hlTip = null;
  const gw = Math.min(maxL, MAXLANES) * LANE + 12;
  $('center').style.setProperty('--gw', gw + 'px');
  const svg = $('svg'), h = S.list.length * ROW;
  svg.setAttribute('width', gw); svg.setAttribute('height', h); svg.setAttribute('viewBox', `0 0 ${gw} ${h}`);
  let g = '<g id="edges">' + Object.entries(paths).map(([c, d]) =>
    `<path d="${d}" stroke="${COLORS[c]}" stroke-width="2" fill="none" stroke-linecap="round"/>`).join('')
    + '</g><g id="hl"></g><g id="nodes">';
  const faded = c => filtering() && !hiding() && !S.pass.has(c.hash);
  S.list.forEach((c, i) => {
    const n = nodes[i], col = COLORS[n.color], x = X(n.col), y = Y(i);
    g += `<g class="n" data-i="${i}"${faded(c) ? ' opacity=".25"' : ''}>`;
    if (c.wip) g += `<circle cx="${x}" cy="${y}" r="9" fill="#1b1d23" stroke="${col}" stroke-width="2" stroke-dasharray="3 2.5"/>`;
    else if (c.parents.length > 1) g += `<circle cx="${x}" cy="${y}" r="5" fill="${col}" stroke="#1b1d23" stroke-width="2"/>`;
    else g += `<circle cx="${x}" cy="${y}" r="10" fill="${col}" stroke="#1b1d23" stroke-width="2"/>`
      + `<text x="${x}" y="${y + 3.3}" text-anchor="middle" font-size="9" font-weight="700" fill="#fff" font-family="system-ui">${esc(initials(c.author))}</text>`;
    g += '</g>';
  });
  svg.innerHTML = g + '</g>';
  moreEl.hidden = !S.hasMore;
  moreEl.innerHTML = `<span>Showing the newest ${S.all.filter(c => !c.wip).length.toLocaleString()} commits.</span>
    <button class="btn" data-more="${PAGE}">Load ${PAGE.toLocaleString()} more</button>
    <button class="btn" data-more="${MAX_COMMITS}">Load all (up to ${MAX_COMMITS.toLocaleString()})</button>`;
  const side = c => !S.compare ? '' : S.cmp.a.has(c.hash) ? 'side-a' : S.cmp.b.has(c.hash) ? 'side-b'
    : c.hash === S.cmp.base ? 'side-base' : '';
  const local = new Set(S.refs.local.map(b => b.name));
  $('rows').innerHTML = S.list.map((c, i) => {
    const lc = COLORS[nodes[i].color];
    return `<div class="row ${faded(c) ? 'fdim' : ''} ${side(c)} ${S.newSet.has(c.hash) ? 'new' : ''}" data-i="${i}" style="--lc:${lc}" title="${c.wip ? '' : c.hash.slice(0, 10)}">`
      + `<div class="c-refs" data-tip="${c.hash}">${refPills(c, local)}</div><div></div>`
      + `<div class="c-msg ${c.wip ? 'wip' : ''}">${c.wip ? '' : ciMark(c.hash)}${esc(c.wip ? wipLabel() : c.subject)}</div>`
      + `<div class="c-author">${esc(c.author)}</div>`
      + `<div class="c-date" title="${fullTime(c.time)}">${c.wip ? '' : relTime(c.time)}</div></div>`;
  }).join('');
}
function wipLabel() {
  const s = S.status, parts = [];
  if (s.operation) parts.push(`${s.operation} in progress`);
  if (s.conflicted?.length) parts.push(`${s.conflicted.length} conflict${s.conflicted.length === 1 ? '' : 's'}`);
  if (s.unstaged.length) parts.push(`${s.unstaged.length} unstaged`);
  if (s.staged.length) parts.push(`${s.staged.length} staged`);
  return '// WIP — ' + parts.join(', ');
}
// Labels for a commit: a local branch and its remote counterpart share one label.
// `branch` is the name the Branch filter uses (the local one if there is one).
function refPills(c, local, everything = false) {
  const groups = new Map(), tags = [];
  const g = n => groups.get(n) || (groups.set(n, { name: n, local: false, remote: false, head: false, branch: '' }), groups.get(n));
  for (const r of c.refs) {
    if (r === 'HEAD' || r.endsWith('/HEAD')) continue;
    if (r.startsWith('HEAD -> ')) { const b = g(r.slice(8)); b.local = b.head = true; b.branch = r.slice(8); }
    else if (r.startsWith('tag: ')) tags.push(r.slice(5));
    else if (r === 'refs/stash') g('stash').stash = true;
    else if (local.has(r)) { const b = g(r); b.local = true; b.branch = r; }
    else { const b = g(r.includes('/') ? r.slice(r.indexOf('/') + 1) : r); b.remote = true; b.branch ||= r; }
  }
  const all = [...groups.values()].sort((a, b) => b.head - a.head)
    .map(b => `<span class="pill ${b.head ? 'head' : ''}" title="${esc(b.name)}" ${b.branch ? `data-branch="${esc(b.branch)}"` : ''}>${b.stash ? ICON.stash : ''}${b.local ? ICON.local : ''}${b.remote ? ICON.remote : ''}<span>${esc(b.name)}</span></span>`)
    .concat(tags.map(t => `<span class="pill tag" title="tag ${esc(t)}">${ICON.tag}<span>${esc(t)}</span></span>`));
  if (everything || all.length <= 1) return all.join('');
  return all[0] + `<span class="pill more" title="Show all ${all.length} labels">+${all.length - 1}</span>`;
}

/* ---------- All labels on a commit ("+N") ---------- */
const refPop = Object.assign(document.createElement('div'), { className: 'refpop', hidden: true });
document.body.append(refPop);
document.addEventListener('click', e => {
  const more = e.target.closest('.pill.more');
  if (more) {
    const c = S.list[+more.closest('.row').dataset.i];
    refPop.dataset.tip = c.hash;  // hovering a label in the list highlights like any other label
    refPop.innerHTML = '<div class="rp-head">Labels on this commit</div>'
      + refPills(c, new Set(S.refs.local.map(b => b.name)), true)
      + '<div class="rp-hint">Click a branch to filter to it</div>';
    refPop.hidden = false;
    const r = more.getBoundingClientRect(), w = refPop.offsetWidth, h = refPop.offsetHeight;
    refPop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    refPop.style.top = (r.bottom + 4 + h > innerHeight ? r.top - h - 4 : r.bottom + 4) + 'px';
    return;
  }
  const pick = e.target.closest('.refpop [data-branch]');
  if (pick) setFilter({ branch: pick.dataset.branch });
  if (!e.target.closest('.refpop') || pick) refPop.hidden = true;
});
$('scroll').addEventListener('scroll', () => { refPop.hidden = true; });

/* ---------- New since you last looked ---------- */
// Per repo, this browser remembers which commits you've seen (first 10 hex
// digits of each hash) and the oldest commit time it has seen, so "Load more"
// never flags old history as new. The first visit just records a baseline.
// Selecting a commit marks it seen; "Mark all seen" does the rest.
S.newSet = new Set();
const seenKey = () => `seen:${S.reposRoot}/${S.repoName}`;
function computeNew() {
  if (S.seenFor !== seenKey()) {
    S.seenFor = seenKey();
    let saved = null;
    try { saved = JSON.parse(lsGet(seenKey())); } catch {}
    S.seen = new Set(saved?.h || []); S.seenFloor = saved?.floor ?? null;
    if (!saved) return markAllSeen(false);
  }
  S.newSet = new Set(S.all.filter(c => !c.wip && c.time >= S.seenFloor && !S.seen.has(c.hash.slice(0, 10))).map(c => c.hash));
}
function saveSeen() {
  lsSet(seenKey(), JSON.stringify({ floor: S.seenFloor, h: [...S.seen].slice(-25000) }));
}
function markAllSeen(redraw = true) {
  const real = S.all.filter(c => !c.wip);
  for (const c of real) S.seen.add(c.hash.slice(0, 10));
  if (real.length) S.seenFloor = Math.min(S.seenFloor ?? Infinity, real[real.length - 1].time);
  S.newSet = new Set(); S.filter.newOnly = false;
  saveSeen();
  if (redraw) applyFilters();
}
function markSeen(c, row) {
  if (!S.newSet.delete(c.hash)) return;
  S.seen.add(c.hash.slice(0, 10)); saveSeen();
  row?.classList.remove('new'); renderNewChip();
}
const newChip = Object.assign(document.createElement('span'), { className: 'newchip', hidden: true });
$('fCount').before(newChip);
function renderNewChip() {
  const n = S.newSet.size;
  newChip.hidden = !n && !S.filter.newOnly;
  newChip.innerHTML = `<i></i><b>${n}</b> new since you last looked`
    + `<button data-newonly class="${S.filter.newOnly ? 'on' : ''}">${S.filter.newOnly ? 'Show all' : 'Show only new'}</button>`
    + `<button data-seen>Mark all seen</button>`;
}
newChip.onclick = e => {
  if (e.target.closest('[data-seen]')) markAllSeen();
  else if (e.target.closest('[data-newonly]')) setFilter({ newOnly: !S.filter.newOnly });
};

/* ---------- Activity timeline ---------- */
// Commits per day (or per week / month for long histories), stacked by
// author, for whatever the other filters show. Drag across it to filter to
// those dates; click a bar for that day; double-click or ✕ to clear.
const tl = Object.assign(document.createElement('div'), { className: 'timeline' });
$('fCount').after(tl);
const tlToggle = Object.assign(document.createElement('button'), { className: 'btn', title: 'Show or hide the activity timeline' });
tlToggle.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="9" width="2.5" height="5"/><rect x="5" y="5" width="2.5" height="9"/><rect x="9" y="7" width="2.5" height="7"/><rect x="13" y="3" width="2.5" height="11"/></svg>Activity';
$('fClear').before(tlToggle);
tlToggle.onclick = () => { lsSet('timeline', tlShown() ? '0' : '1'); renderTimeline(); };
const tlShown = () => lsGet('timeline') !== '0';
let TL = null;  // the current scale, for the selected-commit marker and drag handling
function renderTimeline() {
  tlToggle.classList.toggle('on', tlShown());
  tl.hidden = !tlShown();
  const real = S.all.filter(c => !c.wip);
  if (tl.hidden || !real.length) { TL = null; tl.innerHTML = ''; return; }
  const w = Math.max(200, tl.clientWidth || 600), H = 34;
  const midnight = t => { const d = new Date(t * 1000); d.setHours(0, 0, 0, 0); return d / 1000; };
  const end = midnight(Date.now() / 1000) + 86400, first = midnight(Math.min(...real.map(c => c.time)));
  const spanDays = (end - first) / 86400;
  const step = spanDays <= 120 ? 1 : spanDays <= 900 ? 7 : 30, size = step * 86400;
  const n = Math.ceil((end - first) / size), start = end - n * size;
  const shown = real.filter(c => passes(c, true));
  // The five busiest authors get their avatar colour; everyone else is grey.
  const counts = new Map();
  for (const c of shown) counts.set(c.author, (counts.get(c.author) || 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => a);
  const colorOf = new Map(shown.map(c => [c.author, top.includes(c.author) ? hashColor(c.email) : 'var(--faint)']));
  const buckets = Array.from({ length: n }, () => new Map());
  for (const c of shown) {
    const k = Math.floor((c.time - start) / size);
    if (k >= 0 && k < n) buckets[k].set(c.author, (buckets[k].get(c.author) || 0) + 1);
  }
  const max = Math.max(1, ...buckets.map(b => [...b.values()].reduce((x, y) => x + y, 0)));
  const bw = w / n, unit = { 1: 'day', 7: 'week', 30: 'month' }[step];
  const label = k => {
    const a = new Date((start + k * size) * 1000), o = { month: 'short', day: 'numeric' };
    return step === 1 ? a.toLocaleDateString(undefined, { weekday: 'short', ...o })
      : `${a.toLocaleDateString(undefined, o)} – ${new Date((start + (k + 1) * size - 86400) * 1000).toLocaleDateString(undefined, o)}`;
  };
  let bars = '';
  buckets.forEach((b, k) => {
    let y = H;
    const total = [...b.values()].reduce((x, z) => x + z, 0);
    for (const [a, v] of [...b].sort((x, z) => top.indexOf(z[0]) - top.indexOf(x[0]))) {
      const h = Math.max(1.5, v / max * (H - 2));
      y -= h;
      bars += `<rect x="${(k * bw + .5).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${colorOf.get(a)}"/>`;
    }
    const who = [...b].sort((x, z) => z[1] - x[1]).map(([a, v]) => `${a}: ${v}`).join('\n');
    bars += `<rect class="hit" x="${(k * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}"><title>${esc(label(k))}: ${total} commit${total === 1 ? '' : 's'}${who ? '\n' + esc(who) : ''}</title></rect>`;
  });
  // Month ticks along the bottom.
  let ticks = '';
  for (let d = new Date(start * 1000), last = -99; d / 1000 < end; d.setDate(d.getDate() + 1)) {
    if (d.getDate() !== 1) continue;
    const x = (d / 1000 - start) / (end - start) * w;
    if (x - last < 46) continue;
    last = x;
    ticks += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${H}" y2="${H + 3}"/><text x="${(x + 3).toFixed(1)}" y="${H + 11}">${d.toLocaleDateString(undefined, { month: 'short', year: d.getMonth() === 0 ? '2-digit' : undefined })}</text>`;
  }
  TL = { start, end, w, H, size };
  const f = S.filter, from = f.since || (f.days ? Date.now() / 1000 - f.days * 86400 : 0), to = f.since ? f.until : f.days ? end : 0;
  const shade = from ? `<rect class="range" x="${Math.max(0, tx(from)).toFixed(1)}" y="0" width="${Math.max(2, tx(to) - Math.max(0, tx(from))).toFixed(1)}" height="${H}"/>` : '';
  tl.innerHTML = `<div class="tl-head"><span>Activity per ${unit}${top.length ? ':' : ''}</span>${top.map(a => `<span class="tl-key"><i style="background:${colorOf.get(a)}"></i>${esc(a)}</span>`).join('')}`
    + `${counts.size > top.length ? '<span class="tl-key"><i style="background:var(--faint)"></i>others</span>' : ''}`
    + `${f.since ? `<button class="tl-clear" title="Clear the date range">✕ ${esc(ymd(f.since))} – ${esc(ymd(f.until - 1))}</button>` : '<span class="tl-hint">Drag to pick dates</span>'}</div>`
    + `<svg width="${w}" height="${H + 13}" viewBox="0 0 ${w} ${H + 13}">${shade}${bars}<g class="ticks">${ticks}</g><line class="marker" y1="0" y2="${H}"/><rect class="drag" y="0" height="${H}" width="0"/></svg>`;
  placeTimelineMarker();
}
const tx = t => (t - TL.start) / (TL.end - TL.start) * TL.w;
const tt = x => TL.start + Math.max(0, Math.min(TL.w, x)) / TL.w * (TL.end - TL.start);
function placeTimelineMarker() {
  const m = tl.querySelector('.marker'), c = S.list[S.sel];
  if (!m || !TL) return;
  m.style.display = c && !c.wip ? '' : 'none';
  if (c && !c.wip) { const x = tx(c.time).toFixed(1); m.setAttribute('x1', x); m.setAttribute('x2', x); }
}
const fitTimeline = () => { if (TL && Math.abs(tl.clientWidth - TL.w) > 4) renderTimeline(); };
new ResizeObserver(fitTimeline).observe(tl);
addEventListener('resize', fitTimeline);  // backup for webviews that delay resize observers
// Snap to whole buckets, so a drag always covers complete days (or weeks).
const snap = (t, up) => TL.start + (up ? Math.ceil : Math.floor)((t - TL.start) / TL.size) * TL.size;
let drag = null;
tl.addEventListener('pointerdown', e => {
  const svg = e.target.closest('svg'); if (!svg || !TL) return;
  drag = { x0: e.clientX - svg.getBoundingClientRect().left, svg };
  svg.setPointerCapture(e.pointerId);
});
tl.addEventListener('pointermove', e => {
  if (!drag) return;
  const x = e.clientX - drag.svg.getBoundingClientRect().left, r = drag.svg.querySelector('.drag');
  r.setAttribute('x', Math.min(x, drag.x0)); r.setAttribute('width', Math.abs(x - drag.x0));
});
tl.addEventListener('pointerup', e => {
  if (!drag) return;
  const x = e.clientX - drag.svg.getBoundingClientRect().left, a = Math.min(x, drag.x0), b = Math.max(x, drag.x0);
  drag = null;
  let since = snap(tt(a), false), until = snap(tt(b), true);
  if (until <= since) until = since + TL.size;  // a click picks one bar
  setFilter({ since, until: Math.min(until, TL.end), days: 0 });
});
tl.addEventListener('dblclick', () => setFilter({ since: 0, until: 0 }));
tl.addEventListener('click', e => { if (e.target.closest('.tl-clear')) setFilter({ since: 0, until: 0 }); });

/* ---------- Load more history ---------- */
const moreEl = Object.assign(document.createElement('div'), { className: 'more', hidden: true });
$('rows').after(moreEl);
moreEl.onclick = async e => {
  const b = e.target.closest('[data-more]'); if (!b) return;
  S.limit = Math.min(MAX_COMMITS, +b.dataset.more === MAX_COMMITS ? MAX_COMMITS : S.limit + PAGE);
  moreEl.innerHTML = '<span>Loading…</span>';
  const top = $('scroll').scrollTop;
  try { await loadAll(true); } catch (err) { toast(err.message); }
  $('scroll').scrollTop = top;
};
const olderHint = h => S.allIndex.has(h) ? 'hidden by the filters'
  : S.hasMore ? 'older than the loaded history (Load more is at the bottom)' : 'older than the loaded history';

/* ---------- Branch highlight ---------- */
// Hovering a branch (sidebar, or a label in the graph) draws its history over
// the graph and fades everything that isn't part of it.
let hlTip = null;
function highlight(tip) {
  if (tip === hlTip) return;
  hlTip = tip;
  const svg = $('svg'), rows = $('rows');
  const on = !!tip && S.index.has(tip);
  svg.classList.toggle('hl-on', on); rows.classList.toggle('hl-on', on);
  if (!on) { hlTip = null; $('hl').innerHTML = ''; return; }
  const set = new Set(), stack = [tip];
  while (stack.length) {
    const h = stack.pop(), i = S.index.get(h);
    if (i === undefined || set.has(h)) continue;
    set.add(h); stack.push(...S.list[i].parents);
  }
  const byColor = {};
  for (const s of S.segs)
    if (set.has(s.child) && (set.has(s.parent) || !S.index.has(s.parent))) byColor[s.color] = (byColor[s.color] || '') + s.d;
  $('hl').innerHTML = Object.entries(byColor).map(([c, d]) =>
    `<path d="${d}" stroke="${COLORS[c]}" stroke-width="3.5" fill="none" stroke-linecap="round"/>`).join('');
  svg.querySelectorAll('#nodes .n').forEach(n => n.classList.toggle('on', set.has(S.list[+n.dataset.i].hash)));
  [...rows.children].forEach((r, i) => r.classList.toggle('hl', set.has(S.list[i].hash)));
}
document.addEventListener('mouseover', e => {
  const ref = e.target.closest('#side .ref[data-hash]');
  const pill = !ref && e.target.closest('.pill');
  highlight(ref ? ref.dataset.hash : pill ? pill.closest('[data-tip]')?.dataset.tip ?? null : null);
});

/* ---------- File history ---------- */
async function loadPathSet(path) { S.pathSet = new Set((await repoApi('pathlog', { path })).hashes); }
async function showFileHistory(path) {
  try { await loadPathSet(path); } catch (e) { return toast(e.message); }
  setFilter({ path });
}
const pathChip = Object.assign(document.createElement('span'), { className: 'fchip', hidden: true });
$('fCount').before(pathChip);
pathChip.onclick = e => { if (e.target.closest('button')) setFilter({ path: '' }); };
function renderPathChip() {
  const p = S.filter.path;
  pathChip.hidden = !p;
  if (p) pathChip.innerHTML = `${ICON.file}<span title="${esc(p)}">${esc(p.split('/').pop())}</span><button title="Stop following this file">×</button>`;
  syncDiffHeader();
}
// Moving between the commits that changed the followed file, with its diff open.
function stepCommit(dir) {
  for (let j = S.sel + dir; j >= 0 && j < S.list.length; j += dir)
    if (!S.list[j].wip && S.pass.has(S.list[j].hash)) return select(j, { scroll: true, user: true });
}
// After showing a commit (or the WIP row): if a file is followed and the diff is
// open, keep showing that file's diff.
function followFile() {
  const p = S.filter.path;
  if (!p || !$('diff').classList.contains('open')) return;
  for (const ctx of Object.values(S.ctxs)) {
    const k = ctx.files.findIndex(f => f.path === p);
    if (k >= 0) return openDiff(ctx, k);
  }
  S.ctx = null; S.fileIdx = -1; markActiveFile(); syncDiffHeader();
  $('dSt').className = 'st'; $('dSt').textContent = ''; $('dPath').textContent = p; $('dAd').innerHTML = '';
  $('dbody').innerHTML = `<div class="empty">This commit doesn't change ${esc(p)}.</div>`;
}

/* ---------- Divergence (compare two branches) ---------- */
// What's only on A, only on B, and the newest commit they share (where they split).
// Worked out from the loaded history, so a very old split point may be out of reach.
function computeCompare() {
  const R = S.refs, tip = n => [...R.local, ...R.remote].find(b => b.name === n)?.hash;
  const ta = tip(S.compare.a), tb = tip(S.compare.b);
  if (!ta || !tb) { S.compare = null; return; }
  const A = reachable(ta), B = reachable(tb);
  const a = new Set([...A].filter(h => !B.has(h))), b = new Set([...B].filter(h => !A.has(h)));
  const base = S.all.find(c => A.has(c.hash) && B.has(c.hash))?.hash ?? null;
  S.cmp = { a, b, base, keep: new Set([...a, ...b, ...(base ? [base] : [])]) };
}
function startCompare(a, b) {
  const R = S.refs, names = [...R.local, ...R.remote].map(r => r.name);
  if (!b) {
    b = names.find(n => n !== a && /^[^/]+\/(main|master)$/.test(n)) || names.find(n => n !== a);
    if (!b) return toast('There is no other branch to compare with');
    toast(`${a} has no upstream, comparing with ${b}`);
  }
  S.compare = { a, b }; toggleSide(false); applyFilters();
}
const cmpBtn = Object.assign(document.createElement('button'), { className: 'btn', title: 'Compare the current branch with its upstream, or any two branches' });
cmpBtn.innerHTML = ICON.compare + 'Compare';
$('fClear').before(cmpBtn);
cmpBtn.onclick = () => {
  if (S.compare) { S.compare = null; return applyFilters(); }
  const cur = S.refs.local.find(b => b.name === S.repo.branch);
  if (!cur) return toast('Not on a branch: pick one in the sidebar ↑↓ badges, or check one out');
  startCompare(cur.name, cur.upstream);
};
const cmpBar = Object.assign(document.createElement('div'), { className: 'cmpbar', hidden: true });
document.querySelector('.fbar').append(cmpBar);
function renderCompareBar() {
  cmpBtn.classList.toggle('on', !!S.compare);
  cmpBar.hidden = !S.compare;
  if (!S.compare) return;
  const R = S.refs, names = [...R.local.map(b => b.name), ...R.remote.map(b => b.name)];
  const pick = (side, cur) => `<select data-side="${side}">${names.map(n => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const { a, b, base } = S.cmp, bc = base && S.all[S.allIndex.get(base)];
  cmpBar.innerHTML = `<span class="side"><span class="key a"></span>${pick('a', S.compare.a)}<span><b>${a.size}</b> only here</span></span>
    <span class="vs">vs</span>
    <span class="side"><span class="key b"></span>${pick('b', S.compare.b)}<span><b>${b.size}</b> only here</span></span>
    <span class="split">${bc ? `split at <a data-jump="${base}">${base.slice(0, 7)}</a>, ${relTime(bc.time)}` : 'they split before the loaded history'}</span>
    <button class="btn" data-close>Close</button>`;
}
cmpBar.onchange = e => { const s = e.target.closest('[data-side]'); if (s) { S.compare[s.dataset.side] = s.value; applyFilters(); } };
cmpBar.onclick = e => {
  if (e.target.closest('[data-close]')) { S.compare = null; applyFilters(); }
  const j = e.target.closest('[data-jump]');
  if (j && S.index.has(j.dataset.jump)) select(S.index.get(j.dataset.jump), { scroll: true, center: true });
};

/* ---------- Selection & details ---------- */
$('rows').addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });  // no text selection on shift-click
$('rows').addEventListener('click', e => {
  const r = e.target.closest('.row'); if (!r) return;
  if (e.shiftKey && S.sel >= 0 && +r.dataset.i !== S.sel) compareCommits(S.sel, +r.dataset.i);
  else select(+r.dataset.i, { user: true });
});

/* ---------- Write actions: stage, unstage, commit ---------- */
// (CAN_WRITE is defined at the top: only inside Repo Radar and Loom.)
const drafts = {};  // commit message per repo, kept across refreshes and repo switches
let writing = false;
function commitBox(staged) {
  const msg = drafts[S.repoName] || '';
  const label = S.amend ? (staged ? `Amend last commit (+${staged} file${staged === 1 ? '' : 's'})` : 'Amend last commit')
    : staged ? `Commit ${staged} file${staged === 1 ? '' : 's'}` : 'Nothing staged';
  const pushed = S.amend && headPushedTo();
  return `<div class="commitbox">
      <textarea id="cmsg" rows="3" spellcheck="true" placeholder="Commit message (summary on the first line)">${esc(msg)}</textarea>
      ${pushed ? `<div class="cb-warn">The last commit is already on ${esc(pushed)}. Amending rewrites it, so you'd have to force-push.</div>` : ''}
      <div class="cb-row">${S.repo.head ? `<label class="amend"><input type="checkbox" id="camend" ${S.amend ? 'checked' : ''}> Amend last commit</label>` : ''}
        ${staged ? '<button class="fh-act" data-draft title="Write a first draft from the staged files">Draft</button>' : ''}
        <span class="cb-hint">${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'}+Enter</span>
        <button class="btn primary" id="cbtn" ${canCommit(msg, staged) ? '' : 'disabled'}>${label}</button></div>
      <div class="wip-error" id="werr" hidden></div>
    </div>`;
}
const canCommit = (msg, staged) => !!msg.trim() && (S.amend || staged > 0);
// The upstream branch that already contains HEAD, if any (amending would rewrite pushed history).
function headPushedTo() {
  const cur = S.refs.local.find(b => b.name === S.repo.branch);
  const up = cur?.upstream && S.refs.remote.find(r => r.name === cur.upstream);
  return up && reachable(up.hash).has(S.repo.head) ? up.name : null;
}
const confirmButtons = q => `<span class="confirm">${esc(q)} <button data-confirm-yes>Yes</button><button data-confirm-no>No</button></span>`;
S.confirm = null; S.amend = false;
// Runs one write, then reloads; errors (a failing hook, no git identity…) show under the box.
async function write(cmd, args, after) {
  if (writing) return;
  writing = true;
  $('details').classList.add('busy');
  const before = { head: S.repo?.head, branch: S.repo?.branch };
  try {
    const res = await api(cmd, { repo: S.repoName, ...args });
    S.writeError = null;
    await loadAll(true);
    after?.(res, before);
  } catch (e) {
    // Kept for a while so a live refresh redrawing the panel doesn't wipe it.
    S.writeError = { msg: e.message, until: Date.now() + 30000 };
    if (!showWriteError()) toast(e.message, true);
  } finally {
    writing = false;
    $('details').classList.remove('busy');
    syncBox.classList.remove('busy');  // a failed pull / push puts its button back too
    renderSync();
  }
}
// Puts the last write's error in the panel's error box, if there is one.
function showWriteError() {
  const box = $('werr'), err = S.writeError;
  if (!box || !err || Date.now() > err.until) return false;
  box.textContent = err.msg; box.hidden = false;
  return true;
}
function writeClick(e) {
  const ig = e.target.closest('[data-ignore-ask], [data-ignore], [data-ignore-cancel]');
  if (ig) {
    if (ig.dataset.ignoreAsk !== undefined) { S.ignoreAsk = ig.dataset.ignoreAsk; S.confirm = null; renderWip(); return true; }
    const path = S.ignoreAsk; S.ignoreAsk = null;
    if (ig.dataset.ignore) write('ignore', { path, kind: ig.dataset.ignore }, pattern => remember(`Ignored ${pattern}`, [{ cmd: 'unignore', args: { pattern } }]));
    else renderWip();
    return true;
  }
  if (e.target.closest('[data-draft]')) {
    const box = $('cmsg');
    if (box.value.trim()) { toast('Clear the message first: Draft won’t overwrite what you wrote'); return true; }
    box.value = draftMessage(S.status.staged);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus(); box.setSelectionRange(0, box.value.indexOf('\n') < 0 ? box.value.length : box.value.indexOf('\n'));
    return true;
  }
  const t = e.target.closest('[data-stage], [data-unstage], [data-stage-all], [data-unstage-all], #cbtn, [data-discard], [data-discard-all], [data-confirm-yes], [data-confirm-no]');
  if (!t) return false;
  // Discard asks first, right where you clicked; Yes / No answer it.
  if (t.dataset.discard !== undefined) { S.confirm = { paths: [t.dataset.discard] }; renderWip(); return true; }
  if (t.hasAttribute('data-discard-all')) { S.confirm = { all: true, paths: S.status.unstaged.map(f => f.path) }; renderWip(); return true; }
  if (t.hasAttribute('data-confirm-no')) { S.confirm = null; renderWip(); return true; }
  if (t.hasAttribute('data-confirm-yes')) {
    const { paths } = S.confirm; S.confirm = null;
    write('discard', { paths }, () => remember(`Discarded ${paths.length === 1 ? paths[0].split('/').pop() : `${paths.length} files`} (a copy is in the Trash)`));
    return true;
  }
  S.confirm = null;
  // Staging and unstaging undo each other.
  const flip = (cmd, paths, done) => write(cmd, { paths },
    () => remember(done, [{ cmd: cmd === 'stage' ? 'unstage' : 'stage', args: { paths } }]));
  const n = k => `${k.length} file${k.length === 1 ? '' : 's'}`;
  if (t.dataset.stage !== undefined) flip('stage', [t.dataset.stage], `Staged ${t.dataset.stage.split('/').pop()}`);
  else if (t.dataset.unstage !== undefined) flip('unstage', [t.dataset.unstage], `Unstaged ${t.dataset.unstage.split('/').pop()}`);
  else if (t.hasAttribute('data-stage-all')) { const p = S.status.unstaged.map(f => f.path); flip('stage', p, `Staged ${n(p)}`); }
  else if (t.hasAttribute('data-unstage-all')) { const p = S.status.staged.map(f => f.path); flip('unstage', p, `Unstaged ${n(p)}`); }
  else commitNow();
  return true;
}
// A first draft from the staged files: a subject that names them (or counts
// them, with the folder they share), and a list of the files with their
// line counts. Plain rules, no AI: it's a starting point to edit.
function draftMessage(files) {
  const VERB = { A: 'Add', '?': 'Add', M: 'Update', D: 'Remove', R: 'Rename', C: 'Copy', T: 'Change' };
  const base = p => p.split('/').pop();
  if (files.length === 1) {
    const f = files[0];
    return f.status === 'R' && f.oldPath ? `Rename ${base(f.oldPath)} to ${base(f.path)}` : `${VERB[f.status] || 'Update'} ${base(f.path)}`;
  }
  const verbs = new Set(files.map(f => VERB[f.status] || 'Update'));
  const verb = verbs.size === 1 ? [...verbs][0] : 'Update';
  const dirs = files.map(f => f.path.split('/').slice(0, -1));
  const shared = dirs.reduce((a, d) => a.slice(0, [...a, null].findIndex((x, i) => x !== d[i])), dirs[0]).join('/');
  const names = files.map(f => base(f.path));
  const subject = files.length <= 3 ? `${verb} ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    : `${verb} ${files.length} files${shared ? ` in ${shared}/` : ''}`;
  const lines = files.map(f => `- ${f.oldPath ? `${f.oldPath} → ` : ''}${f.path}${f.add != null ? ` (+${f.add} −${f.del})` : ''}`);
  return `${subject}\n\n${lines.join('\n')}`;
}
function commitNow() {
  const msg = drafts[S.repoName] || '';
  if (!canCommit(msg, S.status.staged.length)) return;
  const repo = S.repoName, amend = S.amend;
  write('make_commit', { message: msg, amend }, (hash, before) => {
    delete drafts[repo]; S.amend = false;
    undoMove(`${amend ? 'Amended' : 'Committed'} ${hash.slice(0, 7)}`, hash, before.head, true);
    const i = S.index.get(hash);
    if (i !== undefined) select(i, { scroll: true, center: true });
  });
}
$('details').addEventListener('input', e => {
  if (e.target.id !== 'cmsg') return;
  drafts[S.repoName] = e.target.value;
  S.writeError = null;
  $('cbtn').disabled = !canCommit(e.target.value, S.status.staged.length);
  $('werr').hidden = true;
});
// Amend: start from the last commit's message (unless you've already typed one).
$('details').addEventListener('change', async e => {
  if (e.target.id !== 'camend') return;
  S.amend = e.target.checked;
  const head = S.repo.head;
  if (S.amend && !(drafts[S.repoName] || '').trim()) {
    try {
      const d = S.cache.get(head) || await repoApi('commit', { sha: head });
      S.cache.set(head, d);
      drafts[S.repoName] = S.amendFill = d.message;
    } catch (err) { toast(err.message); }
  } else if (!S.amend && drafts[S.repoName] === S.amendFill) drafts[S.repoName] = '';
  renderWip();
});
$('details').addEventListener('keydown', e => {
  if (e.target.id === 'cmsg' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); commitNow(); }
});

/* ---------- Commit actions: new branch here, edit the last commit's message ---------- */
// S.form: the inline form that's open, { kind: 'branch' | 'reword', sha, value, switch }.
S.form = null; S.dropAsk = null; S.picked = new Set(); S.rowLines = [];
function commitActions(d) {
  const f = S.form?.sha === d.hash ? S.form : null;
  const isHead = d.hash === S.repo.head && S.repo.branch !== 'HEAD';
  if (f?.kind === 'branch') {
    return `<div class="inline-form"><input id="nbname" placeholder="new-branch-name" spellcheck="false" value="${esc(f.value || '')}">
      <label class="amend"><input type="checkbox" id="nbswitch" ${f.switch !== false ? 'checked' : ''}> Switch to it</label>
      <button class="btn primary" data-form-go>Create</button><button class="btn" data-form-cancel>Cancel</button>
      <div class="wip-error" id="werr" hidden></div></div>`;
  }
  if (f?.kind === 'tag') {
    return `<div class="inline-form col"><input id="nbname" placeholder="v1.2.0" spellcheck="false" value="${esc(f.value || '')}">
      <textarea id="tgmsg" rows="2" placeholder="Message (optional: makes an annotated tag)">${esc(f.message || '')}</textarea>
      <div class="cb-row"><button class="btn primary" data-form-go>Create tag</button><button class="btn" data-form-cancel>Cancel</button></div>
      <div class="wip-error" id="werr" hidden></div></div>`;
  }
  if (f?.kind === 'reword') {
    const staged = S.status.staged.length, pushed = headPushedTo();
    return `<div class="inline-form col"><textarea id="rwmsg" rows="3">${esc(f.value ?? d.message)}</textarea>
      ${staged ? `<div class="cb-warn">You have ${staged} staged file${staged === 1 ? '' : 's'}; amending here would add ${staged === 1 ? 'it' : 'them'}. Use the commit box on the uncommitted-changes row for that.</div>` : ''}
      ${pushed ? `<div class="cb-warn">This commit is already on ${esc(pushed)}. Changing it rewrites it, so you'd have to force-push.</div>` : ''}
      <div class="cb-row"><button class="btn primary" data-form-go ${staged ? 'disabled' : ''}>Save message</button><button class="btn" data-form-cancel>Cancel</button></div>
      <div class="wip-error" id="werr" hidden></div></div>`;
  }
  // On the current branch already: it can be reverted. Elsewhere: it can be copied over.
  const onBranch = S.repo.head && reachable(S.repo.head).has(d.hash), here = S.repo.branch === 'HEAD' ? 'HEAD' : S.repo.branch;
  const replay = !S.repo.head ? '' : onBranch
    ? `<button class="btn" data-replay="revert" title="Add a commit on ${esc(here)} that undoes this one">Revert</button>`
    : `<button class="btn" data-replay="cherry_pick" title="Copy this commit onto ${esc(here)}">Cherry-pick onto ${esc(here)}</button>`;
  const off = S.conflictOffer?.sha === d.hash ? S.conflictOffer : null;
  const offer = !off ? '' : `<div class="conflict-offer">
      <b>${INTEGRATE[off.cmd] ? esc(INTEGRATE[off.cmd].offer(off.branch, here)) : `${off.cmd === 'revert' ? 'Reverting' : 'Cherry-picking'} this conflicts with ${esc(here)}`}</b> in ${off.files.map(f => `<code>${esc(f)}</code>`).join(', ')}.
      Nothing was changed.
      <div class="cb-row"><button class="btn primary" data-keep-open>Do it anyway and resolve the conflicts</button><button class="btn" data-leave>Leave it</button></div></div>`;
  return `<div class="d-actions"><button class="btn" data-form="branch">New branch here</button><button class="btn" data-form="tag">New tag here</button>`
    + `${isHead ? '<button class="btn" data-form="reword">Edit message</button>' : ''}${replay}</div>${offer}`
    + '<div class="wip-error" id="werr" hidden></div>';
}
function formGo() {
  const f = S.form; if (!f) return;
  if (f.kind === 'tag') {
    const name = ($('nbname').value || '').trim(), message = $('tgmsg').value;
    if (!name) return $('nbname').focus();
    return write('create_tag', { name, at: f.sha, message }, () => {
      S.form = null; renderCommit(S.cache.get(f.sha));
      remember(`Tagged ${S.all[S.allIndex.get(f.sha)]?.subject || f.sha.slice(0, 7)} as ${name}`, [{ cmd: 'delete_tag', args: { name } }]);
    });
  }
  if (f.kind === 'branch') {
    const name = ($('nbname').value || '').trim(), sw = $('nbswitch').checked;
    if (!name) return $('nbname').focus();
    write('create_branch', { name, at: f.sha, switch: sw }, (_, before) => {
      S.form = null;
      if (sw) jumpToHead(); else renderCommit(S.cache.get(f.sha));
      // Undo: switch back first if we switched, then delete the branch (only while it's untouched).
      const del = { cmd: 'delete_branch', args: { name, at: f.sha } };
      remember(sw ? `Switched to new branch ${name}` : `Created branch ${name}`,
        sw && before.branch && before.branch !== 'HEAD' ? [{ cmd: 'checkout', args: { branch: before.branch } }, del] : sw ? null : [del]);
    });
  } else {
    const message = $('rwmsg').value;
    write('make_commit', { message, amend: true }, (hash, before) => {
      S.form = null; jumpToHead();
      undoMove(`Message updated (${hash.slice(0, 7)})`, hash, before.head, true);
    });
  }
}
$('details').addEventListener('click', e => {
  const open = e.target.closest('[data-form]');
  if (open) { S.form = { kind: open.dataset.form, sha: S.ctxs.c.sha }; renderCommit(S.cache.get(S.form.sha)); ($('nbname') || $('rwmsg'))?.focus(); return; }
  if (e.target.closest('[data-form-cancel]')) { const sha = S.form?.sha; S.form = null; return renderCommit(S.cache.get(sha)); }
  if (e.target.closest('[data-form-go]')) return formGo();
  if (e.target.closest('[data-stash-push]'))
    return write('stash_push', { message: '' }, () =>
      remember('Stashed all changes', [{ cmd: 'stash_apply', args: { pop: true }, stash: S.refs.stashList?.[0]?.hash }]));
  const replay = e.target.closest('[data-replay]');
  if (replay) return replayCommit(replay.dataset.replay, S.ctxs.c.sha, false);
  const keep = e.target.closest('[data-keep-open]');
  if (keep) {
    const off = S.conflictOffer; S.conflictOffer = null;
    return INTEGRATE[off.cmd] ? integrate(off.cmd, off.branch, true) : replayCommit(off.cmd, off.sha, true);
  }
  if (e.target.closest('[data-leave]')) { S.conflictOffer = null; return renderCommit(S.cache.get(S.ctxs.c.sha)); }
});
$('details').addEventListener('input', e => {
  if (!S.form) return;
  if (e.target.id === 'nbname' || e.target.id === 'rwmsg') S.form.value = e.target.value;
  if (e.target.id === 'tgmsg') S.form.message = e.target.value;
  if (e.target.id === 'nbswitch') S.form.switch = e.target.checked;
  S.writeError = null;
  const err = $('werr'); if (err) err.hidden = true;
});
$('details').addEventListener('keydown', e => {
  if (e.target.id === 'nbname' && e.key === 'Enter') { e.preventDefault(); formGo(); }
  if (e.target.id === 'rwmsg' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); formGo(); }
  if ((e.target.id === 'nbname' || e.target.id === 'rwmsg') && e.key === 'Escape') { const sha = S.form?.sha; S.form = null; renderCommit(S.cache.get(sha)); }
});

/* ---------- Cherry-pick / revert, and resolving their conflicts ---------- */
S.conflictOffer = null;
function replayCommit(cmd, sha, keep) {
  write(cmd, { sha, keep }, (res, before) => {
    if (res.hash) {
      jumpToHead();
      return undoMove(`${cmd === 'revert' ? 'Reverted' : 'Cherry-picked'} ${S.all[S.allIndex.get(sha)]?.subject || sha.slice(0, 7)}`, res.hash, before.head, false);
    }
    if (res.aborted) { S.conflictOffer = { cmd, sha, files: res.conflicts }; return renderCommit(S.cache.get(sha)); }
    // Kept open: go to the uncommitted-changes row, where the conflicts are.
    toast(`${res.conflicts.length} file${res.conflicts.length === 1 ? '' : 's'} to resolve`);
    const w = S.index.get('WIP');
    if (w !== undefined) select(w, { scroll: true, center: true });
  });
}
// Merge a branch into the current one; conflicts get the same offer as a
// cherry-pick, shown on the branch's newest commit.
// Merge a branch in, rebase onto one, or pull the upstream. A conflict gets
// the same offer as a cherry-pick, shown on that branch's newest commit.
const INTEGRATE = {
  merge: { args: b => ({ branch: b }), done: (b, here) => `Merged ${b} into ${here}`, offer: (b, here) => `Merging ${b} into ${here} conflicts` },
  rebase: { args: b => ({ onto: b }), done: (b, here) => `Rebased ${here} onto ${b}`, offer: (b, here) => `Rebasing ${here} onto ${b} conflicts` },
  pull: { args: () => ({}), done: (b, here) => `Pulled ${b} into ${here}`, offer: (b, here) => `Pulling ${b} into ${here} conflicts` },
};
function integrate(cmd, branch, keep) {
  write(cmd, { ...INTEGRATE[cmd].args(branch), keep }, (res, before) => {
    if (res.hash) {
      if (res.hash === before.head) return remember(`${branch} had nothing new: ${before.branch} is up to date`);
      jumpToHead();
      return undoMove(INTEGRATE[cmd].done(branch, before.branch), res.hash, before.head, false);
    }
    integrateConflict(cmd, branch, res, before);
  });
}
function integrateConflict(cmd, branch, res, before) {
  const tip = [...S.refs.local, ...S.refs.remote].find(b => b.name === branch)?.hash;
  if (res.aborted) {
    S.conflictOffer = { cmd, branch, sha: tip, files: res.conflicts };
    const i = S.index.get(tip);
    if (i !== undefined) return select(i, { scroll: true, center: true });
    return toast(`${INTEGRATE[cmd].offer(branch, before.branch)} in ${res.conflicts.join(', ')}. Nothing was changed.`, true);
  }
  // Kept open: go to the uncommitted-changes row, where the conflicts are.
  toast(`${res.conflicts.length} file${res.conflicts.length === 1 ? '' : 's'} to resolve`);
  const w = S.index.get('WIP');
  if (w !== undefined) select(w, { scroll: true, center: true });
}
function operationBanner(s) {
  const n = s.conflicted.length;
  const what = { 'cherry-pick': 'A cherry-pick', revert: 'A revert', merge: 'A merge', rebase: 'A rebase' }[s.operation] || s.operation;
  return `<div class="op-banner"><b>${what} is in progress.</b> ${n
    ? `Resolve ${n === 1 ? 'the conflicted file' : `the ${n} conflicted files`} (Open shows ${n === 1 ? 'it' : 'them'} in an editor), mark each one resolved, then continue.`
    : 'Every conflict is resolved: continue to finish it.'}
    ${CAN_WRITE ? `<div class="cb-row"><button class="btn primary" data-op-continue ${n ? 'disabled' : ''}>Continue ${esc(s.operation)}</button><button class="btn" data-op-abort>Abort</button></div>` : ''}
    <div class="wip-error" id="werr" hidden></div></div>`;
}
function conflictRow(path, i) {
  const slash = path.lastIndexOf('/');
  return `<div class="file" data-ctx="x" data-i="${i}" title="${esc(path)}"><span class="st U">U</span>`
    + `<span class="fp"><bdi><span class="dir">${esc(path.slice(0, slash + 1))}</span>${esc(path.slice(slash + 1))}</bdi></span>`
    + (CAN_WRITE ? `<button class="fact show" data-open-file="${esc(path)}" title="Open in an editor">Open</button>`
      + `<button class="fact show" data-resolved="${esc(path)}" title="Stage it: tells git this file is resolved">Mark resolved</button>` : '')
    + '</div>';
}
// Opens a file in an editor: Loom's own editor when we're inside Loom, the
// default app in Repo Radar.
function openInEditor(path) {
  if (EMBEDDED) PARENT.postMessage({ kl: 'open-file', path }, location.origin);
  else api('open_file', { repo: S.repoName, path }).catch(e => toast(String(e.message || e), true));
}
// Runs before the panel's other click handlers (capture), and stops there, so
// these buttons inside a file row don't also open its diff.
$('details').addEventListener('click', e => {
  const open = e.target.closest('[data-open-file]'), res = e.target.closest('[data-resolved]');
  const cont = e.target.closest('[data-op-continue]'), abort = e.target.closest('[data-op-abort]');
  if (!open && !res && !cont && !abort) return;
  e.stopPropagation();
  if (open) openInEditor(open.dataset.openFile);
  else if (res) write('stage', { paths: [res.dataset.resolved] }, () => toast(`${res.dataset.resolved.split('/').pop()} marked resolved`));
  else if (cont) {
    const op = S.status.operation || 'operation';
    write('continue_op', {}, (hash, before) => { jumpToHead(); undoMove(`Finished the ${op} (${hash.slice(0, 7)})`, hash, before.head, false); });
  }
  else write('abort_op', {}, () => remember(`Aborted the ${S.status.operation || 'operation'}: everything is as it was`));
}, true);
// A conflicted file as it is on disk, with each side of every conflict tinted.
async function showConflict(ctx, i) {
  const path = ctx.files[i].path;
  let text;
  try { ({ text } = await repoApi('blob', { kind: 'conflict', path })); } catch (e) { $('dbody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.ctx !== ctx || S.fileIdx !== i) return;
  S.parsed = null;
  let side = '', n = 0;
  // Marker lines are real lines of the file, so they're numbered too.
  const rows = text.replace(/\n$/, '').split('\n').map(s => {
    n++;
    if (s.startsWith('<<<<<<<')) { side = 'ours'; return { cls: 'mark', s, n, label: 'yours (this branch)' }; }
    if (s.startsWith('|||||||')) { side = 'base'; return { cls: 'mark', s, n, label: 'original' }; }
    if (s.startsWith('=======') && side) { side = 'theirs'; return { cls: 'mark', s, n, label: 'theirs (being applied)' }; }
    if (s.startsWith('>>>>>>>') && side) { side = ''; return { cls: 'mark', s, n, label: '' }; }
    return { cls: side, s, n };
  });
  const count = rows.filter(r => r.label === 'yours (this branch)').length;
  $('dbody').innerHTML = `<div class="conflict-head">${count} conflict${count === 1 ? '' : 's'} in this file. Edit it to keep what you want (and remove the marker lines), save, then mark it resolved.
      ${CAN_WRITE ? `<button class="btn" data-open-file="${esc(path)}">Open in editor</button><button class="btn" data-resolved="${esc(path)}">Mark resolved</button>` : ''}</div>
    <div class="hunk"><table class="code">${rows.map(r => `<tr class="cf ${r.cls}"><td class="ln">${r.n ?? ''}</td><td>${esc(r.s) || ' '}${r.label ? ` <span class="cf-label">${r.label}</span>` : ''}</td></tr>`).join('')}</table></div>`;
}
$('dbody').addEventListener('click', e => {
  const open = e.target.closest('[data-open-file]');
  if (open) return openInEditor(open.dataset.openFile);
  const res = e.target.closest('[data-resolved]');
  if (res) write('stage', { paths: [res.dataset.resolved] }, () => { toast('Marked resolved'); closeDiff(); });
});

/* ---------- Recent actions and undo ---------- */
// Every write is remembered per repo (in this browser), newest first. Each
// entry's `undo` is the list of backend steps that reverses it, stored as data
// so it survives reloads: e.g. move the branch back (undo_to), switch back,
// unstage. Undo works like a stack: the newest action that can be undone goes
// first. Discards have no undo step (their copy is in the Trash), and they
// don't block older entries. The backend refuses any step once the repo has
// moved on, so an undo never guesses.
const MAX_ACTIONS = 30;
const actionsKey = () => `actions:${S.reposRoot}/${S.repoName}`;
function loadActions() { try { return JSON.parse(lsGet(actionsKey())) || []; } catch { return []; } }
function saveActions(list) { lsSet(actionsKey(), JSON.stringify(list.slice(0, MAX_ACTIONS))); }
// An action whose undo was refused (the repo moved on) stays in the list but
// no longer blocks the older ones.
const nextUndo = list => list.find(a => !a.undone && !a.stale && a.undo);
function remember(label, undo = null) {
  const list = loadActions();
  list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label, time: Date.now() / 1000, undo, undone: false });
  saveActions(list);
  if (undo) showUndoBar(); else toast(label);
  renderActions();
}
function undoMove(label, from, to, soft) {
  remember(label, to ? [{ cmd: 'undo_to', args: { from, to, soft } }] : null);  // a repo's first commit has nothing to go back to
}
async function undoAction(id) {
  S.actError = null;
  const list = loadActions(), a = list.find(x => x.id === id);
  if (!a || a.undone || !a.undo || a !== nextUndo(list) || writing) return;
  writing = true;
  $('details').classList.add('busy');
  const head = S.repo.head;
  try {
    for (const step of a.undo) {
      const args = { ...step.args };
      if (step.stash) {  // stashes are found by hash: their numbers shift
        const st = S.refs.stashList?.find(x => x.hash === step.stash);
        if (!st) throw new Error('That stash isn’t there any more, so there’s nothing to undo');
        args.index = st.index;
      }
      await api(step.cmd, { repo: S.repoName, ...args });
      await loadAll(true);
    }
    a.undone = true;
    saveActions(list);
    S.writeError = null;
    toast(`Undone: ${a.label}`);
    if (S.repo.head !== head) jumpToHead();
  } catch (e) {
    a.stale = true;
    saveActions(list);
    // Shown where the Undo was clicked: in the open list, else as usual.
    if (!actPanel.hidden) S.actError = { id, msg: e.message };
    else {
      S.writeError = { msg: e.message, until: Date.now() + 30000 };
      if (!showWriteError()) toast(e.message, true);
    }
  } finally {
    writing = false;
    $('details').classList.remove('busy');
    undoBar.hidden = true;
    renderActions();
  }
}

// The bar: the newest action, for a few seconds after it happens.
const undoBar = Object.assign(document.createElement('div'), { className: 'undobar', hidden: true });
document.body.append(undoBar);
function showUndoBar() {
  const a = nextUndo(loadActions());
  if (!a) return;
  undoBar.innerHTML = `<span>${esc(a.label)}</span><button data-undo="${a.id}">Undo</button>`
    + `<button data-actions title="Everything you've done here">History</button><button data-undo-close title="Dismiss">×</button>`;
  undoBar.hidden = false;
  clearTimeout(undoBar._h);
  undoBar._h = setTimeout(() => { undoBar.hidden = true; }, 20000);
}
undoBar.addEventListener('click', e => {
  const u = e.target.closest('[data-undo]');
  if (u) undoAction(u.dataset.undo);
  if (e.target.closest('[data-actions]')) toggleActions(true);
  if (e.target.closest('[data-undo-close]')) undoBar.hidden = true;
});

// The list: a header button opens it any time.
const actBtn = Object.assign(document.createElement('button'), { className: 'btn', title: 'Recent actions in this repo, and undo', hidden: !CAN_WRITE });
$('refresh').before(actBtn);
const actPanel = Object.assign(document.createElement('div'), { className: 'actpanel', hidden: true });
document.body.append(actPanel);
function toggleActions(open = actPanel.hidden) { actPanel.hidden = !open; S.actError = null; renderActions(); }
actBtn.onclick = () => toggleActions();
function renderActions() {
  if (!CAN_WRITE || !S.repoName) return;
  const list = loadActions(), next = nextUndo(list);
  actBtn.textContent = '↶ Undo';
  actBtn.disabled = !list.length;
  if (actPanel.hidden) return;
  actPanel.innerHTML = `<div class="ap-head"><b>Recent actions</b><span class="muted">${esc(S.repoName)}</span>`
    + `${list.length ? '<button class="ap-clear" data-clear-actions>Clear</button>' : ''}<button class="ap-close" data-close-actions>×</button></div>`
    + (list.map(a => {
      const state = a.undone ? '<span class="ap-state">undone</span>'
        : a.stale ? '<span class="ap-state" title="The repo has moved on since">can’t now</span>'
        : !a.undo ? '<span class="ap-state" title="Can’t be undone from here">—</span>'
        : a === next ? `<button class="btn primary" data-undo="${a.id}">Undo</button>`
        : '<button class="btn" disabled title="Undo the newer actions first">Undo</button>';
      const err = S.actError?.id === a.id ? `<div class="ap-error">${esc(S.actError.msg)}</div>` : '';
      return `<div class="ap-row ${a.undone ? 'undone' : ''}"><span class="ap-label">${esc(a.label)}</span><span class="ap-time">${relTime(a.time)}</span>${state}</div>${err}`;
    }).join('') || '<div class="ap-empty">Nothing yet. Stage, commit, check out… and it shows up here.</div>');
}
actPanel.addEventListener('click', e => {
  const u = e.target.closest('[data-undo]');
  if (u) return undoAction(u.dataset.undo);
  if (e.target.closest('[data-clear-actions]')) { saveActions([]); renderActions(); }
  if (e.target.closest('[data-close-actions]')) toggleActions(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !actPanel.hidden) toggleActions(false); });

/* ---------- Compare any two commits (shift-click) ---------- */
// Shows everything that changed from the older commit to the newer one.
async function compareCommits(i, j) {
  const [x, y] = [S.list[i], S.list[j]];
  if (x.wip || y.wip) return toast('Uncommitted changes can’t be compared with a commit yet');
  // The list is newest first, so the higher index is the older commit.
  const [newer, older] = i < j ? [x, y] : [y, x];
  showRange(older.hash, newer.hash);
}
async function showRange(from, to) {
  S.range = { from, to };
  const rows = $('rows').children;
  [...rows].forEach((r, k) => {
    const h = S.list[k].hash;
    r.classList.toggle('sel', h === to); r.classList.toggle('sel2', h === from);
  });
  S.sel = S.index.get(to) ?? S.sel;
  $('details').innerHTML = '<div class="empty">Loading…</div>';
  let res;
  try { res = await repoApi('range', { from, to }); } catch (e) { $('details').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.range?.from !== from || S.range?.to !== to) return;
  const commit = h => S.all[S.allIndex.get(h)];
  const a = commit(from), b = commit(to);
  // Commits between them, from the loaded graph.
  const fromSet = reachable(from), toSet = reachable(to);
  const between = [...toSet].filter(h => !fromSet.has(h)).length;
  const line = toSet.has(from) ? `${between} commit${between === 1 ? '' : 's'} from the older to the newer.`
    : fromSet.has(to) ? 'Reversed: what changes going back from the newer commit to the older one.'
    : 'Not on the same line of history: this is the direct difference between them.';
  const ref = (c, h) => `<a data-jump="${h}" class="mono">${h.slice(0, 7)}</a> <span class="rs">${esc(c?.subject || '')}</span>`;
  S.ctxs = { r: { kind: 'commit', sha: to, base: from, files: res.files } };
  $('details').innerHTML = `<div class="d-pad">
      <div class="d-subj">Comparing two commits</div>
      <div class="range"><div><span class="rk from">from</span>${ref(a, from)}</div><div><span class="rk to">to</span>${ref(b, to)}</div></div>
      ${line ? `<div class="d-body">${line}</div>` : ''}
      <div class="range-actions"><button class="btn" data-swap>⇄ Swap</button>${ghLink(gh('compare', `${from}...${to}`), '↗ Compare on GitHub')}<span class="muted">Click any commit to stop comparing</span></div>
    </div>
    ${summary(res.files)}
    <div class="fh">Changed files<span class="n">${res.files.length}</span></div>
    ${res.files.map((f, k) => fileRow(f, k, 'r')).join('') || '<div class="empty">No differences</div>'}`;
  markActiveFile(); followFile();
}

async function select(i, opt = {}) {
  if (i < 0 || i >= S.list.length) return;
  const rows = $('rows').children;
  if (S.range) { S.range = null; for (const r of rows) r.classList.remove('sel', 'sel2'); }
  rows[S.sel]?.classList.remove('sel');
  S.sel = i; rows[i].classList.add('sel');
  if (opt.scroll) {
    const sc = $('scroll'), top = i * ROW;
    if (opt.center) sc.scrollTop = top - sc.clientHeight / 2;
    else if (top < sc.scrollTop || top + ROW > sc.scrollTop + sc.clientHeight) sc.scrollTop = top - sc.clientHeight / 3;
  }
  const c = S.list[i];
  // Only commits you pick yourself count as seen, not ones the app selects for you.
  if (opt.user) markSeen(c, rows[i]);
  if (!c.wip) S.confirm = null;  // an unanswered "Discard?" doesn't follow you around
  if (S.form && S.form.sha !== c.hash) S.form = null;
  placeTimelineMarker();
  if (c.wip) return renderWip();
  let d = S.cache.get(c.hash);
  if (!d) {
    $('details').innerHTML = '<div class="empty">Loading…</div>';
    try { d = await repoApi('commit', { sha: c.hash }); } catch (e) { $('details').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    S.cache.set(c.hash, d);
    if (S.list[S.sel] !== c) return;
  }
  renderCommit(d);
}

function fileRow(f, i, ctx) {
  const slash = f.path.lastIndexOf('/');
  const dir = slash >= 0 ? f.path.slice(0, slash + 1) : '', name = f.path.slice(slash + 1);
  const total = (f.add || 0) + (f.del || 0), boxes = Math.min(5, total);
  const na = total ? Math.round(boxes * (f.add || 0) / total) : 0;
  const bar = f.add == null ? `<span class="ad" style="color:var(--muted)">${f.status === '?' ? 'new' : 'bin'}</span>`
    : `<span class="ad"><span class="a">+${f.add}</span> <span class="d">−${f.del}</span><span class="bar">${'<i class="a"></i>'.repeat(na)}${'<i class="d"></i>'.repeat(boxes - na)}${'<i></i>'.repeat(5 - boxes)}</span></span>`;
  const hist = f.status === '?' ? '' : `<button class="fhist" data-hist="${esc(f.path)}" title="History of this file">${ICON.clock}</button>`;
  const asking = ctx === 'u' && S.confirm && !S.confirm.all && S.confirm.paths[0] === f.path;
  const ignoring = ctx === 'u' && f.status === '?' && S.ignoreAsk === f.path;
  const ext = /\.([A-Za-z0-9_-]+)$/.exec(name)?.[1];
  const write = !CAN_WRITE ? '' : ignoring
    ? `<span class="confirm ignore-pick">Ignore <button data-ignore="file" title="/${esc(f.path)}">this file</button>`
      + (ext ? `<button data-ignore="ext" title="*.${esc(ext)}">*.${esc(ext)}</button>` : '')
      + (dir ? `<button data-ignore="dir" title="/${esc(dir)}">${esc(dir)}</button>` : '')
      + '<button data-ignore-cancel>Cancel</button></span>'
    : asking ? confirmButtons(f.status === '?' ? 'Move to Trash?' : 'Discard changes?')
    : ctx === 'u' ? (f.status === '?' ? `<button class="fact" data-ignore-ask="${esc(f.path)}" title="Add it to .gitignore">Ignore</button>` : '')
      + `<button class="fact danger" data-discard="${esc(f.path)}" title="${f.status === '?' ? 'Move this new file to the Trash' : 'Throw away these changes'}">Discard</button>`
      + `<button class="fact" data-stage="${esc(f.path)}" title="Stage this file">Stage</button>`
    : ctx === 's' ? `<button class="fact" data-unstage="${esc(f.path)}" title="Unstage this file">Unstage</button>` : '';
  return `<div class="file ${f.path === S.filter.path ? 'match' : ''}" data-ctx="${ctx}" data-i="${i}" title="${esc(f.oldPath ? f.oldPath + ' → ' + f.path : f.path)}">`
    + `<span class="st ${f.status}">${f.status === '?' ? '+' : f.status}</span>`
    + `<span class="fp"><bdi><span class="dir">${esc(dir)}</span>${esc(name)}</bdi></span>${f.status === 'D' && f.add == null ? '' : bar}${hist}${write}</div>`;
}
function summary(files) {
  const n = k => files.filter(f => k.includes(f.status)).length;
  const a = files.reduce((s, f) => s + (f.add || 0), 0), d = files.reduce((s, f) => s + (f.del || 0), 0);
  const bits = [['M', 'modified'], ['A?', 'added'], ['D', 'deleted'], ['RC', 'renamed']]
    .filter(([k]) => n(k)).map(([k, w]) => `<span class="sum-item"><span class="st ${k[0]}">${k[0] === '?' ? '+' : k[0]}</span> <b>${n(k)}</b> ${w}</span>`);
  return `<div class="d-sum">${bits.join('')}<span class="ad" style="margin-left:auto"><span class="a">+${a}</span> <span class="d">−${d}</span></span></div>`;
}

function renderCommit(d) {
  const [subj, ...rest] = d.message.split('\n');
  const body = rest.join('\n').trim();
  S.ctxs = { c: { kind: 'commit', sha: d.hash, base: d.base, files: d.files } };
  $('details').innerHTML = `<div class="d-pad">
      <div class="d-sha">commit ${d.hash.slice(0, 10)} <button data-copy="${d.hash}">copy SHA</button>${ghLink(gh('commit', d.hash))}</div>
      <div class="d-subj">${esc(subj)}</div>${body ? `<div class="d-body">${esc(body)}</div>` : ''}
      <div class="d-author"><div class="av" style="background:${hashColor(d.email)}">${esc(initials(d.author))}</div>
        <div><div>${esc(d.author)} <a class="flink" data-author="${esc(d.author)}" title="Show only this author's commits">filter</a></div><div class="when">authored ${relTime(d.time)} · ${fullTime(d.time)}</div></div></div>
      ${d.parents.length ? `<div class="d-parents">parent${d.parents.length > 1 ? 's' : ''}:${d.parents.map(p => `<a data-jump="${p}">${p.slice(0, 7)}</a>`).join('')}</div>` : ''}
      ${ciLine(d.hash)}
      ${CAN_WRITE ? commitActions(d) : ''}
      <div class="d-tip">Shift-click another commit to compare the two.</div>
    </div>
    ${d.parents.length > 1 ? '<div class="d-note">Merge commit — showing changes compared to the first parent.</div>' : ''}
    ${summary(d.files)}
    <div class="fh">Changed files<span class="n">${d.files.length}</span></div>
    ${d.files.map((f, i) => fileRow(f, i, 'c')).join('') || '<div class="empty">No file changes</div>'}`;
  showWriteError();
  markActiveFile(); followFile();
}

function renderWip() {
  const s = S.status;
  s.conflicted ||= [];  // older servers don't send these
  S.ctxs = { u: { kind: 'unstaged', files: s.unstaged }, s: { kind: 'staged', files: s.staged },
    x: { kind: 'conflict', files: s.conflicted.map(path => ({ status: 'U', path })) } };
  const all = s.unstaged.concat(s.staged);
  // Keep the commit message (and the caret) across the re-renders a live refresh causes.
  const typing = document.activeElement?.id === 'cmsg' && [document.activeElement.selectionStart, document.activeElement.selectionEnd];
  const all_ = (label, attr, n, cls = '') => CAN_WRITE && n ? `<button class="fh-act ${cls}" ${attr}>${label}</button>` : '';
  $('details').innerHTML = `<div class="d-pad"><div class="d-subj">Uncommitted changes</div>
      <div class="d-body">On branch <b>${esc(S.repo.branch)}</b>. Click a file to see what changed.</div>
      ${CAN_WRITE && !s.operation ? '<div class="d-actions"><button class="btn" data-stash-push title="Put every change (new files too) aside, leaving a clean working tree">Stash all changes</button></div>' : ''}</div>
    ${s.operation ? operationBanner(s) : ''}
    ${s.conflicted.length ? `<div class="fh conflicts">Conflicts<span class="n">${s.conflicted.length}</span></div>`
      + s.conflicted.map((p, i) => conflictRow(p, i)).join('') : ''}
    ${all.length ? summary(all) : ''}
    <div class="fh">Unstaged files<span class="n">${s.unstaged.length}</span>${S.confirm?.all ? confirmButtons(`Discard all ${s.unstaged.length} file${s.unstaged.length === 1 ? '' : 's'}?`)
      : all_('Discard all', 'data-discard-all', s.unstaged.length, 'danger') + all_('Stage all', 'data-stage-all', s.unstaged.length)}</div>
    ${S.confirm?.all ? '<div class="confirm-note">New files go to the Trash, and a copy of each changed file goes there too.</div>' : ''}
    ${s.unstaged.map((f, i) => fileRow(f, i, 'u')).join('') || '<div class="subhead">Nothing unstaged</div>'}
    <div class="fh">Staged files<span class="n">${s.staged.length}</span>${all_('Unstage all', 'data-unstage-all', s.staged.length)}</div>
    ${s.staged.map((f, i) => fileRow(f, i, 's')).join('') || '<div class="subhead">Nothing staged</div>'}
    ${CAN_WRITE && !s.operation ? commitBox(s.staged.length) : ''}`;
  if (typing) { const t = $('cmsg'); t.focus(); t.setSelectionRange(...typing); }
  showWriteError();
  markActiveFile(); followFile();
}

$('details').addEventListener('click', e => {
  if (CAN_WRITE && writeClick(e)) return;
  if (e.target.closest('[data-swap]') && S.range) return showRange(S.range.to, S.range.from);
  const hb = e.target.closest('[data-hist]');
  if (hb) return showFileHistory(hb.dataset.hist);
  const f = e.target.closest('.file');
  if (f) return openDiff(S.ctxs[f.dataset.ctx], +f.dataset.i);
  const fa = e.target.closest('[data-author]');
  if (fa) return setFilter({ author: fa.dataset.author });
  const j = e.target.closest('[data-jump]');
  if (j) { const i = S.index.get(j.dataset.jump); i === undefined ? toast('That commit is ' + olderHint(j.dataset.jump)) : select(i, { scroll: true, center: true }); }
  const cp = e.target.closest('[data-copy]');
  if (cp) navigator.clipboard.writeText(cp.dataset.copy).then(() => toast('SHA copied'), () => toast('Copy failed'));
});
function markActiveFile() {
  document.querySelectorAll('.file').forEach(el => el.classList.toggle('active',
    $('diff').classList.contains('open') && S.ctxs?.[el.dataset.ctx] === S.ctx && +el.dataset.i === S.fileIdx));
}

/* ---------- Diff ---------- */
function parseDiff(text) {
  const hunks = []; let h = null, o = 0, n = 0, binary = false;
  for (const l of text.split('\n')) {
    if (l.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(l);
      if (!m) continue;
      o = +m[1]; n = +m[3];
      h = { head: l.slice(0, l.indexOf('@@', 2) + 2), ctx: m[5], lines: [],
        oStart: o, oLen: m[2] === undefined ? 1 : +m[2], nStart: n, nLen: m[4] === undefined ? 1 : +m[4] };
      hunks.push(h); continue;
    }
    if (!h) { if (l.startsWith('Binary files')) binary = true; continue; }
    const t = l[0], s = l.slice(1);
    if (t === '+') h.lines.push({ t: 'add', s, n: n++ });
    else if (t === '-') h.lines.push({ t: 'del', s, o: o++ });
    else if (t === ' ') h.lines.push({ t: 'ctx', s, o: o++, n: n++ });
    else if (t === '\\') h.lines.push({ t: 'meta', s: l.slice(2) });
  }
  // word-level highlight for paired -/+ runs
  for (const hk of hunks) {
    const L = hk.lines;
    for (let i = 0; i < L.length;) {
      if (L[i].t !== 'del') { i++; continue; }
      let j = i; while (j < L.length && L[j].t === 'del') j++;
      let k = j; while (k < L.length && L[k].t === 'add') k++;
      for (let p = 0; p < Math.min(j - i, k - j); p++) inline(L[i + p], L[j + p]);
      i = k;
    }
  }
  for (const hk of hunks) hk.lines.forEach((l, k) => { l.k = k; l.hk = hk; });
  return { hunks, binary };
}
function inline(a, b) {
  const x = a.s, y = b.s; let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  const changed = Math.max(x.length, y.length) - p - s;
  if (changed <= 0 || changed > Math.max(x.length, y.length) * 0.7) return;
  a.hl = [p, x.length - s]; b.hl = [p, y.length - s];
}
// A line's HTML: syntax tokens (l.tk) as spans, with the word-level change (l.hl) as one <mark>.
function code(l) {
  const s = l.s;
  if (!s) return ' ';
  const tk = l.tk || [], [ma, mb] = l.hl && l.hl[1] > l.hl[0] ? l.hl : [-1, -1];
  const cuts = new Set([0, s.length]);
  for (const [a, b] of tk) { cuts.add(a); cuts.add(b); }
  if (ma >= 0) { cuts.add(ma); cuts.add(mb); }
  const pts = [...cuts].sort((x, y) => x - y);
  let out = '', t = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    if (a === ma) out += '<mark>';
    while (t < tk.length && tk[t][1] <= a) t++;
    const cls = t < tk.length && tk[t][0] <= a ? tk[t][2] : null;
    const piece = esc(s.slice(a, b));
    out += cls ? `<span class="tk-${cls}">${piece}</span>` : piece;
    if (b === mb) out += '</mark>';
  }
  return out;
}

/* ---------- Syntax colouring ---------- */
// A small tokenizer: keywords, strings, comments, numbers, function calls and
// types for common languages. Block comments and multi-line strings carry over
// between lines (separately for the old and new side). It starts fresh at each
// block of the diff, so a hunk that begins inside a long comment can be off.
const words = s => new Set(s.split(' '));
const C_KW = 'abstract auto break case catch char class const continue default delete do double else enum explicit extends extern final finally float for friend fun func goto guard if implements import in inline instanceof int interface internal is let long namespace new open operator override package private protected public return sealed short signed sizeof static struct super switch template this throw throws try typedef typename union unsigned using val var virtual void volatile when where while yield async await data init deinit protocol extension object bool string';
const LANGS = {
  js: { line: ['//'], block: [['/*', '*/']], str: '"\'', ml: ['`'], types: true, deco: '@',
    kw: words('as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield declare namespace abstract'),
    consts: words('true false null undefined NaN Infinity') },
  py: { line: ['#'], str: '"\'', ml: ['"""', "'''"], types: true, deco: '@',
    kw: words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield'),
    consts: words('True False None self cls') },
  rs: { line: ['//'], block: [['/*', '*/']], str: '"', types: true, deco: '#',
    kw: words('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while'),
    consts: words('true false self Self None Some Ok Err') },
  go: { line: ['//'], block: [['/*', '*/']], str: '"\'', ml: ['`'], types: true,
    kw: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
    consts: words('true false nil iota') },
  c: { line: ['//'], block: [['/*', '*/']], str: '"\'', ml: ['"""'], types: true, deco: '@', kw: words(C_KW),
    consts: words('true false null nil NULL nullptr None self Self') },
  rb: { line: ['#'], str: '"\'', types: true,
    kw: words('alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return super then undef unless until when while yield require require_relative attr_reader attr_writer attr_accessor private protected public'),
    consts: words('true false nil self') },
  sh: { line: ['#'], str: '"\'', vars: true,
    kw: words('if then else elif fi for while until do done case esac in function return local export source alias echo exit set unset readonly shift cd'),
    consts: words('true false') },
  sql: { line: ['--'], block: [['/*', '*/']], str: '\'"', ci: true,
    kw: words('select from where insert into values update set delete create table index view drop alter add column join left right inner outer full cross on and or not null is as group by order having limit offset union all distinct primary key foreign references default case when then else end with returning exists in like between asc desc if begin commit rollback'),
    consts: words('true false null') },
  css: { block: [['/*', '*/']], str: '"\'', props: true, hex: true, deco: '@', word: /[A-Za-z_-][\w-]*/y,
    kw: words('important inherit initial unset auto none'), consts: words('') },
  json: { str: '"', keyStr: true, kw: words(''), consts: words('true false null') },
  yaml: { line: ['#'], str: '"\'', yamlKey: true, kw: words(''), consts: words('true false null yes no on off ~') },
  markup: { fn: markupTok }, md: { fn: mdTok },
};
const LANG_BY_EXT = { js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', py: 'py', pyi: 'py', rs: 'rs', go: 'go',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', cs: 'c', java: 'c', kt: 'c', kts: 'c', swift: 'c', dart: 'c', scala: 'c', m: 'c',
  php: 'c', rb: 'rb', sh: 'sh', bash: 'sh', zsh: 'sh', ps1: 'sh', fish: 'sh', sql: 'sql', css: 'css', scss: 'css', less: 'css',
  json: 'json', jsonc: 'js', yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'sh', html: 'markup', htm: 'markup',
  xml: 'markup', svg: 'markup', vue: 'markup', svelte: 'markup', xaml: 'markup', plist: 'markup', md: 'md', markdown: 'md' };
function langFor(path) {
  const name = path.split('/').pop(), ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (/^(Makefile|Dockerfile|Procfile|\.bashrc|\.zshrc|\.profile)$/.test(name) || /^\.env/.test(name)) return LANGS.sh;
  return LANGS[LANG_BY_EXT[ext]] || null;
}

const RE = { num: /(0[xob][\da-f_]+|\d[\d_]*(\.\d[\d_]*)?(e[+-]?\d+)?)[a-z]*/iy, word: /[A-Za-z_$][\w$]*[?!]?/y,
  deco: /[@#]!?\[?[\w.:]+/y, svar: /\$(\{[^}]*\}|\w+|[@#?$!*0-9])/y, hex: /#[\da-f]{3,8}\b/iy, yamlKey: /(\s*-?\s*)([\w."'\/-]+)(?=\s*[:=](\s|$))/y };
const at = (re, s, i) => { re.lastIndex = i; const m = re.exec(s); return m && m.index === i ? m : null; };

// Returns [tokens, state]: tokens are [start, end, class]; state is null or the
// end marker of a comment / string still open at the end of the line.
function tokenize(s, g, st) {
  if (g.fn) return g.fn(s, st);
  const t = [];
  let i = 0;
  if (st) {
    const e = s.indexOf(st.end);
    if (e < 0) return [[[0, s.length, st.cls]], st];
    t.push([0, e + st.end.length, st.cls]); i = e + st.end.length;
  }
  if (g.yamlKey && i === 0) {
    const m = at(RE.yamlKey, s, 0);
    if (m) { t.push([m[1].length, m[0].length, 'key']); i = m[0].length; }
  }
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (g.line && g.line.some(c => s.startsWith(c, i))) { t.push([i, s.length, 'com']); break; }
    const b = g.block && g.block.find(([o]) => s.startsWith(o, i));
    if (b) {
      const e = s.indexOf(b[1], i + b[0].length);
      if (e < 0) { t.push([i, s.length, 'com']); return [t, { end: b[1], cls: 'com' }]; }
      t.push([i, e + b[1].length, 'com']); i = e + b[1].length; continue;
    }
    const ml = g.ml && g.ml.find(q => s.startsWith(q, i));
    if (ml) {
      let e = i + ml.length;
      while ((e = s.indexOf(ml, e)) >= 0 && s[e - 1] === '\\') e++;
      if (e < 0) { t.push([i, s.length, 'str']); return [t, { end: ml, cls: 'str' }]; }
      t.push([i, e + ml.length, 'str']); i = e + ml.length; continue;
    }
    if (g.str && g.str.includes(ch)) {
      let j = i + 1;
      while (j < s.length && s[j] !== ch) j += s[j] === '\\' ? 2 : 1;
      const end = Math.min(j + 1, s.length);
      t.push([i, end, g.keyStr && /^\s*:/.test(s.slice(end)) ? 'key' : 'str']); i = end; continue;
    }
    let m;
    if (/\d/.test(ch) && !/[\w$]/.test(s[i - 1] || '') && (m = at(RE.num, s, i))) { t.push([i, i + m[0].length, 'num']); i += m[0].length; continue; }
    if (g.hex && ch === '#' && (m = at(RE.hex, s, i))) { t.push([i, i + m[0].length, 'num']); i += m[0].length; continue; }
    if (g.deco && ch === g.deco && (m = at(RE.deco, s, i)) && m[0].length > 1) { t.push([i, i + m[0].length, 'deco']); i += m[0].length; continue; }
    if (g.vars && ch === '$' && (m = at(RE.svar, s, i))) { t.push([i, i + m[0].length, 'var']); i += m[0].length; continue; }
    if ((m = at(g.word || RE.word, s, i))) {
      const w = m[0], key = g.ci ? w.toLowerCase() : w, after = s.slice(i + w.length);
      const cls = g.kw.has(key) ? 'kw' : g.consts?.has(key) ? 'const'
        : g.props && /^\s*:\s/.test(after) ? 'key'  // "color: red", not "a:hover"
        : /^\s*\(/.test(after) ? 'fn'
        : g.types && /^[A-Z][a-z0-9]/.test(w) ? 'type' : null;
      if (cls) t.push([i, i + w.length, cls]);
      i += w.length; continue;
    }
    i++;
  }
  return [t, null];
}
function markupTok(s, st) {
  const t = [];
  let i = 0;
  if (st) {
    const e = s.indexOf('-->');
    if (e < 0) return [[[0, s.length, 'com']], st];
    t.push([0, e + 3, 'com']); i = e + 3;
  }
  // No lookbehind: older WebKit (Repo Radar and Loom on older macOS) can't parse it.
  const re = /<!--|<\/?[\w:.-]+|\/?>|[\w:.-]+(?==)|=\s*("[^"]*"|'[^']*')/g;
  re.lastIndex = i;
  for (let m; (m = re.exec(s));) {
    const x = m[0], a = m.index;
    if (x === '<!--') {
      const e = s.indexOf('-->', a + 4);
      if (e < 0) { t.push([a, s.length, 'com']); return [t, {}]; }
      t.push([a, e + 3, 'com']); re.lastIndex = e + 3; continue;
    }
    if (x[0] === '=') { const q = a + x.length - m[1].length; t.push([q, q + m[1].length, 'str']); continue; }
    t.push([a, a + x.length, x[0] === '<' || x.endsWith('>') ? 'tag' : 'attr']);
  }
  return [t, null];
}
function mdTok(s, st) {
  if (/^\s*(```|~~~)/.test(s)) return [[[0, s.length, 'com']], st ? null : { fence: true }];
  if (st) return [[[0, s.length, 'str']], st];
  if (/^#{1,6}\s/.test(s)) return [[[0, s.length, 'head']], null];
  const t = [], re = /`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|^\s*([-*+]|\d+\.)\s/g;
  for (let m; (m = re.exec(s));) {
    const x = m[0];
    t.push([m.index, m.index + x.length, x[0] === '`' ? 'str' : x.startsWith('**') ? 'kw' : x[0] === '[' ? 'fn' : 'num']);
  }
  return [t, null];
}
// Tokens for every line of a block, tracking the old and new side separately.
function colourBlock(lines, g) {
  let so = null, sn = null;
  for (const l of lines) {
    if (l.t === 'meta') continue;
    if (l.t === 'del') [l.tk, so] = tokenize(l.s, g, so);
    else if (l.t === 'add') [l.tk, sn] = tokenize(l.s, g, sn);
    else { [l.tk, sn] = tokenize(l.s, g, sn); so = tokenize(l.s, g, so)[1]; }
  }
}
const sign = { add: '+', del: '−', ctx: ' ', meta: '' };

function renderHunk(h) {
  const pickable = !!hunkSide();
  return `<table class="code ${pickable ? 'pickable' : ''}">${h.lines.map(l => {
    const pick = pickable && l.hk && (l.t === 'add' || l.t === 'del');
    const attr = pick ? ` data-ln="${S.rowLines.push(l) - 1}"` : '';
    return `<tr class="${l.t}${pick && S.picked.has(l) ? ' picked' : ''}"${attr}><td class="ln">${l.o ?? ''}</td><td class="ln">${l.n ?? ''}</td><td class="sg">${sign[l.t]}</td><td>${l.t === 'meta' ? esc(l.s) : code(l)}</td></tr>`;
  }).join('')}</table>`;
}
function renderSplit(h) {
  const rows = [], L = h.lines;
  const side = (l, which) => !l ? `<td class="ln nil"></td><td class="sg nil"></td><td class="nil ${which}"></td>`
    : `<td class="ln ${l.t}">${which === 'sp' ? l.n : l.o}</td><td class="sg ${l.t}">${sign[l.t]}</td><td class="${l.t} ${which}">${code(l)}</td>`;
  for (let i = 0; i < L.length;) {
    const l = L[i];
    if (l.t === 'meta') { rows.push(`<tr class="meta"><td colspan="6">${esc(l.s)}</td></tr>`); i++; continue; }
    if (l.t === 'ctx') {
      rows.push(`<tr><td class="ln">${l.o}</td><td class="sg"></td><td>${code(l)}</td><td class="ln sp">${l.n}</td><td class="sg"></td><td>${code(l)}</td></tr>`);
      i++; continue;
    }
    const dels = [], adds = [];
    while (i < L.length && L[i].t === 'del') dels.push(L[i++]);
    while (i < L.length && L[i].t === 'add') adds.push(L[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++)
      rows.push(`<tr>${side(dels[k], '')}${side(adds[k], 'sp').replace('class="ln', 'class="ln sp')}</tr>`);
  }
  return `<table class="code"><colgroup><col style="width:52px"><col style="width:18px"><col><col style="width:52px"><col style="width:18px"><col></colgroup>${rows.join('')}</table>`;
}

const dHist = Object.assign(document.createElement('button'), { className: 'btn', title: 'Show only the commits that changed this file' });
dHist.innerHTML = ICON.clock + 'History';
dHist.onclick = () => S.ctx && showFileHistory(S.ctx.files[S.fileIdx].path);
const dNewer = Object.assign(document.createElement('button'), { className: 'btn', textContent: '← Newer', title: 'Newer commit that changed this file (k)' });
const dOlder = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Older →', title: 'Older commit that changed this file (j)' });
dNewer.onclick = () => stepCommit(-1); dOlder.onclick = () => stepCommit(1);
const dVs = Object.assign(document.createElement('select'), { className: 'dvs', title: 'Compare with an earlier version of this file' });
dVs.onchange = () => { S.vsBase = dVs.value; openDiff(S.ctx, S.fileIdx); };
// Earlier commits that changed the followed file, newest first (up to 200).
function vsChoices(ctx, f) {
  if (ctx.kind !== 'commit' || !S.filter.path || f.path !== S.filter.path) return null;
  const at = S.allIndex.get(ctx.sha);
  if (at === undefined) return null;
  return S.all.slice(at + 1).filter(c => !c.wip && S.pathSet.has(c.hash)).slice(0, 200);
}
function renderVs(list) {
  dVs.hidden = !list || !list.length;
  if (dVs.hidden) return;
  dVs.innerHTML = '<option value="">vs its parent</option>' + list.map(c =>
    `<option value="${c.hash}" ${c.hash === S.vsBase ? 'selected' : ''}>vs ${c.hash.slice(0, 7)} · ${esc(c.subject.slice(0, 50))} · ${relTime(c.time)}</option>`).join('');
}
const dBlame = Object.assign(document.createElement('button'), { className: 'btn', title: 'Who last changed each line' });
dBlame.onclick = () => { S.blameOn = !S.blameOn; if (S.ctx) openDiff(S.ctx, S.fileIdx); };
const dGh = Object.assign(document.createElement('span'), { className: 'dgh' });
$('dAd').after(dHist, dBlame, dNewer, dOlder, dVs, dGh);
new ResizeObserver(([e]) => $('center').style.setProperty('--fbar-h', e.target.offsetHeight + 'px'))
  .observe(document.querySelector('.fbar'));
function syncDiffHeader() {
  const following = !!S.filter.path, f = S.ctx?.files[S.fileIdx];
  document.querySelector('.dh .hint').textContent = following ? 'j / k older / newer · Esc close'
    : hunkSide() && S.mode !== 'split' ? 'Click +/− lines to stage just those · Esc close' : '[ ] prev/next file · Esc close';
  dHist.hidden = following || !f || f.status === '?';
  // The file on GitHub: as of this commit, or the last committed version for uncommitted changes.
  const at = S.ctx?.kind === 'commit' ? S.ctx.sha : S.repo?.head;
  dGh.innerHTML = f && f.status !== '?' && f.status !== 'D' && at ? ghLink(gh('blob', at, ghPath(f.path)), '↗ GitHub', 'This file on GitHub') : '';
  dBlame.hidden = !blameable(f);
  dBlame.textContent = S.blameOn && blameable(f) ? 'Diff' : 'Blame';
  document.querySelector('.dh .seg').hidden = S.blameOn && blameable(f);  // Hunk / Split mean nothing in blame
  dNewer.hidden = dOlder.hidden = !following;
  $('dPrev').hidden = $('dNext').hidden = following;
}

async function openDiff(ctx, i) {
  if (!ctx || i < 0 || i >= ctx.files.length) return;
  S.ctx = ctx; S.fileIdx = i;
  const f = ctx.files[i];
  $('diff').classList.add('open'); markActiveFile();
  $('dSt').className = 'st ' + f.status; $('dSt').textContent = f.status === '?' ? '+' : f.status;
  $('dPath').textContent = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
  $('dAd').innerHTML = f.add == null ? '' : `<span class="a">+${f.add}</span> <span class="d">−${f.del}</span>`;
  $('dPrev').disabled = i === 0; $('dNext').disabled = i === ctx.files.length - 1;
  // A followed file can be compared with any earlier version of itself
  // (the "vs" picker); otherwise a commit is shown against its parent.
  if (S.vsFor !== ctx.sha) { S.vsFor = ctx.sha; S.vsBase = ''; }
  const vs = vsChoices(ctx, f);
  S.diffBase = vs && S.vsBase ? S.vsBase : ctx.base;
  renderVs(vs);
  if (vs && S.vsBase) $('dAd').innerHTML = '';  // the counts are for the parent diff
  syncDiffHeader();
  $('dbody').innerHTML = '<div class="empty">Loading…</div>';
  if (ctx.kind === 'conflict') return showConflict(ctx, i);
  if (S.blameOn && blameable(f)) return showBlame(ctx, i);
  const args = { path: f.path, kind: f.status === '?' ? 'untracked' : ctx.kind, oldPath: f.oldPath };
  if (ctx.kind === 'commit') Object.assign(args, { sha: ctx.sha, base: S.diffBase });
  let res;
  try { res = await repoApi('diff', args); } catch (e) { $('dbody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.ctx !== ctx || S.fileIdx !== i) return;
  S.parsed = parseDiff(res.diff); S.old = null; S.expand = {}; S.img = null; S.picked = new Set(); S.hunkAsk = null; drawDiff(); $('dbody').scrollTop = 0;
  if (IMAGE_EXT.test(f.path)) loadImages(ctx, i);
  if (S.parsed.hunks.length && !S.parsed.binary) loadOld(ctx, i);
}
function drawDiff() {
  const { hunks, binary } = S.parsed;
  document.querySelectorAll('.dh .seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
  const img = S.img ? imageView() : '';
  if (binary) return $('dbody').innerHTML = img || '<div class="empty">Binary file — no text diff to show.</div>';
  if (!hunks.length) return $('dbody').innerHTML = img || '<div class="empty">No content changes (rename or mode change only).</div>';
  let budget = 6000, out = img;
  S.rowLines = [];
  const lang = S.ctx && langFor(S.ctx.files[S.fileIdx].path);
  for (const b of blocks(hunks)) {
    if (b.gap) { out += gapRow(b); continue; }
    if (budget <= 0) { out += '<div class="empty">Diff truncated — file is very large.</div>'; break; }
    budget -= b.lines.length;
    if (lang) colourBlock(b.lines, lang);
    out += `<div class="hunk"><div class="hh"><span>${esc(b.head)} <b>${esc(b.ctx)}</b></span>${hunkButton(b)}</div>${S.mode === 'split' ? renderSplit(b) : renderHunk(b)}</div>`;
  }
  $('dbody').innerHTML = out;
}

/* ---------- Image diffs ---------- */
// Before / after for changed images, side by side or overlaid with a slider.
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
async function loadImages(ctx, i) {
  const f = ctx.files[i], kind = f.status === '?' ? 'untracked' : ctx.kind;
  const get = side => repoApi('image', { kind: side === 'old' ? ctx.kind : kind, side,
    path: side === 'old' ? f.oldPath || f.path : f.path, sha: ctx.sha, base: S.diffBase }).catch(() => null);
  const [before, after] = await Promise.all([
    ['A', '?'].includes(f.status) ? null : get('old'),
    f.status === 'D' ? null : get('new'),
  ]);
  if (S.ctx !== ctx || S.fileIdx !== i || (!before && !after)) return;
  S.img = { before, after };
  drawDiff();
}
function imageView() {
  const { before, after } = S.img, mode = lsGet('imgmode') || 'side';
  const size = im => { const n = Math.round(im.data.length * 3 / 4); return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`; };
  const fig = (im, label, cls) => `<figure class="${cls}"><figcaption><b>${label}</b> <span class="dim-${cls}"></span> · ${size(im)}</figcaption>`
    + `<div class="checker"><img data-side="${cls}" alt="${label}" src="data:${im.mime};base64,${im.data}"></div></figure>`;
  const both = before && after;
  const tabs = both ? `<div class="seg imgmode"><button class="btn ${mode === 'side' ? 'on' : ''}" data-imgmode="side">Side by side</button><button class="btn ${mode === 'overlay' ? 'on' : ''}" data-imgmode="overlay">Overlay</button></div>` : '';
  if (both && mode === 'overlay') {
    return `<div class="imgdiff">${tabs}<div class="overlay"><div class="checker stack">`
      + `<img src="data:${before.mime};base64,${before.data}" alt="Before"><img class="top" src="data:${after.mime};base64,${after.data}" alt="After" style="opacity:.5"></div>`
      + `<label class="slider"><span>Before</span><input type="range" min="0" max="100" value="50"><span>After</span></label></div></div>`;
  }
  return `<div class="imgdiff">${tabs}<div class="pair">${before ? fig(before, 'Before', 'before') : ''}${after ? fig(after, 'After', 'after') : ''}</div></div>`;
}
$('dbody').addEventListener('click', e => {
  const m = e.target.closest('[data-imgmode]');
  if (m) { lsSet('imgmode', m.dataset.imgmode); drawDiff(); }
});
$('dbody').addEventListener('input', e => {
  if (e.target.matches('.slider input')) $('dbody').querySelector('.stack .top').style.opacity = e.target.value / 100;
});
// Image sizes appear once the browser has decoded them.
$('dbody').addEventListener('load', e => {
  const im = e.target;
  if (im.tagName === 'IMG' && im.dataset.side) {
    const d = $('dbody').querySelector('.dim-' + im.dataset.side);
    if (d) d.textContent = `${im.naturalWidth} × ${im.naturalHeight}`;
  }
}, true);

/* ---------- Stage / unstage single hunks (Repo Radar and Loom) ---------- */
// Only for modified files: added, deleted and renamed files are staged whole.
function hunkSide() {
  const f = S.ctx?.files[S.fileIdx];
  return CAN_WRITE && f?.status === 'M' && ['unstaged', 'staged'].includes(S.ctx.kind) ? S.ctx.kind : null;
}
function hunkButton(b) {
  const side = hunkSide(), n = b.heads?.length || 0;
  if (!side || !n) return '';
  const verb = side === 'unstaged' ? 'Stage' : 'Unstage', heads = esc(JSON.stringify(b.heads));
  const picked = [...S.picked].filter(l => b.heads.includes(l.hk.head)).length;
  const what = picked ? `${picked} line${picked === 1 ? '' : 's'}` : n > 1 ? `${n} hunks` : 'hunk';
  // Discarding (unstaged side only) asks first, in the header itself.
  if (S.hunkAsk === b.heads.join()) {
    return `<span class="confirm">Discard ${what}? A copy of the file goes to the Trash. <button data-confirm-discard="${heads}">Yes</button><button data-confirm-keep>No</button></span>`;
  }
  const discard = side === 'unstaged' ? `<button class="hunk-act danger" data-discard-ask="${heads}">Discard ${what}</button>` : '';
  if (picked) {
    return `<button class="hunk-act" data-clear-picks title="Forget the picked lines">Clear</button>${discard}`
      + `<button class="hunk-act primary" data-pick-lines="${heads}">${verb} ${what}</button>`;
  }
  return `${discard}<button class="hunk-act" data-hunks="${heads}">${verb} ${what}</button>`;
}
S.hunkAsk = null;
// The picked lines of these hunks, as the backend wants them.
function picksFor(heads) {
  const byHunk = new Map();
  for (const l of S.picked) if (heads.includes(l.hk.head)) (byHunk.get(l.hk.head) || byHunk.set(l.hk.head, []).get(l.hk.head)).push(l.k);
  return [...byHunk].map(([header, lines]) => ({ header, lines }));
}
// Click a +/- line to pick it (shift-click picks a run); the hunk's button then
// stages (or unstages) just the picked lines.
let lastPick = null;
$('dbody').addEventListener('mousedown', e => { if (e.shiftKey && e.target.closest('tr[data-ln]')) e.preventDefault(); });
$('dbody').addEventListener('click', e => {
  const side = hunkSide(), path = S.ctx?.files[S.fileIdx]?.path;
  const b = e.target.closest('[data-hunks]');
  if (b) return write('apply_hunks', { path, side, headers: JSON.parse(b.dataset.hunks) },
    () => { remember(`${side === 'unstaged' ? 'Staged' : 'Unstaged'} part of ${path.split('/').pop()}`); reopen(path, side); });
  if (e.target.closest('[data-clear-picks]')) { S.picked.clear(); return drawDiff(); }
  const ask = e.target.closest('[data-discard-ask]');
  if (ask) { S.hunkAsk = JSON.parse(ask.dataset.discardAsk).join(); return drawDiff(); }
  if (e.target.closest('[data-confirm-keep]')) { S.hunkAsk = null; return drawDiff(); }
  const yes = e.target.closest('[data-confirm-discard]');
  if (yes) {
    const heads = JSON.parse(yes.dataset.confirmDiscard), picks = picksFor(heads);
    S.hunkAsk = null;
    return write('discard_parts', { path, headers: picks.length ? [] : heads, picks },
      () => { remember(`Discarded part of ${path.split('/').pop()} (a copy is in the Trash)`); reopen(path, side); });
  }
  const go = e.target.closest('[data-pick-lines]');
  if (go) return write('apply_lines', { path, side, picks: picksFor(JSON.parse(go.dataset.pickLines)) },
    () => { remember(`${side === 'unstaged' ? 'Staged' : 'Unstaged'} lines of ${path.split('/').pop()}`); reopen(path, side); });
  const row = e.target.closest('tr[data-ln]');
  if (!row || !side || window.getSelection().toString()) return;  // selecting text to copy isn't picking
  const l = S.rowLines[+row.dataset.ln];
  if (e.shiftKey && lastPick && lastPick.hk === l.hk) {
    const [a, z] = [lastPick.k, l.k].sort((x, y) => x - y);
    for (const x of l.hk.lines) if (x.k >= a && x.k <= z && (x.t === 'add' || x.t === 'del')) S.picked.add(x);
  } else if (S.picked.has(l)) S.picked.delete(l);
  else S.picked.add(l);
  lastPick = l;
  drawDiff();
});
// After staging part of a file, keep showing it: the same side if anything is
// left there, otherwise the other side, otherwise back to the graph.
function reopen(path, side) {
  const order = side === 'unstaged' ? ['u', 's'] : ['s', 'u'];
  for (const k of order) {
    const ctx = S.ctxs?.[k], i = ctx?.files.findIndex(f => f.path === path);
    if (i >= 0) return openDiff(ctx, i);
  }
  closeDiff();
}

/* ---------- Blame ---------- */
// Who last changed each line: as of the commit being viewed, or as the file is
// on disk for uncommitted changes. Not for new or deleted files (nothing to blame).
const blameable = f => !!f && !['?', 'D', 'U'].includes(f.status);
async function showBlame(ctx, i) {
  const f = ctx.files[i], at = ctx.kind === 'commit' ? ctx.sha : undefined;
  let b;
  try { b = await repoApi('blame', { path: f.path, at }); } catch (e) { $('dbody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.ctx !== ctx || S.fileIdx !== i) return;
  S.parsed = null;
  // Newer changes get a stronger tint, so recent edits stand out.
  const times = Object.values(b.commits).map(c => c.time).filter(Boolean);
  const lo = Math.min(...times), hi = Math.max(...times);
  const age = t => hi > lo ? (t - lo) / (hi - lo) : 1;
  const lang = langFor(f.path);
  let st = null, prev = null, out = '';
  const rows = b.lines.slice(0, 8000);
  rows.forEach((l, k) => {
    let tk = [];
    if (lang) [tk, st] = tokenize(l.text, lang, st);
    const c = b.commits[l.sha] || {}, fresh = l.sha !== prev, none = /^0+$/.test(l.sha);
    prev = l.sha;
    const who = !fresh ? '' : none ? '<span class="bl-none">Not committed yet</span>'
      : `<a data-blame-sha="${l.sha}" title="${esc(c.summary || '')}">${l.sha.slice(0, 7)}</a> <span class="bl-who">${esc(c.author || '')}</span> <span class="bl-when">${c.time ? relTime(c.time) : ''}</span>`;
    out += `<tr class="${fresh ? 'bl-start' : ''}" style="--age:${none ? 1 : age(c.time).toFixed(2)}"><td class="bl">${who}</td><td class="ln">${k + 1}</td><td>${code({ s: l.text, tk })}</td></tr>`;
  });
  const n = Object.keys(b.commits).filter(s => !/^0+$/.test(s)).length;
  $('dbody').innerHTML = `<div class="conflict-head">${at ? `As of ${at.slice(0, 7)}` : 'As the file is now'}: ${n} commit${n === 1 ? '' : 's'} wrote these ${b.lines.length} lines.
      Click a commit to jump to it.${b.lines.length > rows.length ? ` Showing the first ${rows.length}.` : ''}</div>
    <div class="hunk"><table class="code blame">${out}</table></div>`;
}
$('dbody').addEventListener('click', e => {
  const a = e.target.closest('[data-blame-sha]'); if (!a) return;
  const i = S.index.get(a.dataset.blameSha);
  if (i === undefined) return toast('That commit is ' + olderHint(a.dataset.blameSha));
  closeDiff(); select(i, { scroll: true, center: true, user: true });
});

/* ---------- More context in diffs ---------- */
// Unchanged lines are identical on both sides of a diff, so they're read from
// the old version of the file (S.old), fetched once per open diff. Gap k is the
// run of hidden lines before hunk k; the last gap runs to the end of the file.
// S.expand[k] = { top, bottom }: lines revealed below the hunk above / above the hunk below.
const STEP = 20;
async function loadOld(ctx, i) {
  const f = ctx.files[i];
  if (['A', '?', 'D'].includes(f.status)) return;  // nothing hidden: every line is in the diff
  const args = { kind: ctx.kind, path: f.oldPath || f.path };
  if (ctx.kind === 'commit') args.base = S.diffBase;
  try {
    const { text } = await repoApi('blob', args);
    if (S.ctx !== ctx || S.fileIdx !== i) return;
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    S.old = lines; drawDiff();
  } catch {}  // no expansion for this file; the diff itself still shows
}
function gapsFor(hunks) {
  const end = h => h.oLen ? h.oStart + h.oLen : h.oStart + 1;  // first old line after the hunk
  const g = hunks.map((h, k) => ({ k, from: k ? end(hunks[k - 1]) : 1, to: h.oLen ? h.oStart - 1 : h.oStart,
    delta: h.nStart - h.oStart, lead: k === 0 }));
  const last = hunks[hunks.length - 1];
  g.push({ k: hunks.length, from: end(last), to: S.old.length, delta: (last.nStart + last.nLen) - end(last), tail: true });
  return g;
}
// Hunks plus revealed lines, merged into blocks; a gap marker wherever lines are still hidden.
function blocks(hunks) {
  if (!S.old) return hunks.map(h => Object.assign(h, { heads: [h.head] }));
  const out = [];
  let cur = null;
  const ctxLines = (g, a, b) => {
    const r = [];
    for (let o = a; o <= b; o++) r.push({ t: 'ctx', s: S.old[o - 1] ?? '', o, n: o + g.delta });
    return r;
  };
  for (const g of gapsFor(hunks)) {
    const size = Math.max(0, g.to - g.from + 1), e = S.expand[g.k] || { top: 0, bottom: 0 };
    const top = g.lead ? 0 : Math.min(e.top, size), bottom = g.tail ? 0 : Math.min(e.bottom, size - top);
    const hidden = size - top - bottom;
    if (cur && top) cur.lines.push(...ctxLines(g, g.from, g.from + top - 1));
    if (hidden > 0) { out.push({ gap: g, hidden }); cur = null; }
    if (g.tail) break;
    const h = hunks[g.k];
    if (!cur) { cur = { head: h.head, ctx: h.ctx, lines: [], heads: [] }; out.push(cur); }
    cur.heads.push(h.head);
    if (bottom) cur.lines.push(...ctxLines(g, g.to - bottom + 1, g.to));
    cur.lines.push(...h.lines);
  }
  return out;
}
function gapRow({ gap: g, hidden }) {
  const btn = (dir, label, title) => `<button data-gap="${g.k}" data-dir="${dir}" title="${title}">${label}</button>`;
  const many = hidden > STEP;
  return `<div class="gap">${[
    many && !g.lead ? btn('down', `↓ ${STEP}`, `Show ${STEP} more lines after the change above`) : '',
    btn('all', `${g.lead ? '↑ ' : g.tail ? '↓ ' : ''}Show ${hidden} unchanged line${hidden > 1 ? 's' : ''}`, ''),
    many && !g.tail ? btn('up', `↑ ${STEP}`, `Show ${STEP} more lines before the change below`) : '',
  ].join('')}</div>`;
}
$('dbody').addEventListener('click', e => {
  const b = e.target.closest('[data-gap]'); if (!b) return;
  const x = S.expand[b.dataset.gap] ||= { top: 0, bottom: 0 };
  if (b.dataset.dir === 'down') x.top += STEP;
  else if (b.dataset.dir === 'up') x.bottom += STEP;
  else x.top = x.bottom = Infinity;  // blocks() caps both at the gap's size
  drawDiff();
});
function closeDiff() { $('diff').classList.remove('open'); S.ctx = null; markActiveFile(); }
$('dBack').onclick = closeDiff;
$('dPrev').onclick = () => openDiff(S.ctx, S.fileIdx - 1);
$('dNext').onclick = () => openDiff(S.ctx, S.fileIdx + 1);
document.querySelectorAll('.dh .seg button').forEach(b => b.onclick = () => { S.mode = b.dataset.mode; lsSet('mode', S.mode); if (S.parsed) drawDiff(); });

/* ---------- Search ---------- */
/* ---------- Search inside changes (git log -S) ---------- */
// The search box has two modes. Messages (the default) filters as you type.
// Code finds the commits whose changes add or remove the text, on Enter,
// and keeps them as a filter (a chip in the filter bar; `changes` in the URL).
S.changeSet = new Set();
S.qMode = lsGet('qmode') === 'code' ? 'code' : 'messages';
const qMode = Object.assign(document.createElement('button'), { className: 'qmode', type: 'button' });
$('q').before(qMode);
function renderQMode() {
  qMode.textContent = S.qMode === 'code' ? 'Code' : 'Messages';
  qMode.title = S.qMode === 'code' ? 'Searching inside changes. Click to search messages, authors and SHAs.' : 'Searching messages, authors and SHAs. Click to search inside changes.';
  $('q').placeholder = S.qMode === 'code' ? 'Text added or removed… (Enter)' : 'Search commits, authors, SHA…';
}
qMode.onclick = () => {
  S.qMode = S.qMode === 'code' ? 'messages' : 'code'; lsSet('qmode', S.qMode);
  renderQMode(); $('q').value = ''; runSearch(false); $('q').focus();
};
renderQMode();
async function loadChangeSet(text) { S.changeSet = new Set((await repoApi('search_changes', { text })).hashes); }
async function searchChanges(text) {
  $('qc').textContent = 'Searching…';
  try { await loadChangeSet(text); } catch (e) { $('qc').textContent = ''; return toast(e.message, true); }
  $('qc').textContent = '';
  setFilter({ changes: text });
}
const changeChip = Object.assign(document.createElement('span'), { className: 'fchip', hidden: true });
$('fCount').before(changeChip);
changeChip.onclick = e => { if (e.target.closest('button')) setFilter({ changes: '' }); };
function renderChangeChip() {
  const t = S.filter.changes;
  changeChip.hidden = !t;
  if (t) changeChip.innerHTML = `<span title="Commits whose changes add or remove this text">Changes with “${esc(t.length > 30 ? t.slice(0, 30) + '…' : t)}”</span><button title="Clear">×</button>`;
}

function runSearch(jump) {
  if (S.qMode === 'code') { S.matches = []; $('qc').textContent = ''; for (const r of $('rows').children) r.classList.remove('dim'); return; }
  const q = $('q').value.trim().toLowerCase(), rows = $('rows').children;
  S.matches = [];
  S.list.forEach((c, i) => {
    const hit = S.pass.has(c.hash) && (c.subject.toLowerCase().includes(q) || (c.author || '').toLowerCase().includes(q)
      || (!c.wip && c.hash.startsWith(q)) || c.refs.some(r => r.toLowerCase().includes(q)));
    rows[i].classList.toggle('dim', !!q && !hit);
    if (q && hit) S.matches.push(i);
  });
  $('qc').textContent = q ? `${S.matches.length ? S.mi + 1 + '/' : ''}${S.matches.length}` : '';
  if (jump && S.matches.length) { S.mi = 0; select(S.matches[0], { scroll: true, center: true }); $('qc').textContent = `1/${S.matches.length}`; }
}
$('q').addEventListener('input', () => { S.mi = -1; runSearch(true); });
$('q').addEventListener('keydown', e => {
  if (S.qMode === 'code' && e.key === 'Enter') { const t = $('q').value.trim(); if (t) searchChanges(t); return; }
  if (e.key === 'Enter' && S.matches.length) {
    S.mi = (S.mi + (e.shiftKey ? -1 : 1) + S.matches.length) % S.matches.length;
    select(S.matches[S.mi], { scroll: true, center: true }); $('qc').textContent = `${S.mi + 1}/${S.matches.length}`;
  }
  if (e.key === 'Escape') { $('q').value = ''; runSearch(false); $('q').blur(); }
});

/* ---------- Keyboard, repo switching, live refresh ---------- */
// Inside Loom, pass ⌘/Ctrl shortcuts up to the IDE so ⌘P, ⌘W and friends
// still work while the graph has focus.
if (EMBEDDED) {
  document.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = e;
    const fwd = new PARENT.KeyboardEvent('keydown', { key, code, metaKey, ctrlKey, altKey, shiftKey, bubbles: true, cancelable: true });
    PARENT.dispatchEvent(fwd);
    if (fwd.defaultPrevented) e.preventDefault();
  });
}
document.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.metaKey || e.ctrlKey) return;
  const open = $('diff').classList.contains('open');
  if (e.key === 'Escape' && !refPop.hidden) refPop.hidden = true;
  else if (e.key === 'Escape' && sideOpen()) toggleSide(false);
  else if (e.key === 'Escape' && open) closeDiff();
  else if (e.key === 'Escape' && backToDashboard) backToDashboard();
  else if (open && S.filter.path && (e.key === 'j' || e.key === 'k')) stepCommit(e.key === 'j' ? 1 : -1);
  else if (open && e.key === '[') openDiff(S.ctx, S.fileIdx - 1);
  else if (open && e.key === ']') openDiff(S.ctx, S.fileIdx + 1);
  else if (!open && (e.key === 'ArrowDown' || e.key === 'j')) { e.preventDefault(); select(S.sel + 1, { scroll: true, user: true }); }
  else if (!open && (e.key === 'ArrowUp' || e.key === 'k')) { e.preventDefault(); select(S.sel - 1, { scroll: true, user: true }); }
  else if (!open && e.key === 'h') jumpToHead();
  else if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'r') loadAll(true);
  else if (e.key === '?') toggleKeys();
  else if (CAN_WRITE && ['s', 'u', 'c', 'z'].includes(e.key)) writeKey(e.key, open) && e.preventDefault();
});

/* ---------- Keyboard: write actions, and the shortcuts list ---------- */
// s / u: stage / unstage what's in view (the picked lines, else the open file,
// else everything on the uncommitted-changes row). c: write the commit
// message. z: undo the newest action. All of these are in Recent actions.
function writeKey(key, open) {
  const wip = S.list[S.sel]?.wip, side = open ? S.ctx?.kind : null, f = open ? S.ctx?.files[S.fileIdx] : null;
  if (key === 'z') { const a = nextUndo(loadActions()); if (a) undoAction(a.id); else toast('Nothing to undo'); return true; }
  if (key === 'c') {
    if (!wip || !$('cmsg')) return false;
    $('cmsg').focus();
    return true;
  }
  const want = key === 's' ? 'unstaged' : 'staged';
  if (open && side === want && f) {
    const picks = picksFor([...new Set([...S.picked].map(l => l.hk.head))]);
    if (picks.length && hunkSide()) {
      return !!write('apply_lines', { path: f.path, side, picks }, () => {
        remember(`${key === 's' ? 'Staged' : 'Unstaged'} lines of ${f.path.split('/').pop()}`); reopen(f.path, side);
      });
    }
    $('details').querySelector(`[data-${key === 's' ? 'stage' : 'unstage'}="${CSS.escape(f.path)}"]`)?.click();
    return true;
  }
  if (!open && wip) { $('details').querySelector(key === 's' ? '[data-stage-all]' : '[data-unstage-all]')?.click(); return true; }
  return false;
}
const keysPanel = Object.assign(document.createElement('div'), { className: 'keys', hidden: true });
document.body.append(keysPanel);
function toggleKeys() {
  keysPanel.hidden = !keysPanel.hidden;
  if (keysPanel.hidden) return;
  const row = (k, what) => `<tr><td>${k.split(' ').map(x => `<kbd>${esc(x)}</kbd>`).join(' ')}</td><td>${what}</td></tr>`;
  keysPanel.innerHTML = `<div class="keys-card"><div class="ap-head"><b>Keyboard shortcuts</b><button class="ap-close" data-keys-close>×</button></div><table>
    <tr><th colspan="2">Graph</th></tr>
    ${row('↑ ↓', 'previous / next commit (also j k)')}${row('h', 'jump to HEAD')}${row('/', 'search')}
    ${row('Enter', 'next search match (Shift: previous)')}${row('r', 'refresh')}${row('Esc', 'close what’s open')}
    <tr><th colspan="2">Diff</th></tr>
    ${row('[ ]', 'previous / next file')}${row('j k', 'older / newer commit, when following a file')}
    ${CAN_WRITE ? `<tr><th colspan="2">Changes</th></tr>
    ${row('s', 'stage the picked lines, the open file, or everything')}${row('u', 'unstage the same way')}
    ${row('c', 'write the commit message')}${row('⌘ Enter', 'commit (in the message box)')}${row('z', 'undo the newest action')}` : ''}
    ${row('?', 'show or hide this list')}</table></div>`;
}
keysPanel.addEventListener('click', e => { if (e.target === keysPanel || e.target.closest('[data-keys-close]')) toggleKeys(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !keysPanel.hidden) toggleKeys(); });
$('refresh').onclick = () => loadAll(true).then(() => toast('Refreshed'));
$('repoSel').onchange = e => openRepo(e.target.value);
async function openRepo(name, keepFilters = false) {
  S.repoName = name; S.sig = null;
  if (!keepFilters) { S.filter = NO_FILTER(); S.compare = null; }
  S.limit = PAGE; S.range = null;
  PARAMS.set('repo', name); history.replaceState(null, '', '?' + PARAMS);
  closeDiff(); $('q').value = '';
  try { await loadAll(false); repoApi('signature').then(r => S.sig = r.sig, () => {}); }
  catch (err) { toast(err.message); }
}
async function checkLive() {
  if (document.hidden || !S.repoName) return;
  try {
    const { sig } = await repoApi('signature');
    if (S.sig && sig !== S.sig) { S.sig = sig; await loadAll(true); }
    S.sig = sig;
  } catch {}
}
setInterval(checkLive, 2500);
document.addEventListener('visibilitychange', checkLive);

api('repos').then(r => {
  S.repos = r.repos; S.reposRoot = PARAMS.get('root') || r.root;
  if (!r.repos.length) throw new Error(`No git repos found in ${r.root}`);
  const want = PARAMS.get('repo');
  if (r.repos.includes(want)) { filtersFromUrl(); return openRepo(want, true); }
  return openRepo(r.default || r.repos[0]);
}).catch(e => { $('details').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });

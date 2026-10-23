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

const NO_FILTER = () => ({ author: '', branch: '', days: 0, path: '' });
const S = { repo: null, repos: [], repoName: null, all: [], filter: NO_FILTER(), compare: null, pathSet: new Set(), segs: [],
  hide: lsGet('hide') === '1', list: [], refs: null, status: null, nodes: [], sel: -1, cache: new Map(),
  ctx: null, fileIdx: -1, mode: lsGet('mode') || 'hunk', matches: [], mi: -1, sig: null };
const $ = id => document.getElementById(id);

function lsGet(k) { try { return localStorage.getItem('kl.' + k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem('kl.' + k, v); } catch {} }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200); }
// The same UI runs in three places: served by server.py (fetch /api/...), as
// Repo Radar's History window, and as a tab inside Loom (an iframe), where
// Tauri commands named kl_<cmd> do the work. Tauri only injects its bridge
// into the top-level page, so inside Loom's iframe we borrow the parent's.
// A cross-origin parent (any other page framing server.py's UI) throws on
// access, so that counts as standalone.
const PARENT = (() => { try { return window.parent !== window && window.parent.document ? window.parent : null; } catch { return null; } })();
const EMBEDDED = !!PARENT;
const TAURI = window.__TAURI_INTERNALS__ || PARENT?.__TAURI_INTERNALS__;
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
  const [repo, lg, st] = await Promise.all([repoApi('repo'), repoApi('log'), repoApi('status')]);
  S.repo = repo; S.refs = lg.refs; S.status = st;
  if (!keep) S.cache.clear();
  const dirty = st.staged.length + st.unstaged.length > 0;
  S.all = (dirty ? [{ hash: 'WIP', wip: true, parents: repo.head ? [repo.head] : [], subject: '// WIP',
    author: '', time: Date.now() / 1000, refs: [] }] : []).concat(lg.commits);
  S.allIndex = new Map(S.all.map((c, i) => [c.hash, i]));
  S.cache.delete('WIP');
  if (S.filter.path) await loadPathSet(S.filter.path);
  renderHeader(); renderSide(); renderFilterBar();
  applyFilters(prevHash ?? (dirty ? 'WIP' : repo.head), !keep);
  if (!S.all.length) $('details').innerHTML = '<div class="empty">No commits yet.</div>';
}

/* ---------- Filters ---------- */
// Dim mode keeps the full graph and fades commits that don't match. Hide mode
// drops them and reconnects each kept commit to its nearest kept ancestors,
// the way `git log --author=...` rewrites parents.
function passes(c) {
  if (c.wip) return !S.compare && (!S.filter.path || [...S.status.staged, ...S.status.unstaged].some(f => f.path === S.filter.path));
  const f = S.filter;
  return (!f.author || c.author === f.author)
    && (!f.days || c.time >= Date.now() / 1000 - f.days * 86400)
    && (!f.branch || S.reach.has(c.hash))
    && (!f.path || S.pathSet.has(c.hash))
    && (!S.compare || S.cmp.keep.has(c.hash));
}
function filtering() { const f = S.filter; return !!(f.author || f.branch || f.days || f.path || S.compare); }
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
  S.pass = new Set(S.all.filter(passes).map(c => c.hash));
  S.list = on && hiding() ? rewriteParents(S.pass) : S.all;
  S.index = new Map(S.list.map((c, i) => [c.hash, i]));
  renderGraph(); runSearch(false);
  const shown = S.all.filter(c => !c.wip && S.pass.has(c.hash)).length, total = S.all.filter(c => !c.wip).length;
  $('fCount').textContent = on ? `${shown} of ${total} commits` : `${total} commits`;
  $('fClear').hidden = !on;
  renderPathChip(); renderCompareBar(); filtersToUrl();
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
  const vals = { author: f.author, branch: f.branch, days: f.days || '', file: f.path,
    compare: S.compare?.a || '', with: S.compare?.b || '' };
  for (const [k, v] of Object.entries(vals)) v ? PARAMS.set(k, v) : PARAMS.delete(k);
  history.replaceState(null, '', '?' + PARAMS);
}
function filtersFromUrl() {
  S.filter = { author: PARAMS.get('author') || '', branch: PARAMS.get('branch') || '',
    days: +PARAMS.get('days') || 0, path: PARAMS.get('file') || '' };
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
  $('fDays').value = String(f.days);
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
$('fDays').onchange = e => setFilter({ days: +e.target.value });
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
}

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
  const item = (icon, name, hash, extra = '', cls = '') =>
    `<div class="ref ${cls}" data-hash="${hash}" title="${esc(name)}">${icon}<span class="nm">${esc(name)}</span>${extra}</div>`;
  const byRemote = {};
  for (const r of R.remote) { const k = r.name.split('/')[0]; (byRemote[k] ||= []).push(r); }
  const sec = (title, n, body, open = true) =>
    `<details class="sec" ${open ? 'open' : ''}><summary>${title}<span class="n">${n}</span></summary>${body}</details>`;
  let html = '';
  if (S.list[0]?.wip) {
    const n = S.status.staged.length + S.status.unstaged.length;
    html += `<div class="ref" data-hash="WIP" style="padding-left:12px">${ICON.stash}<span class="nm">Uncommitted changes</span><span class="trk">${n}</span></div>`;
  }
  html += sec('Local', R.local.length, R.local.map(b => item(ICON.local, b.name, b.hash, trk(b), b.name === head ? 'head' : '')).join(''));
  html += sec('Remote', R.remote.length, Object.entries(byRemote).map(([k, list]) =>
    `<div class="subhead">${esc(k)}</div>` + list.map(b => item(ICON.remote, b.name.slice(k.length + 1), b.hash)).join('')).join(''));
  html += sec('Tags', R.tags.length, R.tags.map(t => item(ICON.tag, t.name, t.hash)).join(''), R.tags.length < 15);
  if (R.stashes) html += sec('Stashes', R.stashes, '<div class="subhead">Shown in graph as “stash”</div>', false);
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
  const cmp = e.target.closest('[data-compare]');
  if (cmp) return startCompare(cmp.dataset.compare, cmp.dataset.upstream);
  const el = e.target.closest('.ref'); if (!el) return;
  toggleSide(false);
  const i = S.index.get(el.dataset.hash);
  if (i === undefined) toast(S.allIndex.has(el.dataset.hash) ? 'That commit is hidden by the filters' : 'That commit is older than the loaded history');
  else select(i, { scroll: true, center: true });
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
  const side = c => !S.compare ? '' : S.cmp.a.has(c.hash) ? 'side-a' : S.cmp.b.has(c.hash) ? 'side-b'
    : c.hash === S.cmp.base ? 'side-base' : '';
  const local = new Set(S.refs.local.map(b => b.name));
  $('rows').innerHTML = S.list.map((c, i) => {
    const lc = COLORS[nodes[i].color];
    return `<div class="row ${faded(c) ? 'fdim' : ''} ${side(c)}" data-i="${i}" style="--lc:${lc}" title="${c.wip ? '' : c.hash.slice(0, 10)}">`
      + `<div class="c-refs" data-tip="${c.hash}">${refPills(c, local)}</div><div></div>`
      + `<div class="c-msg ${c.wip ? 'wip' : ''}">${esc(c.wip ? wipLabel() : c.subject)}</div>`
      + `<div class="c-author">${esc(c.author)}</div>`
      + `<div class="c-date" title="${fullTime(c.time)}">${c.wip ? '' : relTime(c.time)}</div></div>`;
  }).join('');
}
function wipLabel() {
  const s = S.status, parts = [];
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
    if (!S.list[j].wip && S.pass.has(S.list[j].hash)) return select(j, { scroll: true });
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
$('rows').addEventListener('click', e => { const r = e.target.closest('.row'); if (r) select(+r.dataset.i); });

async function select(i, opt = {}) {
  if (i < 0 || i >= S.list.length) return;
  const rows = $('rows').children;
  rows[S.sel]?.classList.remove('sel');
  S.sel = i; rows[i].classList.add('sel');
  if (opt.scroll) {
    const sc = $('scroll'), top = i * ROW;
    if (opt.center) sc.scrollTop = top - sc.clientHeight / 2;
    else if (top < sc.scrollTop || top + ROW > sc.scrollTop + sc.clientHeight) sc.scrollTop = top - sc.clientHeight / 3;
  }
  const c = S.list[i];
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
  return `<div class="file ${f.path === S.filter.path ? 'match' : ''}" data-ctx="${ctx}" data-i="${i}" title="${esc(f.oldPath ? f.oldPath + ' → ' + f.path : f.path)}">`
    + `<span class="st ${f.status}">${f.status === '?' ? '+' : f.status}</span>`
    + `<span class="fp"><bdi><span class="dir">${esc(dir)}</span>${esc(name)}</bdi></span>${f.status === 'D' && f.add == null ? '' : bar}${hist}</div>`;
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
      <div class="d-sha">commit ${d.hash.slice(0, 10)} <button data-copy="${d.hash}">copy SHA</button></div>
      <div class="d-subj">${esc(subj)}</div>${body ? `<div class="d-body">${esc(body)}</div>` : ''}
      <div class="d-author"><div class="av" style="background:${hashColor(d.email)}">${esc(initials(d.author))}</div>
        <div><div>${esc(d.author)} <a class="flink" data-author="${esc(d.author)}" title="Show only this author's commits">filter</a></div><div class="when">authored ${relTime(d.time)} · ${fullTime(d.time)}</div></div></div>
      ${d.parents.length ? `<div class="d-parents">parent${d.parents.length > 1 ? 's' : ''}:${d.parents.map(p => `<a data-jump="${p}">${p.slice(0, 7)}</a>`).join('')}</div>` : ''}
    </div>
    ${d.parents.length > 1 ? '<div class="d-note">Merge commit — showing changes compared to the first parent.</div>' : ''}
    ${summary(d.files)}
    <div class="fh">Changed files<span class="n">${d.files.length}</span></div>
    ${d.files.map((f, i) => fileRow(f, i, 'c')).join('') || '<div class="empty">No file changes</div>'}`;
  markActiveFile(); followFile();
}

function renderWip() {
  const s = S.status;
  S.ctxs = { u: { kind: 'unstaged', files: s.unstaged }, s: { kind: 'staged', files: s.staged } };
  const all = s.unstaged.concat(s.staged);
  $('details').innerHTML = `<div class="d-pad"><div class="d-subj">Uncommitted changes</div>
      <div class="d-body">On branch <b>${esc(S.repo.branch)}</b>. Click a file to see what changed.</div></div>
    ${summary(all)}
    <div class="fh">Unstaged files<span class="n">${s.unstaged.length}</span></div>
    ${s.unstaged.map((f, i) => fileRow(f, i, 'u')).join('') || '<div class="subhead">Nothing unstaged</div>'}
    <div class="fh">Staged files<span class="n">${s.staged.length}</span></div>
    ${s.staged.map((f, i) => fileRow(f, i, 's')).join('') || '<div class="subhead">Nothing staged</div>'}`;
  markActiveFile(); followFile();
}

$('details').addEventListener('click', e => {
  const hb = e.target.closest('[data-hist]');
  if (hb) return showFileHistory(hb.dataset.hist);
  const f = e.target.closest('.file');
  if (f) return openDiff(S.ctxs[f.dataset.ctx], +f.dataset.i);
  const fa = e.target.closest('[data-author]');
  if (fa) return setFilter({ author: fa.dataset.author });
  const j = e.target.closest('[data-jump]');
  if (j) { const i = S.index.get(j.dataset.jump); i === undefined ? toast('Parent is older than the loaded history') : select(i, { scroll: true, center: true }); }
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
function code(l) {
  if (!l.hl) return esc(l.s) || ' ';
  const [a, b] = l.hl;
  return esc(l.s.slice(0, a)) + (b > a ? `<mark>${esc(l.s.slice(a, b))}</mark>` : '') + esc(l.s.slice(b));
}
const sign = { add: '+', del: '−', ctx: ' ', meta: '' };

function renderHunk(h) {
  return `<table class="code">${h.lines.map(l => `<tr class="${l.t}"><td class="ln">${l.o ?? ''}</td><td class="ln">${l.n ?? ''}</td><td class="sg">${sign[l.t]}</td><td>${l.t === 'meta' ? esc(l.s) : code(l)}</td></tr>`).join('')}</table>`;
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
$('dAd').after(dHist, dNewer, dOlder);
new ResizeObserver(([e]) => $('center').style.setProperty('--fbar-h', e.target.offsetHeight + 'px'))
  .observe(document.querySelector('.fbar'));
function syncDiffHeader() {
  const following = !!S.filter.path, f = S.ctx?.files[S.fileIdx];
  document.querySelector('.dh .hint').textContent = following ? 'j / k older / newer · Esc close' : '[ ] prev/next file · Esc close';
  dHist.hidden = following || !f || f.status === '?';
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
  syncDiffHeader();
  $('dbody').innerHTML = '<div class="empty">Loading…</div>';
  const args = { path: f.path, kind: f.status === '?' ? 'untracked' : ctx.kind, oldPath: f.oldPath };
  if (ctx.kind === 'commit') Object.assign(args, { sha: ctx.sha, base: ctx.base });
  let res;
  try { res = await repoApi('diff', args); } catch (e) { $('dbody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.ctx !== ctx || S.fileIdx !== i) return;
  S.parsed = parseDiff(res.diff); S.old = null; S.expand = {}; drawDiff(); $('dbody').scrollTop = 0;
  if (S.parsed.hunks.length && !S.parsed.binary) loadOld(ctx, i);
}
function drawDiff() {
  const { hunks, binary } = S.parsed;
  document.querySelectorAll('.dh .seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
  if (binary) return $('dbody').innerHTML = '<div class="empty">Binary file — no text diff to show.</div>';
  if (!hunks.length) return $('dbody').innerHTML = '<div class="empty">No content changes (rename or mode change only).</div>';
  let budget = 6000, out = '';
  for (const b of blocks(hunks)) {
    if (b.gap) { out += gapRow(b); continue; }
    if (budget <= 0) { out += '<div class="empty">Diff truncated — file is very large.</div>'; break; }
    budget -= b.lines.length;
    out += `<div class="hunk"><div class="hh">${esc(b.head)} <b>${esc(b.ctx)}</b></div>${S.mode === 'split' ? renderSplit(b) : renderHunk(b)}</div>`;
  }
  $('dbody').innerHTML = out;
}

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
  if (ctx.kind === 'commit') args.base = ctx.base;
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
  if (!S.old) return hunks;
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
    if (!cur) { cur = { head: h.head, ctx: h.ctx, lines: [] }; out.push(cur); }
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
function runSearch(jump) {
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
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.metaKey || e.ctrlKey) return;
  const open = $('diff').classList.contains('open');
  if (e.key === 'Escape' && !refPop.hidden) refPop.hidden = true;
  else if (e.key === 'Escape' && sideOpen()) toggleSide(false);
  else if (e.key === 'Escape' && open) closeDiff();
  else if (e.key === 'Escape' && backToDashboard) backToDashboard();
  else if (open && S.filter.path && (e.key === 'j' || e.key === 'k')) stepCommit(e.key === 'j' ? 1 : -1);
  else if (open && e.key === '[') openDiff(S.ctx, S.fileIdx - 1);
  else if (open && e.key === ']') openDiff(S.ctx, S.fileIdx + 1);
  else if (!open && (e.key === 'ArrowDown' || e.key === 'j')) { e.preventDefault(); select(S.sel + 1, { scroll: true }); }
  else if (!open && (e.key === 'ArrowUp' || e.key === 'k')) { e.preventDefault(); select(S.sel - 1, { scroll: true }); }
  else if (!open && e.key === 'h') jumpToHead();
  else if (e.key === '/') { e.preventDefault(); $('q').focus(); }
  else if (e.key === 'r') loadAll(true);
});
$('refresh').onclick = () => loadAll(true).then(() => toast('Refreshed'));
$('repoSel').onchange = e => openRepo(e.target.value);
async function openRepo(name, keepFilters = false) {
  S.repoName = name; S.sig = null;
  if (!keepFilters) { S.filter = NO_FILTER(); S.compare = null; }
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
  S.repos = r.repos;
  if (!r.repos.length) throw new Error(`No git repos found in ${r.root}`);
  const want = PARAMS.get('repo');
  if (r.repos.includes(want)) { filtersFromUrl(); return openRepo(want, true); }
  return openRepo(r.default || r.repos[0]);
}).catch(e => { $('details').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });

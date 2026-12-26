// Ship the prototype's typography locally. Plain-browser smoke runs use the
// same system fallbacks as the prototype when the web fonts aren't installed.
if (navigator.userAgent.includes('Electron/')) {
  for (const family of ['Geist', 'Geist Mono']) {
    const slug = family.toLowerCase().replace(' ', '-');
    const file =
      '../node_modules/@fontsource-variable/' + slug + '/files/' + slug + '-latin-wght-normal.woff2';
    document.fonts.add(new FontFace(family, 'url("' + file + '")', { weight: '100 900', display: 'swap' }));
  }
}

const $ = (s) => document.querySelector(s);
let AG = [], AGM = {}, laneIds = [], LI = {};
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const md = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

const BASE = Date.now();
const sec = (ms) => (ms - BASE) / 1000;
let NOW = 0,
  pauses = [];
const clock = (t) => new Date(BASE + t * 1000).toTimeString().slice(0, 8);
const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
/* ---------------- canvas trace ---------------- */
const cv = $('#cv'),
  cx = cv.getContext('2d');
let W = 0,
  H = 0,
  lanes = [],
  hits = [],
  win = 60,
  viewOff = 0,
  hover = null;
const AX = 28;
const SANS = 'Geist,"PingFang SC","Microsoft YaHei",sans-serif',
  MONO = '"Geist Mono",Consolas,monospace';
function mkPattern(col) {
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const g = c.getContext('2d');
  g.strokeStyle = col;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(-1, 9);
  g.lineTo(9, -1);
  g.stroke();
  return cx.createPattern(c, 'repeat');
}
const HATCH = mkPattern('rgba(255,255,255,.05)'),
  STRIPE = mkPattern('rgba(0,0,0,.22)');
function resize() {
  const r = cv.getBoundingClientRect(),
    dpr = Math.min(2, devicePixelRatio || 1);
  W = r.width;
  H = r.height;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const n = laneIds.length,
    lh = (H - AX - 6) / n;
  lanes = [];
  for (let i = 0; i < n; i++) lanes.push({ top: AX + i * lh, h: lh });
  document.querySelectorAll('.lane').forEach((el) => {
    const L = lanes[LI[el.dataset.a]];
    el.style.top = L.top + 'px';
    el.style.height = L.h + 'px';
  });
}
function rr(x, y, w, h, r) {
  cx.beginPath();
  cx.roundRect(x, y, Math.max(w, 1), h, Math.min(r, w / 2, h / 2));
}
function hline(x1, x2, y) {
  cx.beginPath();
  cx.moveTo(x1, y);
  cx.lineTo(x2, y);
  cx.stroke();
}
function vline(x, y1, y2) {
  cx.beginPath();
  cx.moveTo(x, y1);
  cx.lineTo(x, y2);
  cx.stroke();
}
function clipText(t, x, y, w, col, font) {
  if (w < 26) return;
  cx.save();
  cx.beginPath();
  cx.rect(x, y - 10, w, 20);
  cx.clip();
  cx.fillStyle = col;
  cx.font = font;
  cx.textBaseline = 'middle';
  cx.textAlign = 'left';
  if (cx.measureText(t).width > w) {
    let lo = 0, hi = t.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cx.measureText(t.slice(0, mid) + '…').width <= w) lo = mid;
      else hi = mid;
    }
    t = t.slice(0, lo) + '…';
  }
  cx.fillText(t, x, y);
  cx.restore();
}

function draw() {
  const p = view;
  cx.clearRect(0, 0, W, H);
  hits = [];
  const nowX = W - 64,
    pps = (nowX - 10) / win,
    tN = NOW - viewOff,
    X = (t) => nowX - (tN - t) * pps,
    t0 = tN - win - 2;
  cx.fillStyle = 'rgba(255,255,255,.012)';
  cx.fillRect(nowX, AX, W - nowX, H - AX);
  cx.fillStyle = 'rgba(255,255,255,.016)';
  cx.fillRect(0, lanes[LI.unus].top, W, lanes[LI.unus].h);
  cx.strokeStyle = 'rgba(255,255,255,.045)';
  cx.lineWidth = 1;
  for (let i = 1; i < lanes.length; i++) {
    const y = Math.round(lanes[i].top) + 0.5;
    if (i === LI.unus) {
      cx.strokeStyle = 'rgba(255,255,255,.075)';
    }
    hline(0, W, y);
  }
  hline(0, W, AX + 0.5);
  const step = (win <= 30 ? 5 : win <= 60 ? 10 : 30) * (W < 430 ? 2 : 1),
    nx = X(NOW);
  cx.font = '10px ' + MONO;
  cx.textAlign = 'center';
  cx.textBaseline = 'middle';
  for (let t = Math.ceil(t0 / step) * step; t <= tN + 40; t += step) {
    const x = Math.round(X(t)) + 0.5;
    if (x < 0 || x > W) continue;
    cx.fillStyle = 'rgba(255,255,255,.03)';
    cx.fillRect(x - 0.5, AX, 1, H - AX);
    if (Math.abs(x - nx) > 56 && x > 24 && x < W - 24) {
      cx.fillStyle = '#4c4c55';
      cx.fillText(clock(t), x, AX / 2);
    }
  }
  for (const [s, e] of pauses) {
    const L = lanes[LI.unus],
      x1 = Math.max(0, X(s)),
      x2 = Math.min(W, X(e ?? NOW));
    if (x2 > x1) {
      cx.fillStyle = HATCH;
      cx.fillRect(x1, L.top + 1, x2 - x1, L.h - 1);
      clipText('Paused', x1 + 8, L.top + L.h / 2, x2 - x1 - 12, '#5f5f68', '11px ' + SANS);
    }
  }
  for (const s of p.spans) {
    if ((s.end ?? NOW) < t0 || s.start > tN + 1) continue;
    if (lanes[LI[s.lane]]) drawSpan(s, X);
  }
  for (const d of p.dels) {
    if (d.state === 'expired') continue;
    const e = d.claimAt ?? d.invAt ?? NOW;
    if (e < t0 || d.t > tN + 1) continue;
    if (lanes[LI[d.target]]) drawDel(d, X);
  }
  if (nx <= W + 2) {
    cx.fillStyle = 'rgba(236,236,239,.85)';
    cx.fillRect(Math.round(nx), AX, 1, H - AX);
    cx.fillStyle = '#ececef';
    cx.font = '500 10px ' + MONO;
    cx.textAlign = 'center';
    cx.fillText(clock(NOW), nx, AX / 2);
  }
}
function drawSpan(s, X) {
  const L = lanes[LI[s.lane]],
    x1 = Math.max(-12, X(s.start)),
    x2 = X(s.end ?? NOW),
    w = Math.max(2, x2 - x1),
    live = s.end == null,
    hl = hover === s.id;
  if (s.kind === 'turn') {
    const y = L.top + 10,
      h = L.h - 22;
    rr(x1, y, w, h, 4);
    cx.fillStyle = live ? 'rgba(255,255,255,.085)' : 'rgba(255,255,255,.048)';
    cx.fill();
    cx.strokeStyle = hl ? 'rgba(255,255,255,.75)' : live ? 'rgba(255,255,255,.18)' : 'rgba(255,255,255,.09)';
    cx.lineWidth = 1;
    cx.stroke();
    if (live) {
      const a = 0.5 + 0.5 * Math.abs(Math.sin(NOW * 3));
      cx.fillStyle = 'rgba(236,236,239,' + a + ')';
      cx.fillRect(x2 - 1.5, y, 1.5, h);
    }

    clipText(s.label, x1 + 9, y + h / 2, w - 16, live ? '#d8d8de' : '#7c7c86', '11.5px ' + SANS);
  } else {
    const y = L.top + L.h * 0.27,
      h = L.h * 0.46;
    const col = {
      ingest: 'rgba(236,236,239,.32)',
      curate: '#ececef',
      inval: 'rgba(240,165,58,.9)',
      brief: 'rgba(236,236,239,.6)',
      manual: '#3ecf8e',
    }[s.kind];
    rr(x1, y, w, h, 3);
    cx.fillStyle = col;
    cx.fill();
    if (live && s.kind === 'curate') {
      cx.save();
      STRIPE.setTransform(new DOMMatrix().translate((NOW * 16) % 8, 0));
      rr(x1, y, w, h, 3);
      cx.clip();
      cx.fillStyle = STRIPE;
      cx.fillRect(x1, y, w, h);
      cx.restore();
    }
    if (hl) {
      rr(x1 - 1.5, y - 1.5, w + 3, h + 3, 4);
      cx.strokeStyle = 'rgba(255,255,255,.9)';
      cx.lineWidth = 1;
      cx.stroke();
    }
    clipText(s.label, x1 + 7, y + h / 2, w - 10, '#0b0b0d', '500 11px ' + SANS);
  }
  hits.push({ x1: x1 - 2, x2: x1 + w + 2, y1: L.top, y2: L.top + L.h, o: s, k: 'span' });
}
function drawDel(d, X) {
  const CL = lanes[LI.unus],
    TL = lanes[LI[d.target]],
    yC = CL.top + CL.h * 0.27,
    yT = TL.top + TL.h - 6;
  const x = Math.max(-12, X(d.t)),
    end = d.claimAt ?? d.invAt ?? NOW,
    xe = Math.min(W + 12, X(end)),
    st = d.state === 'expired' ? 'invalidated' : d.state,
    hl = hover === d.id;
  const col =
    st === 'ready'
      ? 'rgba(240,165,58,.9)'
      : st === 'invalidated'
        ? 'rgba(255,255,255,.22)'
        : 'rgba(62,207,142,.8)';
  cx.lineWidth = hl ? 1.6 : 1;
  cx.strokeStyle =
    st === 'ready'
      ? 'rgba(240,165,58,.45)'
      : st === 'invalidated'
        ? 'rgba(255,255,255,.1)'
        : hl
          ? 'rgba(255,255,255,.5)'
          : 'rgba(255,255,255,.16)';
  cx.setLineDash(st === 'invalidated' ? [2, 3] : []);
  vline(Math.round(x) + 0.5, yC, yT);
  cx.strokeStyle = col;
  if (st === 'ready') {
    cx.setLineDash([3, 3]);
    cx.lineDashOffset = -NOW * 9;
  } else if (st === 'invalidated') {
    cx.setLineDash([2, 3]);
  } else cx.setLineDash([]);
  hline(x, xe, yT + 0.5);
  cx.setLineDash([]);
  cx.lineDashOffset = 0;
  cx.beginPath();
  cx.arc(x, yT + 0.5, 2.6, 0, 7);
  cx.fillStyle = '#09090b';
  cx.fill();
  cx.strokeStyle = col;
  cx.lineWidth = 1.2;
  cx.stroke();
  if (st === 'echoed' || st === 'claimed') {
    cx.beginPath();
    cx.arc(xe, yT + 0.5, hl ? 3.8 : 3.2, 0, 7);
    cx.fillStyle = st === 'echoed' ? '#3ecf8e' : 'rgba(62,207,142,.55)';
    cx.fill();
  }
  if (st === 'invalidated') {
    cx.strokeStyle = 'rgba(255,255,255,.35)';
    cx.lineWidth = 1.2;
    cx.beginPath();
    cx.moveTo(xe - 3, yT - 2.5);
    cx.lineTo(xe + 3, yT + 3.5);
    cx.moveTo(xe + 3, yT - 2.5);
    cx.lineTo(xe - 3, yT + 3.5);
    cx.stroke();
  }
  if (st === 'ready') {
    const a = 0.35 + 0.35 * Math.sin(NOW * 4);
    cx.beginPath();
    cx.arc(xe, yT + 0.5, 2.2, 0, 7);
    cx.fillStyle = 'rgba(240,165,58,' + (a + 0.3) + ')';
    cx.fill();
  }
  hits.push({ x1: Math.min(x, xe) - 5, x2: Math.max(x, xe) + 5, y1: yT - 6, y2: yT + 6, o: d, k: 'del' });
  hits.push({ x1: x - 4, x2: x + 4, y1: yT, y2: yC, o: d, k: 'del' });
}

function hitAt(x, y) {
  // Prefer delivery markers, then the nearest span. Sub-pixel spans can share
  // the same padded hit area, especially when a silent brief follows a write.
  let best = null,
    distance = Infinity;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (x < h.x1 || x > h.x2 || y < h.y1 || y > h.y2) continue;
    if (h.k === 'del') return h;
    const dx = Math.abs(x - (h.x1 + h.x2) / 2);
    if (dx < distance || (dx <= distance + 1 && h.o.doc && !best?.o.doc)) {
      best = h;
      distance = dx;
    }
  }
  return best;
}
let tipHit = null;
cv.addEventListener('mousemove', (e) => {
  const r = cv.getBoundingClientRect(),
    h = hitAt(e.clientX - r.left, e.clientY - r.top);
  tipHit = h;
  hover = h ? h.o.id : null;
  cv.style.cursor = h ? 'pointer' : 'default';
  if (h) {
    tip.innerHTML = tipHtml(h);
    tip.classList.add('show');
    const tw = tip.offsetWidth,
      th = tip.offsetHeight;
    let x = e.clientX + 14,
      y = e.clientY + 14;
    if (x + tw > innerWidth - 8) x = Math.max(8, e.clientX - tw - 14);
    if (y + th > innerHeight - 8) y = Math.max(8, e.clientY - th - 14);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  } else tip.classList.remove('show');
  highlightRows(hover);
});
cv.addEventListener('mouseleave', () => {
  hover = null;
  tipHit = null;
  tip.classList.remove('show');
  highlightRows(null);
});
cv.addEventListener(
  'wheel',
  (e) => {
    const stage = $('#stage');
    if (stage.scrollHeight > stage.clientHeight && e.deltaY && !e.shiftKey) return;
    e.preventDefault();
    viewOff = Math.max(
      0,
      Math.min(Math.max(win, NOW - view.earliest), viewOff + ((e.deltaY + e.deltaX) * win) / 1400),
    );
    $('#nowBtn').classList.toggle('show', viewOff > 0);
  },
  { passive: false },
);
$('#nowBtn').onclick = () => {
  viewOff = 0;
  $('#nowBtn').classList.remove('show');
};
$('#winSeg').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  win = +b.dataset.w;
  document.querySelectorAll('#winSeg button').forEach((x) => x.classList.toggle('on', x === b));
};

/* ---------------- lanes ---------------- */
function buildLanes() {
  const visible = AG.filter(a => selected()?.agents.includes(a.id));
  const ids = [...visible.map(a => a.id), 'unus'];
  if (ids.join() === laneIds.join()) return;
  laneIds = ids;
  LI = Object.fromEntries(ids.map((id, i) => [id, i]));
  $('#trace').style.minHeight = AX + ids.length * 56 + 6 + 'px';
  hits = [];
  hover = tipHit = null;
  tip.classList.remove('show');
  $('#lanes').innerHTML =
    visible.map(
      (a) =>
        '<div class="lane" data-a="' +
        a.id +
        `" title="Toggle participation in this project"><span class="badge">` +
        a.badge +
        '</span><div class="lt"><div class="nm">' +
        a.name +
        '</div><div class="st" id="st-' +
        a.id +
        '"></div></div><span class="tg"></span></div>',
    ).join('') +
    `<div class="lane unus" data-a="unus" title="Pause or resume Unus"><span class="badge">UN</span><div class="lt"><div class="nm">Unus</div><div class="st" id="st-unus"></div></div><span class="tg"></span></div>`;
  document.querySelectorAll('.lane').forEach((el) => {
    el.tabIndex = 0;
    el.setAttribute('role', 'switch');
    el.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.click();
      }
    };
    el.onclick = () => {
      const a = el.dataset.a;
      if (a === 'unus') toggleDaemon();
      else toggleAgent(a);
    };
  });
  resize();
}
const prevStat = {};
function renderStats() {
  const c = view.cnt;
  const v = {
    Turns: c.turns,
    Curated: c.cur,
    Briefs: c.briefs,
    Claimed: c.echo,
    'Avg claim': c.avg != null ? (c.avg / 1000).toFixed(1) + 's' : '—',
  };
  const el = $('#stats');
  if (!el.children.length)
    el.innerHTML = Object.keys(v)
      .map((k) => '<span>' + k + '<b data-k="' + k + '"></b></span>')
      .join('');
  for (const k in v) {
    const b = el.querySelector('b[data-k="' + k + '"]');
    if (b.textContent !== String(v[k])) {
      if (prevStat[k] !== undefined && prevStat.p === selectedId) {
        b.classList.add('bump');
        setTimeout(() => b.classList.remove('bump'), 40);
      }
      b.textContent = v[k];
    }
  }
  prevStat.p = selectedId;
  for (const k in v) prevStat[k] = v[k];
}

let leftTab = 'feed';

function setLeft(t) {
  leftTab = t;
  document.querySelectorAll('#leftTabs .tab').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
}
$('#leftTabs').onclick = (e) => {
  const b = e.target.closest('.tab');
  if (!b) return;
  setLeft(b.dataset.t);
  renderLeft();
};
function evRow(e, anim) {
  const who = e.who === 'unus' ? 'UN' : e.who == null ? 'You' : AGM[e.who].badge;
  const interactive = e.doc || e.ref?.startsWith('b:');
  const tag = interactive ? 'button' : 'div';
  return `<${tag} class="ev${anim ? ' new' : ''}" data-r="${esc(e.ref || '')}"${e.doc ? ' data-doc="' + esc(e.doc) + '"' : ''}>
    <span class="t">${clock(e.t)}</span>
    <span class="who ${e.who === 'unus' ? 'unus' : e.who == null ? 'you' : ''}">${who}</span>
    <span class="tx">${e.html}</span><span class="chip">${e.chip || ''}</span>
  </${tag}>`;
}
function lineKind(t) {
  return t.startsWith('# ')
    ? 'h1'
    : t.startsWith('## ')
      ? 'h2'
      : t.startsWith('- ')
        ? 'li'
        : t.trim()
          ? 'p'
          : 'sp';
}
const search = $('#search');
function sidebar(show) {
  $('#app').classList.toggle('collapsed', !show);
  $('#sidebar').inert = !show;
  if (!show && !search.hidden) toggleSearch(false);
  $(show ? '#collapse' : '#expand').focus({ preventScroll: true });
}
$('#collapse').onclick = () => sidebar(false);
$('#expand').onclick = () => sidebar(true);

function toggleSearch(show) {
  if (show && $('#sidebar').inert) sidebar(true);
  search.hidden = !show;
  search.value = '';
  renderProjects();
  if (show) search.focus();
}
$('#searchBtn').onclick = () => toggleSearch(search.hidden);
search.oninput = renderProjects;
search.onkeydown = (e) => {
  if (e.key === 'Enter') $('#projects button')?.click();
};
$('#projects').onclick = async (e) => {
  const row = e.target.closest('[data-project]');
  if (!row) return;
  if (!search.hidden) toggleSearch(false);
  const id = row.dataset.project;
  if (id === (pendingProjectId ?? selectedId) || mutating) return;
  if (editing && !(await saveEdit())) return;
  pendingProjectId = id;
  await refresh(id);
  if (pendingProjectId === id) pendingProjectId = undefined;
};
document.addEventListener('keydown', (e) => {
  if ($('#modal').classList.contains('show')) {
    if (e.key === 'Escape') closeModal();
    return;
  }
  if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    toggleSearch(true);
  }
  if (e.key === 'Escape') {
    if (document.activeElement === search) toggleSearch(false);
    else closePanel();
  }
});
$('#addProject').onclick = openModal;
$('#settingsBtn').onclick = () => openSettings();
$('#scrim').onclick = closeModal;
const mSel = {};
function openModal() {
  $('#mName').value = '';
  $('#mPath').value = '';
  renderChk();
  $('#app').inert = true;
  $('#modal').classList.add('show');
  $('#scrim').classList.add('show');
  setTimeout(() => $('#mName').focus(), 20);
}
function closeModal() {
  $('#modal').classList.remove('show');
  $('#app').inert = false;
  $('#scrim').classList.remove('show');
}
function renderChk() {
  $('#mAgents').innerHTML = AG.map(
    (a) =>
      '<button class="' +
      (mSel[a.id] ? 'on' : '') +
      '" data-a="' +
      a.id +
      '"><span class="bx"></span>' +
      a.name +
      '</button>',
  ).join('');
}
$('#mAgents').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  mSel[b.dataset.a] = mSel[b.dataset.a] ? 0 : 1;
  renderChk();
};
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => el.classList.remove('show'), 2200);
}

// Snapshot records are authoritative. SSE orders refreshes, including after a reconnect.
// Use session + turn as the key because separate hosts can reuse a turn ID.
const turnKey = (r) => 't:' + r.sessionId + ':' + r.turnId;
const briefKey = (r) => 'b:' + r.id;
const briefLabel = (id) => id?.slice(0, 8) || '—';
const stateLabels = {
  ready: 'Ready', claimed: 'Claimed', echoed: 'Delivered', expired: 'Expired',
  invalidated: 'Invalidated', silent: 'Silent',
};
const stateLabel = (state) => stateLabels[state] ?? state;
const stateTxt = (s) => `<span class="s-${s === 'invalidated' ? 'inv' : esc(s)}">${esc(stateLabel(s))}</span>`;
const delta = (r) => `<span class="add">+${r.added}</span> <span class="del">−${r.deleted}</span>`;
const summary = (body) =>
  body.replace(/^<unus-note[^\n]*\nSynced[^\n]*\n/, '').replace(/\s*<\/unus-note>$/, '');
const empty = () => ({
  docs: [],
  turns: [],
  dels: [],
  events: [],
  spans: [],
  earliest: NOW,
  cnt: { turns: 0, cur: 0, briefs: 0, echo: 0 },
});
let snapshot,
  view = empty(),
  projects = [],
  selectedId,
  pendingProjectId,
  status,
  connection,
  stream;

const selected = () => projects.find((p) => p.id === selectedId);
const globals = [];
function projectView({ docs, turns, briefs, stats, events, spans }) {
  const p = empty();
  p.docs = docs;
  p.cnt = {
    turns: stats.turns,
    cur: stats.curated,
    briefs: stats.briefs,
    echo: stats.echoed,
    avg: stats.avgClaimMs,
  };
  turns = turns.filter(r => Object.hasOwn(LI, r.agent));
  briefs = briefs.filter(b => Object.hasOwn(LI, b.agent));
  const sessions = new Map([...briefs, ...turns].map((r) => [r.sessionId, r.agent]));
  p.turns = turns.map((r, i) => {
    const no = stats.turns - i,
      intent = r.intent.map((t) => t.replace(/^\[[^\]]+\] /, '')).join(' · ');
    return {
      ...r,
      no,
      intent,
      id: turnKey(r),
      kind: 'turn',
      lane: r.agent,
      start: sec(r.startedMs),
      end: r.endedMs == null ? null : sec(r.endedMs),
      label: '#' + no + '  ' + intent,
      result: r.complete ? 'Completed' : 'In progress',
    };
  });
  const byTurn = new Map(p.turns.map((r) => [r.id, r]));
  p.spans.push(...p.turns);
  p.dels = briefs.map((b) => {
    const t = sec(b.createdMs);
    // Only attribute a source if the note cites a session in this snapshot.
    const citation = b.body.match(/\nSource: *([^\n]*)\n<\/unus-note>$/)?.[1] || '';
    const sources = new Set(
      (citation.match(/[a-f0-9]{64}/g) || [])
        .filter((id) => id !== b.sessionId && sessions.has(id))
        .map((id) => sessions.get(id)),
    );
    // Phase 1 reports invalidations in batches. Don't let older, undated crosses
    // keep moving with the live edge once the history has rolled off.
    const invalidation = events.find(
      (e) =>
        e.atMs >= b.createdMs &&
        ((e.type === 'briefs_invalidated' && e.count) ||
          (e.type === 'brief_ready' && e.sessionId === b.sessionId && e.id !== b.id)),
    );
    return {
      ...b,
      id: briefKey(b),
      bid: b.id,
      t,
      source: sources.size === 1 ? [...sources][0] : null,
      target: b.agent,
      summary: summary(b.body),
      echoedMs: events.findLast((e) => e.type === 'brief_echoed' && e.id === b.id && e.atMs >= b.createdMs)
        ?.atMs,
      claimAt: b.claimedMs == null ? null : sec(b.claimedMs),
      invAt:
        b.state === 'invalidated' && invalidation
          ? sec(invalidation.atMs)
          : b.state === 'invalidated' || b.state === 'expired'
            ? t
            : null,
    };
  });
  const open = new Map(),
    completed = new Map();
  const spanKey = (e) => JSON.stringify([e.type, e.sessionId, e.turnId, e.atMs, e.id]);
  const activity = (e, ref, html, chip = '', who = 'unus') =>
    p.events.push({ t: sec(e.atMs), ref, html, chip, who, doc: e.path || e.written?.[0] });
  const shown = (e) => {
    const agent = e.agent || sessions.get(e.sessionId);
    return agent ? Object.hasOwn(LI, agent) : e.type !== 'turn_event';
  };
  for (const e of events.filter(shown)) {
    const t = sec(e.atMs),
      turn = byTurn.get(turnKey(e)),
      target = sessions.get(e.sessionId);
    const label = turn ? '#' + turn.no : briefLabel(e.turnId);
    const key = e.turnId ? 'c:' + turnKey(e) : 'g:' + e.sessionId;
    const ref = spanKey(e);
    const point = (kind, label, id = ref) => p.spans.push({ kind, label, lane: 'unus', start: t, end: t, id });
    switch (e.type) {
      case 'turn_event': {
        const phase = {
          start: 'Started turn',
          update: 'Updated turn',
          complete: 'Completed turn',
        }[e.phase];
        if (e.phase === 'complete') point('ingest', 'Ingest', turn?.id);
        activity(
          e,
          turn?.id || ref,
          `<b>${AGM[e.agent].name}</b> · ${phase} <code>${esc(label)}</code> ${esc(turn?.intent || '')}`,
          turn ? turn.files.length + (turn.files.length === 1 ? ' file' : ' files') : '',
          e.agent,
        );
        break;
      }
      case 'curate_start':
      case 'brief_start': {
        const curate = e.type === 'curate_start';
        const route = target ? ' → ' + AGM[target].badge : '';
        const text = curate ? 'Curation' : 'Brief' + route;
        open.set(key, {
          id: ref,
          kind: curate ? 'curate' : 'brief',
          lane: 'unus',
          start: t,
          end: null,
          label: text,
        });
        if (turn) turn.result = 'Curating';
        activity(e, ref, curate ? 'Started curation' : 'Started brief' + route);
        break;
      }
      case 'curate_done':
      case 'brief_ready':
      case 'brief_silent': {
        const startId = open.get(key)?.id;
        const id = e.id ? briefKey(e) : startId || ref;
        completed.set(ref, id);
        open.delete(key);
        if (turn) turn.result = e.written.length ? 'Curated' : stateLabel('silent');
        if (startId) {
          const start = p.events.findLast((row) => row.ref === startId);
          if (start) {
            start.ref = id;
            start.doc = e.written?.[0];
          }
        }
        const text =
          e.type === 'curate_done'
            ? 'Distilled context · ' +
              esc(label) +
              ' ' +
              e.written.map((x) => '<code data-doc="' + esc(x) + '">' + esc(x) + '</code>').join(' ')
            : 'Brief ' + esc(briefLabel(e.id)) + (target ? ' → ' + AGM[target].name : '');
        activity(
          e,
          id,
          text,
          e.changes ? e.changes.map(delta).join(' ') : stateTxt(e.id ? 'ready' : 'silent'),
        );
        break;
      }
      case 'brief_claimed':
      case 'brief_echoed':
        activity(
          e,
          briefKey(e),
          (e.cold ? 'Cold start' : 'Brief') + ' <code>' + esc(briefLabel(e.id)) + '</code>',
          stateTxt(e.type.slice(6)),
          target || 'unus',
        );
        break;
      case 'briefs_invalidated':
        if (e.count) {
          point('inval', 'Invalidated ' + e.count);
          activity(e, ref, 'Invalidated ' + e.count + (e.count === 1 ? ' stale brief' : ' stale briefs'), stateTxt('invalidated'));
        }
        break;
      case 'doc_updated':
        point('manual', 'Manual edit');
        p.spans.at(-1).doc = e.path;
        activity(e, ref, 'Manual edit' + ' <code>' + esc(e.path) + '</code>', delta(e), null);
        break;
    }
  }
  for (const e of spans.filter(shown)) {
    const curate = e.type === 'curate_done',
      target = sessions.get(e.sessionId);
    const id = completed.get(spanKey(e)) || spanKey(e);
    p.spans.push({
      kind: curate ? 'curate' : 'brief',
      lane: 'unus',
      start: sec(e.atMs - e.durationMs),
      end: sec(e.atMs),
      id,
      doc: e.written?.[0],
      label: curate ? 'Curation' : e.id ? 'Brief → ' + (AGM[target]?.badge || '') : 'Brief · Silent',
      changes: e.changes,
    });
  }
  p.spans.push(...open.values());
  p.earliest = Math.min(NOW, ...p.spans.map((s) => s.start), ...p.dels.map((d) => d.t));
  for (const event of globals) p.events.push({ ...event, html: event.label() });
  p.events.reverse().sort((a, b) => b.t - a.t);
  return p;
}

function waitText(d) {
  if ((d.invAt === d.t && d.state === 'invalidated') || d.state === 'expired') return '—';
  return Math.max(0, (d.claimAt ?? d.invAt ?? NOW) - d.t).toFixed(1) + 's';
}
function tipHtml({ k, o }) {
  const row = (key, val) => `<div class="row"><span>${key}</span><span>${esc(val)}</span></div>`;
  const title = (t) => `<div class="tt">${esc(t)}</div>`;
  if (k === 'del')
    return (
      title(briefLabel(o.bid) + ' · ' + stateLabel(o.state)) +
      row('Target', AGM[o.target].name) +
      row('Created', clock(o.t)) +
      row('Wait', waitText(o)) +
      '<div class="sum">' +
      md(o.summary) +
      '</div>'
    );
  const duration = row(
    'Duration',
    Math.max(0, (o.end ?? NOW) - o.start).toFixed(2) + 's' + (o.end == null ? ' · In progress' : ''),
  );
  if (o.kind === 'turn')
    return (
      title(AGM[o.agent].name + ' · Turn #' + o.no) +
      row('Intent', o.intent) +
      row('Files', o.files.join(', ')) +
      row('Tools', o.tools.join(', ')) +
      duration +
      row('Result', o.result)
    );
  return (
    title(o.label) +
    row('Started', clock(o.start)) +
    duration +
    (o.changes || []).map((r) => row(esc(r.path), '+' + r.added + ' −' + r.deleted)).join('')
  );
}
cv.addEventListener('click', () => {
  if (!tipHit) return;
  const { o } = tipHit;
  if (o.doc) openDoc(o.doc);
  if (view.dels.some((d) => d.id === o.id)) {
    showBrief(o.id);
    setLeft('briefs');
  } else setLeft(o.id.startsWith('t:') ? 'turns' : 'feed');
  renderLeft();
  highlightRows(o.id);
  $('#left .hl')?.scrollIntoView({ container: 'nearest', block: 'center' });
});

function refreshLanes() {
  for (const id of laneIds) {
    const el = $('#st-' + id),
      lane = el.closest('.lane');
    const on = id === 'unus' ? status && !status.paused : selected()?.agents.includes(id);
    lane.setAttribute('aria-checked', String(!!on));
    lane.classList.toggle('on', !!on);
    lane.classList.toggle('off', !on);
    const live = view.spans.find((s) => s.lane === id && s.end == null);
    const n = view.dels.filter((d) => d.target === id && d.state === 'ready').length;
    el.classList.toggle('live', !!live && !!on);
    el.textContent = !on
      ? id === 'unus'
        ? status
          ? 'Paused'
          : 'Disconnected'
        : 'Disabled'
      : live
        ? (id === 'unus' ? live.label : 'Turn #' + live.no) + ' · ' + mmss(Math.max(0, NOW - live.start))
        : n
          ? 'Idle · ' + n + ' pending'
          : 'Idle';
  }
}
function renderLeft() {
  const L = $('#left'),
    before = L.scrollTop,
    count = L.querySelectorAll('.ev').length;
  $('#cFeed').textContent = view.events.length;
  $('#cBriefs').textContent = view.dels.length;
  $('#cTurns').textContent = view.turns.length;
  if (!selected()) {
    L.innerHTML = status
      ? `<div class="empty">No projects yet. Unus collects activity only from folders and agents you approve.<br><button class="primary" id="first">Add your first project</button></div>`
      : `<div class="empty">Connecting to local Unus…</div>`;
    if ($('#first')) $('#first').onclick = openModal;
    return;
  }
  if (leftTab === 'feed') {
    L.innerHTML =
      view.events.map((e, i) => evRow(e, count > 0 && i < view.events.length - count)).join('') ||
      `<div class="empty">Waiting for the first turn.</div>`;
    if (count && before > 4 && view.events.length)
      L.scrollTop = before + L.querySelector('.ev').offsetHeight * (view.events.length - count);
  } else if (leftTab === 'briefs') {
    L.innerHTML =
      `<div class="th br-grid"><span>Brief</span><span>Route</span><span>Status</span><span>Wait</span><span>Content</span></div>` +
      (view.dels
        .map(
          (d, i) =>
            `<button class="br-row br-grid" data-r="${esc(d.id)}">
        <span class="cell m">${esc(briefLabel(d.bid))}</span><span class="route">${AGM[d.source]?.badge || 'UN'} <i>→</i>${AGM[d.target].badge}</span>
        <span class="chip">${stateTxt(d.state)}</span><span class="cell m" data-wait="${i}">${waitText(d)}</span>
        <span class="cell">${md(d.summary)}</span></button>`,
        )
        .join('') || `<div class="empty">No briefs yet.</div>`);
  } else {
    L.innerHTML =
      `<div class="th tr-grid"><span>Time</span><span></span><span>Turn</span><span>Intent</span><span>Files</span><span>Result</span></div>` +
      (view.turns
        .map(
          (
            r,
          ) => `<div class="tr-row tr-grid" data-r="${esc(r.id)}" title="${esc(r.turnId + ' · ' + r.tools.join(', '))}">
        <span class="cell m">${clock(r.start)}</span><span class="who">${AGM[r.agent].badge}</span>
        <span class="cell m">#${r.no}</span><span class="cell" title="${esc(r.intent)}">${esc(r.intent)}</span>
        <span class="files" title="${esc(r.files.join(', '))}">${esc(r.files.join(', '))}</span><span class="chip">${r.result}</span></div>`,
        )
        .join('') || `<div class="empty">No turns ingested yet.</div>`);
  }
  highlightRows(hover);
}
function highlightRows(id) {
  for (const el of document.querySelectorAll('#left [data-r]'))
    el.classList.toggle('hl', !!id && el.dataset.r === id);
}
$('#left').onmouseover = (e) => {
  hover = e.target.closest('[data-r]')?.dataset.r || null;
};
$('#left').onmouseleave = () => {
  hover = null;
  highlightRows(null);
};
$('#left').onclick = (e) => {
  const doc = e.target.closest('[data-doc]')?.dataset.doc;
  const ref = e.target.closest('[data-r]')?.dataset.r;
  if (doc) openDoc(doc);
  else if (ref?.startsWith('b:')) {
    if (view.dels.some((d) => d.id === ref)) showBrief(ref);
    else toast('This brief is no longer among the 50 most recent briefs.');
  }
};

// Keep the editor mounted across snapshots. A write from another session must
// neither move focus to a new tab nor silently replace a draft.
// These two paths only affect presentation when present in the snapshot.
const overview = 'OVERVIEW.md';
const cold = '.cold-start.txt';
let activeDoc,
  editing,
  follow = true;
const revisions = new Map();
const drafts = new Map();
const docByPath = (path) => view.docs.find((d) => d.path === path);
const docsVisible = () => !panel.inert && panel.dataset.mode === 'docs';

function updateDocsButton() {
  const button = $('#docsBtn');
  button.textContent = 'Docs (' + view.docs.length + ')';
  button.classList.toggle('writing', view.docs.some(({ path }) => revisions.has(path)));
  button.setAttribute('aria-expanded', String(docsVisible()));
}

function buildTree() {
  const root = new Map();
  for (const { path } of view.docs) {
    if (path === cold) continue;
    const parts = path.split('/');
    const file = parts.pop();
    let folder = root;
    for (const name of parts) {
      if (!folder.has(name)) folder.set(name, new Map());
      folder = folder.get(name);
    }
    folder.set(file, path);
  }
  return root;
}

function fileRow(path, label) {
  const classes = [path === cold ? 'snapshot' : '', revisions.has(path) ? 'writing' : ''];
  return `<button class="${classes.join(' ')}" data-doc="${esc(path)}" title="${esc(path)}"
    aria-current="${path === activeDoc}">${esc(label)}</button>`;
}

function renderDocTree() {
  updateDocsButton();
  const tree = $('#docTree');
  const collapsed = new Set(Array.from(tree.querySelectorAll('details:not([open])'), el => el.dataset.folder));
  const current = docByPath(activeDoc)?.path || '';
  const reveal = tree.dataset.active !== current;
  tree.dataset.active = current;
  function rows(folder, prefix = '') {
    const rank = ([name, value]) =>
      !prefix && name === overview && typeof value === 'string' ? 0 : value instanceof Map ? 1 : 2;
    return [...folder]
      .sort((a, b) => rank(a) - rank(b) || a[0].localeCompare(b[0]))
      .map(([name, value]) => {
        if (typeof value === 'string') return fileRow(value, name);
        const path = prefix + name + '/';
        const open = !collapsed.has(path) || (reveal && activeDoc?.startsWith(path));
        return `<details data-folder="${esc(path)}" ${open ? 'open' : ''}>
          <summary>${esc(name)}/</summary>${rows(value, path)}</details>`;
      })
      .join('');
  }
  tree.innerHTML = rows(buildTree()) + (docByPath(cold) ? fileRow(cold, 'Cold-start snapshot') : '');
  const toggle = $('#treeToggle');
  toggle.textContent = current || (editing ? 'New · ' + activeDoc : 'Files');
  toggle.title = activeDoc || '';
  toggle.disabled = !view.docs.length;
  tree.hidden = toggle.disabled || toggle.getAttribute('aria-expanded') === 'false';
  if (reveal && docsVisible())
    tree.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', container: 'nearest' });
  $('#newDoc').disabled = !selected() || !!editing;
  $('#editBtn').hidden = !editing && (!activeDoc || activeDoc === cold);
  $('#editBtn').textContent = editing ? 'Save' : 'Edit';
  $('#cancelEdit').hidden = !editing;
}
async function openDoc(path) {
  if (!docByPath(path)) return toast('This document no longer exists.');
  if (editing && path !== activeDoc && !(await saveEdit())) {
    showPanel('docs');
    return;
  }
  const changed = path !== activeDoc;
  activeDoc = path;
  showPanel('docs');
  if (changed) {
    $('#docWrap').scrollTop = 0;
    renderDoc();
  }
}
$('#docsBtn').onclick = () => showPanel('docs');
$('#treeToggle').onclick = () => {
  const tree = $('#docTree');
  tree.hidden = !tree.hidden;
  $('#treeToggle').setAttribute('aria-expanded', String(!tree.hidden));
};
$('#docTree').onclick = (e) => {
  const file = e.target.closest('[data-doc]');
  if (file) openDoc(file.dataset.doc);
};
$('#newDoc').onclick = () => {
  $('#newDocForm').hidden = false;
  $('#newPath').focus();
};
$('#cancelNew').onclick = () => {
  $('#newDocForm').hidden = true;
  $('#newPath').value = '';
};
$('#newDocForm').onsubmit = (e) => {
  e.preventDefault();
  const path = $('#newPath').value.trim();
  if (
    !path.endsWith('.md') ||
    path.includes('\\') ||
    path.includes(':') ||
    path.split('/').some((part) => !part || part.endsWith('.') || part.endsWith(' '))
  )
    return toast('Enter a valid relative Markdown path ending in .md.');
  if (view.docs.some((d) => d.path.toLowerCase() === path.toLowerCase()))
    return toast('This document already exists. Open it from the tree.');
  beginEdit(path);
};
$('#followBtn').onclick = () => {
  follow = !follow;
  $('#followBtn').setAttribute('aria-pressed', String(follow));
  $('#followTg').classList.toggle('on', follow);
};
// Align repeated lines in short edits. Bound the matrix for large rewrites.
function renderDiff(old, content, line) {
  const split = (s) => (s ? s.replace(/\r?\n$/, '').split(/\r?\n/) : []);
  const next = split(content);
  if (old == null) return next.map((text) => line(text, '')).join('');
  const before = split(old);
  let i = 0;
  while (i < before.length && before[i] === next[i]) i++;
  let end = before.length,
    stop = next.length;
  while (end > i && stop > i && before[end - 1] === next[stop - 1]) {
    end--;
    stop--;
  }
  const html = next.slice(0, i).map((text) => line(text, ''));
  const a = before.slice(i, end),
    b = next.slice(i, stop);
  const width = b.length + 1,
    cells = (a.length + 1) * width;
  if (cells <= 1000000 && a.length && b.length) {
    const kept = new Uint32Array(cells);
    for (let x = a.length - 1; x >= 0; x--) {
      for (let y = b.length - 1; y >= 0; y--) {
        const k = x * width + y;
        kept[k] = a[x] === b[y] ? 1 + kept[k + width + 1] : Math.max(kept[k + 1], kept[k + width]);
      }
    }
    let x = 0,
      y = 0;
    while (x < a.length || y < b.length) {
      const k = x * width + y;
      if (a[x] === b[y]) {
        html.push(line(b[y++], ''));
        x++;
      } else if (y === b.length || (x < a.length && kept[k + width] >= kept[k + 1])) {
        html.push(line(a[x++], 'struck'));
      } else html.push(line(b[y++], 'added'));
    }
  } else {
    for (const text of a) html.push(line(text, 'struck'));
    for (const text of b) html.push(line(text, 'added'));
  }
  for (const text of next.slice(stop)) html.push(line(text, ''));
  return html.join('');
}
function renderDoc() {
  if (!editing && !docByPath(activeDoc))
    activeDoc = docByPath(overview)?.path ?? view.docs.find((d) => d.path !== cold)?.path ?? view.docs[0]?.path;
  renderDocTree();
  if (editing) {
    $('#docMeta').textContent = 'Editing · Saving invalidates pending briefs';
    return;
  }
  const d = docByPath(activeDoc),
    wrap = $('#docWrap');
  $('#docMeta').textContent = d
    ? 'Updated ' + new Date(d.mtimeMs).toLocaleString(document.documentElement.lang) + (activeDoc === cold ? ' · Read-only' : '')
    : '';
  if (!d) {
    wrap.innerHTML = `<div class="empty">No shared docs yet. Click + New to create one.</div>`;
    return;
  }
  if (activeDoc === cold) {
    wrap.innerHTML =
      '<div class="cold">' +
      esc(d.content) +
      `</div><div class="cold-note">Injected when a new session first triggers a hook.</div>`;
    return;
  }
  const old = revisions.get(activeDoc)?.content;
  function line(text, st) {
    const kind = lineKind(text),
      g = st === 'added' ? '+' : st === 'struck' ? '−' : kind === 'li' ? '·' : '';
    const body = text.slice({ h1: 2, h2: 3, li: 2 }[kind] || 0);
    return `<div class="ln ${kind} ${st}"><span class="g">${g}</span><span class="b">${md(body)}</span></div>`;
  }
  wrap.innerHTML = '<div id="doc">' + renderDiff(old, d.content, line) + '</div>';
  if (follow && docsVisible() && old != null)
    $('#doc .added, #doc .struck')?.scrollIntoView({
      container: 'nearest',
      block: 'nearest',
      behavior: 'smooth',
    });
}
function syncDocs(previous, initial) {
  const changed = view.docs.filter((d) => {
    const old = previous.find((x) => x.path === d.path);
    return !old || old.content !== d.content || old.mtimeMs !== d.mtimeMs;
  });
  if (!initial && !changed.length && previous.length === view.docs.length) return;
  if (!initial) {
    for (const d of changed) {
      clearTimeout(revisions.get(d.path)?.timer);
      const timer = setTimeout(() => {
        revisions.delete(d.path);
        if (activeDoc === d.path) renderDoc();
        else renderDocTree();
      }, 4500);
      revisions.set(d.path, { timer, content: previous.find((x) => x.path === d.path)?.content ?? '' });
    }
    const latest = changed
      .filter((d) => d.path !== cold)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (follow && docsVisible() && !editing && latest && latest.path !== activeDoc) {
      activeDoc = latest.path;
      $('#docWrap').scrollTop = 0;
    }
    if (docByPath(activeDoc) && !changed.some((d) => d.path === activeDoc)) return renderDocTree();
  }
  renderDoc();
}
$('#editBtn').onclick = () => {
  if (editing) return saveEdit();
  beginEdit(activeDoc, docByPath(activeDoc).content);
};
function beginEdit(path, original, text = original ?? '', expectedMtimeMs = docByPath(path)?.mtimeMs ?? null) {
  $('#cancelNew').click();
  activeDoc = path;
  editing = { id: selectedId, path, content: original, expectedMtimeMs };
  $('#docWrap').innerHTML = '<textarea class="editor" id="ed" spellcheck="false"></textarea>';
  $('#ed').value = text;
  $('#ed').focus();
  renderDoc();
}
$('#cancelEdit').onclick = () => {
  editing = null;
  renderDoc();
};
async function saveEdit() {
  if (!editing || editing.saving) return false;
  const { id, content: original } = editing,
    content = $('#ed').value;
  if (original === undefined && !content.trim()) {
    toast('Enter some text before saving.');
    return false;
  }
  if (content === original?.replaceAll('\r\n', '\n')) {
    editing = null;
    renderDoc();
    return true;
  }
  if (id !== selectedId || original !== docByPath(activeDoc)?.content) {
    toast('The document changed. Copy your draft, cancel and reopen the editor.');
    return false;
  }
  const draft = editing;
  draft.saving = true;
  $('#ed').readOnly = true;
  $('#cancelEdit').disabled = true;
  try {
    await api('projects/' + id + '/doc', 'POST', { path: activeDoc, content, expectedMtimeMs: draft.expectedMtimeMs });
    await refresh();
    if (editing !== draft) return false;
    editing = null;
    toast('Saved ' + activeDoc);
    renderDoc();
    return true;
  } catch (error) {
    toast(error.message);
    if (error.status === 409) await refresh();
    return false;
  } finally {
    draft.saving = false;
    if ($('#ed')) $('#ed').readOnly = false;
    $('#cancelEdit').disabled = false;
  }
}

// Project controls
function renderProjects() {
  const q = search.value.trim().toLowerCase();
  $('#projects').innerHTML =
    projects
      .filter((p) => [p.name, ...p.paths].some((s) => s.toLowerCase().includes(q)))
      .map((p) => {
        const badges = AG.filter((a) => p.agents.includes(a.id))
          .map((a) => `<span title="${a.name}">${a.badge}</span>`)
          .join('');
        return `<button class="project" aria-current="${p.id === selectedId}" data-project="${esc(p.id)}" title="${esc([p.name, ...p.paths].join('\n'))}">
        <span class="name">${esc(p.name)}</span><span class="ags">${badges}</span>
        <span class="path-label"><bdi dir="ltr">${esc(p.paths[0])}</bdi></span></button>`;
      })
      .join('') || (q ? `<div class="empty">No matching projects</div>` : '');
}

const panel = $('#panel');
const panelTitle = (mode) => ({
  docs: 'Shared docs',
  brief: 'Brief',
  settings: 'Project settings',
  model: 'Model Settings',
  hooks: 'Hooks & MCP',
})[mode];
let briefId;
function showPanel(mode, body = '') {
  const docs = mode === 'docs';
  panel.dataset.mode = mode;
  $('#panelTitle').textContent = panelTitle(mode);
  $('#docs').hidden = $('#docTools').hidden = !docs;
  $('#details').hidden = docs;
  $('#details').innerHTML = body;
  $('#details').scrollTop = 0;
  panel.inert = false;
  panel.classList.add('open');
  $('#panelToggle').setAttribute('aria-expanded', 'true');
  if (docs) renderDocTree();
  else updateDocsButton();
}
function closePanel() {
  if (panel.dataset.mode === 'model' && $('#apiKey')) $('#apiKey').value = '';
  if (panel.contains(document.activeElement)) $('#panelToggle').focus();
  panel.inert = true;
  panel.classList.remove('open');
  $('#panelToggle').setAttribute('aria-expanded', 'false');
  updateDocsButton();
}
$('#closePanel').onclick = closePanel;
$('#panelToggle').onclick = () => {
  if (!panel.inert) closePanel();
  else if (panel.dataset.mode === 'model') openModel();
  else if (panel.dataset.mode === 'hooks') showHooks();
  else if (panel.dataset.mode === 'settings') openSettings();
  else if (panel.dataset.mode === 'brief' && view.dels.some((d) => d.id === briefId)) showBrief(briefId);
  else showPanel('docs');
};

const handle = $('#handle');
function resizePanel(width) {
  panel.style.setProperty('--width', Math.max(420, Math.min(720, width)) + 'px');
}
handle.onpointerdown = (e) => {
  if (e.button !== 0) return;
  handle.setPointerCapture(e.pointerId);
  panel.classList.add('resizing');
};
handle.onpointermove = (e) => {
  if (handle.hasPointerCapture(e.pointerId)) resizePanel(innerWidth - e.clientX);
};
handle.onlostpointercapture = () => panel.classList.remove('resizing');
handle.ondblclick = () => panel.style.removeProperty('--width');
handle.onkeydown = (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  resizePanel(panel.offsetWidth + (e.key === 'ArrowLeft' ? 24 : -24));
};

async function copyText(text) {
  try {
    await window.desktop.copyText(text);
    toast('Copied');
  } catch {
    toast('Could not copy to the clipboard.');
  }
}
function showHooks() {
  if (!status) return toast('Unus is disconnected.');
  const snippets = [];
  function block(label, config) {
    if (config == null) return '';
    const text = typeof config === 'string' ? config : JSON.stringify(config, null, 2);
    const i = snippets.push(text) - 1;
    return `<div class="path"><span class="grow">${label}</span>
      <button class="btn line" data-copy="${i}">Copy</button></div><pre>${esc(text)}</pre>`;
  }
  showPanel('hooks', Object.entries(status.hooks).map(([id, config]) =>
    `<section class="fl"><strong>${AGM[id].name}</strong>
      ${block(config.plugin ? 'Push · Plugin' : 'Push · Hook', config)}
      ${block('Pull · MCP · ' + (typeof status.mcp?.[id] === 'string' ? 'TOML' : 'JSON'), status.mcp?.[id])}</section>`
  ).join(''));
  for (const button of document.querySelectorAll('[data-copy]'))
    button.onclick = () => copyText(snippets[button.dataset.copy]);
}
$('#hookBtn').onclick = showHooks;

function showBrief(id) {
  briefId = id;
  showPanel(
    'brief',
    `<div id="briefMeta"></div>
    <section class="fl payload"><div class="path">
      <strong class="grow">Source</strong><button class="btn line" id="copyBrief">Copy</button>
    </div><pre></pre></section>`,
  );
  $('#copyBrief').onclick = () => copyText($('.payload pre').textContent);
  refreshBrief();
}
function refreshBrief() {
  if (panel.inert || panel.dataset.mode !== 'brief') return;
  const d = view.dels.find((b) => b.id === briefId);
  if (!d) return closePanel();
  const stamp = (ms) => new Date(ms).toLocaleString(document.documentElement.lang, { hour12: false });
  const metadata = `<h2>${AGM[d.source]?.name || 'Unus'} <span>→</span> ${AGM[d.target].name}</h2>
    <dl><dt>Brief ID</dt><dd title="${esc(d.bid)}">${esc(briefLabel(d.bid))}</dd>
    <dt>Status</dt><dd>${stateTxt(d.state)}</dd>
    <dt>Created</dt><dd>${stamp(d.createdMs)}</dd>
    <dt>Claimed</dt><dd>${d.claimedMs ? stamp(d.claimedMs) : '—'}</dd>
    ${d.echoedMs ? `<dt>Delivered</dt><dd>${stamp(d.echoedMs)}</dd>` : ''}</dl>`;
  $('#briefMeta').innerHTML = metadata;
  const pre = $('.payload pre');
  if (pre.textContent !== d.body) pre.textContent = d.body;
}

function renderAgents() {
  const p = selected();
  if (!p || !$('#agents')) return;
  if (!$('#agents').children.length) {
    $('#agents').innerHTML = AG.map(
      (a) =>
        `<button class="arow" data-a="${a.id}"><span class="badge">${a.badge}</span>
      <span class="grow">${a.name}<span class="d"></span></span><span class="tg"></span></button>`,
    ).join('');
  }
  for (const button of $('#agents').children) {
    const on = p.agents.includes(button.dataset.a);
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.querySelector('.d').textContent = on ? 'Collect turns and receive briefs' : 'Hidden · No collection or injection';
  }
  $('#agents').onclick = (e) => {
    const b = e.target.closest('[data-a]');
    if (b) toggleAgent(b.dataset.a);
  };
}
async function pick() {
  try {
    return await window.desktop.pickFolder();
  } catch {
    toast('Could not open the folder picker.');
  }
}
function appendPath(value) {
  const row = document.createElement('div');
  row.className = 'path';
  row.innerHTML =
    `<input class="inp m" placeholder="Absolute path"><button class="btn">Choose folder</button><button class="btn">Remove</button>`;
  const input = row.firstElementChild;
  input.value = value;
  row.querySelector('button').onclick = async () => {
    input.value = (await pick()) || input.value;
  };
  row.lastElementChild.onclick = () => {
    if ($('#paths').children.length > 1) row.remove();
    else toast('Keep at least one path.');
  };
  $('#paths').append(row);
}
function openSettings() {
  const p = selected();
  if (!status) return toast('Unus is disconnected.');
  if (!p) return openModal();
  if (!panel.inert && panel.dataset.mode === 'settings') return;
  showPanel(
    'settings',
    `<div class="fl"><label>Name</label><input class="inp" id="sName" value="${esc(p.name)}"></div>
    <div class="fl"><label>Managed paths</label><div class="fl" id="paths"></div>
    <button class="btn line" id="addPath">+ Add path or worktree</button></div>
    <button class="primary" id="apply">Save name and paths</button>
    <div class="fl"><label>Participating agents</label><div id="agents"></div></div>
    <div class="fl"><label>Project data</label><div class="mono">${esc(status.dataDir + '/projects/' + p.id + '/')}</div></div>
    <button class="danger" id="rmProj">Remove project</button>`,
  );
  p.paths.forEach(appendPath);
  renderAgents();
  $('#addPath').onclick = () => appendPath('');
  $('#apply').onclick = () =>
    mutate('PATCH', {
      name: $('#sName').value.trim(),
      paths: Array.from(document.querySelectorAll('#paths input'), (el) => el.value.trim()),
    });
  $('#rmProj').onclick = () => {
    if (confirm('Remove ' + p.name + '? Collection and injection will stop. Existing project data will be kept.')) mutate('DELETE');
  };
}
$('#pick').onclick = async () => {
  const path = await pick();
  if (!path) return;
  $('#mPath').value = path;
  $('#mName').value ||= path.split(/[\\/]/).pop();
};
$('#mCancel').onclick = closeModal;
$('#mOk').onclick = () => {
  const name = $('#mName').value.trim(),
    path = $('#mPath').value.trim();
  if (!name) return $('#mName').focus();
  if (!path) return $('#mPath').focus();
  mutate('POST', { name, paths: [path], agents: Object.keys(mSel).filter((k) => mSel[k]) });
};
function toggleAgent(id) {
  const p = selected();
  if (!p) return openModal();
  const agents = new Set(p.agents);
  if (agents.has(id)) agents.delete(id);
  else agents.add(id);
  mutate('PATCH', { agents: [...agents] });
}
let mutating = false;
async function mutate(method, data) {
  if (mutating) return toast('Still saving the previous change.');
  mutating = true;
  const p = selected();
  try {
    if (method !== 'PATCH' || data.paths) {
      if (editing && !(await saveEdit())) return;
    }
    if (method !== 'POST') {
      const latest = (await api('projects'))[p.index];
      if (
        latest?.id !== p.id ||
        latest.name !== p.name ||
        latest.agents.join() !== p.agents.join() ||
        JSON.stringify(latest.paths) !== JSON.stringify(p.paths)
      ) {
        await refresh();
        throw Error('Project settings changed. Reopen settings.');
      }
    }
    const path = method === 'POST' ? 'projects' : 'projects/' + p.index;
    const { id } = await api(path, method, data);
    if (method === 'POST') {
      closeModal();
      if (!search.hidden) toggleSearch(false);
    }
    if (method !== 'PATCH' || data.paths) closePanel();
    await refresh(id);
    toast(method === 'DELETE' ? 'Project removed' : 'Project settings saved');
  } catch (error) {
    toast(error.message);
  } finally {
    mutating = false;
  }
}
async function toggleDaemon() {
  if (!status) return;
  try {
    const { paused } = await api(status.paused ? 'daemon/resume' : 'daemon/pause', 'POST');
    updateStatus({ ...status, paused });
  } catch (error) {
    toast(error.message);
  }
}
$('#daemonBtn').onclick = toggleDaemon;
$('#model').onclick = () => openModel();

async function openModel(tab) {
  showPanel('model', '<p id="modelLoading">Loading settings…</p>');
  const loading = $('#modelLoading');
  let data;
  try {
    data = await api('model');
  } catch {
    loading.textContent = 'Cannot load model settings. Reconnect to Unus and try again.';
    return;
  }
  if (!loading.isConnected || panel.inert) return;
  const subscription = 'openai-oauth';
  const mode = tab || (data.active === 'collect' && !data.model ? subscription : data.authMode);
  const oauth = mode === subscription;
  const connected = data.oauth.connected;
  const current = data.authMode === mode;
  showPanel('model', `
    <div class="model-tabs">
      <button id="subTab" aria-pressed="${oauth}">OpenAI Subscription</button>
      <button id="apiTab" aria-pressed="${!oauth}">API Protocol</button>
    </div>
    <form id="modelForm" autocomplete="off">
      ${oauth ? `
        <p class="${connected ? 'connected' : ''}">${connected ? 'Connected to ChatGPT' : 'Not connected'}</p>
        <label>Client ID<input id="clientId" placeholder="${data.oauth.hasClientId ? 'Use configured ID' : 'Register Unus automatically'}"
          pattern="[a-zA-Z0-9._~\\-]{1,256}" maxlength="256" ${connected ? 'disabled' : ''}>
          <small>${connected ? 'Sign out to change the registered client.' : 'Leave blank to use the configured ID or register this installation. Use only your own client ID.'}</small></label>
      ` : `
        <label>Protocol<select id="protocol">
          <option value="openai-responses">OpenAI Responses</option>
          <option value="openai-chat">OpenAI Chat</option>
          <option value="anthropic-messages">Anthropic Messages</option>
        </select></label>
        <label>Base URL<input type="url" id="baseUrl" placeholder="Optional · https://example.com/v1" value="${esc(data.baseUrl || '')}"></label>
      `}
      <label>Model<input id="modelName" placeholder="${oauth ? 'gpt-6.2-sol' : 'Protocol default'}" value="${esc(current && data.backend !== 'mock' ? data.model || '' : '')}"></label>
      ${oauth ? '' : `<label>API Key<input type="password" id="apiKey" autocomplete="new-password"
        placeholder="${data.hasApiKey ? 'Saved · leave blank to keep' : 'Optional for local servers'}">
        <small>Enter a new key when changing protocol or endpoint.</small></label>`}
      <small>Enabled models receive selected context from your projects.</small>
      <button class="btn apply" id="applyModel">${oauth && !connected ? 'Sign in with ChatGPT' : 'Save & Apply'}</button>
      ${oauth && connected ? '<button type="button" class="btn line" id="signOut">Sign out</button>' : ''}
      <p role="status" id="modelNotice"></p>
    </form>`);
  if (!oauth && current && data.backend !== 'mock') $('#protocol').value = data.backend;
  $('#subTab').onclick = () => openModel(subscription);
  $('#apiTab').onclick = () => openModel('api-key');
  const form = $('#modelForm'), notice = $('#modelNotice'), apply = $('#applyModel');
  const error = message => {
    notice.className = 'error';
    notice.textContent = message;
    apply.disabled = false;
  };
  async function poll() {
    apply.disabled = true;
    notice.textContent = 'Waiting for approval in your browser…';
    try {
      while (form.isConnected && !panel.inert) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        const result = await api('model');
        if (result.pending) continue;
        if (result.failed || !result.oauth.connected) throw Error();
        await refresh();
        if (form.isConnected && !panel.inert) await openModel(subscription);
        return;
      }
    } catch {
      error('Sign-in failed or timed out. Check your client ID and plan access, then retry.');
    }
  }
  if (oauth && data.pending) poll();
  if (!oauth) {
    const updateKey = () => {
      $('#apiKey').value = '';
      $('#apiKey').placeholder = 'Optional for local servers';
    };
    $('#protocol').onchange = $('#baseUrl').oninput = updateKey;
  }
  if ($('#signOut')) $('#signOut').onclick = async () => {
    try {
      await api('auth/openai/logout', 'POST');
      await refresh();
      if (form.isConnected && !panel.inert) await openModel(subscription);
    } catch { error('Unable to sign out. Check the daemon connection.'); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const model = $('#modelName').value.trim() || undefined;
    apply.disabled = true;
    notice.className = '';
    try {
      if (oauth && !connected) {
        const clientId = $('#clientId').value.trim() || undefined;
        const { authorizeUrl } = await api('auth/openai/start', 'POST', { clientId, model });
        await window.desktop.openOAuth(authorizeUrl);
        return poll();
      }
      await api('model', 'PUT', { authMode: mode, model, ...(oauth ? { backend: 'openai-responses' } : {
        backend: $('#protocol').value, baseUrl: $('#baseUrl').value.trim() || undefined,
        apiKey: $('#apiKey').value.trim() || undefined,
      }) });
      if (form.isConnected && !oauth) $('#apiKey').value = '';
      await refresh();
      if (form.isConnected && !panel.inert) closePanel();
    } catch {
      error(oauth ? 'Check your client ID and browser, then try again.' :
        'Check the model, URL and API key. Use HTTPS or a local loopback address.');
    }
  };
}

// Network and rendering
async function api(path, method = 'GET', body) {
  if (!connection) throw Error('Unus is disconnected.');
  const res = await fetch(connection.url + '/api/' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + connection.token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 409)
    throw Object.assign(Error('Save conflict. The file changed on disk. Copy your draft, cancel and reopen the editor.'), { status: 409 });
  if (!res.ok)
    throw Error(
      res.status === 400 ? 'Invalid request. Check the name, absolute path or document content.' : 'Unus HTTP ' + res.status,
    );
  return res.json();
}
function updateStatus(next) {
  if (next?.paused && !status?.paused) pauses.push([NOW, null]);
  if (!next?.paused && status?.paused) pauses.at(-1)[1] = NOW;
  status = next;
  if (status) {
    AG = status.agents;
    AGM = Object.fromEntries(AG.map(a => [a.id, a]));
    for (const a of AG) mSel[a.id] ??= a.defaultEnabled;
  }
  $('#daemonBtn').classList.toggle('off', !status || status.paused);
  $('#daemonTxt').textContent = !status ? 'Reconnecting…' : status.paused ? 'Paused' : 'Unus running';
  $('#model').textContent = status?.model || status?.provider || (status ? 'Ingest only' : '');
  $('#model').disabled = $('#daemonBtn').disabled = $('#hookBtn').disabled = !status;
  $('#daemonBtn').title = [status?.paused ? 'Resume Unus' : 'Pause Unus', status?.model].filter(Boolean).join('\n');
  refreshLanes();
}
// Serialize user navigation and SSE refreshes. A burst from the old project
// cannot supersede a requested selection or commit after a reconnect.
let serial = 0,
  initial = true,
  queue = Promise.resolve();
function refresh(preferred, full = true) {
  const ticket = serial;
  queue = queue.then(() => loadSnapshot(ticket, preferred, full));
  return queue;
}
async function loadSnapshot(ticket, preferred, full) {
  if (ticket !== serial || !connection) return;
  try {
    if (full) {
      const [state, list] = await Promise.all([api('status'), api('projects')]);
      if (ticket !== serial) return;
      updateStatus(state);
      projects = list;
      const id = projects.find((p) => p.id === (preferred || selectedId))?.id || projects[0]?.id;
      if (id !== selectedId) {
        selectedId = id;
        snapshot = undefined;
        view = empty();
        initial = true;
        if (!['model', 'hooks'].includes(panel.dataset.mode)) {
          closePanel();
          delete panel.dataset.mode;
          $('#details').replaceChildren();
        }
        hover = tipHit = null;
        for (const { timer } of revisions.values()) clearTimeout(timer);
        revisions.clear();
        activeDoc = undefined;
        $('#cancelNew').click();
        $('#treeToggle').setAttribute('aria-expanded', 'true');
        tip.classList.remove('show');
        $('#nowBtn').click();
        if (editing) {
          drafts.set(editing.id, { ...editing, text: $('#ed').value });
          editing = null;
          toast('Project removed. Your draft is available until you quit.');
        }
        $('#left').scrollTop = $('#docWrap').scrollTop = 0;
        renderLeft();
        renderDoc();
      }
      $('#projName').textContent = selected()?.name || 'Add project';
      $('#projPath').textContent = selected()?.paths[0] || '';
      $('#projPath').title = $('#projPath').textContent;
      $('#projName').title = $('#projName').textContent;
      buildLanes();
      renderProjects();
      renderAgents();
    }
    if (selected()) {
      const next = await api('projects/' + selectedId + '/snapshot');
      if (ticket !== serial) return;
      const previous = view.docs;
      snapshot = next;
      view = projectView(snapshot);
      syncDocs(previous, initial);
      refreshBrief();
      if (initial && drafts.has(selectedId)) {
        const draft = drafts.get(selectedId);
        drafts.delete(selectedId);
        showPanel('docs');
        beginEdit(draft.path, draft.content, draft.text, draft.expectedMtimeMs);
      }
      initial = false;
    } else renderDoc();
    renderLeft();
    renderStats();
    refreshLanes();
  } catch (error) {
    if (ticket === serial) {
      toast(error.message);
      retry();
    }
  }
}
let refreshTimer,
  needsList = false,
  pending = false;
function schedule(full) {
  needsList ||= full;
  pending = true;
  if (refreshTimer) return;
  refreshTimer = setTimeout(async () => {
    do {
      const full = needsList;
      needsList = false;
      pending = false;
      await refresh(undefined, full);
    } while (pending);
    refreshTimer = null;
  }, 50);
}
function receive(message) {
  const e = JSON.parse(message.data);
  if (e.type === 'daemon_state' || e.type === 'config_updated') {
    if (e.type === 'daemon_state' && status) updateStatus({ ...status, paused: e.paused });
    globals.unshift({
      t: sec(e.atMs),
      who: 'unus',
      label: () => e.type === 'config_updated' ? 'Project settings updated' : e.paused ? 'Paused' : 'Unus resumed',
    });
    globals.length = Math.min(40, globals.length);
    schedule(true);
  } else if (e.projectId === selectedId) schedule(false);
}
let retryTimer, connecting, generation = 0;
function retry(source = generation) {
  if (source !== generation) return;
  generation++;
  stream?.close();
  connection = null;
  serial++;
  updateStatus(null);
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => connect(true), 2000);
}
function connect(reconnecting = false) {
  connecting ??= openStream(reconnecting, ++generation).finally(() => {
    connecting = undefined;
  });
  return connecting;
}
async function openStream(reconnecting, source) {
  try {
    const next = await (reconnecting ? window.desktop.reconnect() : window.desktop.getConnection());
    if (source !== generation) return;
    connection = next;
    stream?.close();
    const { url, token, platform } = connection;
    document.body.dataset.platform = platform;
    stream = new EventSource(url + '/api/stream?token=' + encodeURIComponent(token));
    // Subscribe first so events arriving during the initial snapshot are not lost.
    stream.onopen = () => source === generation && schedule(true);
    stream.onerror = () => retry(source);
    for (const name of [
      'daemon_state',
      'config_updated',
      'turn_event',
      'curate_start',
      'curate_done',
      'briefs_invalidated',
      'brief_start',
      'brief_ready',
      'brief_silent',
      'brief_claimed',
      'brief_echoed',
      'doc_updated',
    ]) {
      stream.addEventListener(name, event => source === generation && receive(event));
    }
  } catch (error) {
    toast(error.message);
    retry(source);
  }
}

let lastUi = 0;
function loop(ts) {
  NOW = sec(Date.now());
  draw();
  if (ts - lastUi > 200) {
    lastUi = ts;
    refreshLanes();
    if (tipHit) {
      const latest = (tipHit.k === 'del' ? view.dels : view.spans).find(
        (o) => o.id === tipHit.o.id && o.kind === tipHit.o.kind,
      );
      if (latest) tipHit.o = latest;
      tip.innerHTML = tipHtml(tipHit);
    }
    for (const el of document.querySelectorAll('[data-wait]'))
      el.textContent = waitText(view.dels[el.dataset.wait]);
  }
  requestAnimationFrame(loop);
}
buildLanes();
$('#daemonTxt').textContent = 'Connecting…';
$('#projName').title = $('#projName').textContent = 'Add project';
renderProjects();
renderStats();
renderLeft();
renderDoc();
draw();
$('#panelTitle').textContent = panelTitle('docs');
new ResizeObserver(() => {
  resize();
  draw();
}).observe(cv);
requestAnimationFrame(loop);
connect();

// Just Add Z main script. Two roles:
//  - the studio window (3D view, tools, timeline, docked/floating toolbox)
//  - ?panel=toolbox: the toolbox alone in its own window (e.g. on a 2nd screen)
import { Viewer } from './viewer.js';
import { mountToolbox, doneSteps, mixamoUrl } from './toolbox.js';
import { startBridge } from './bridge.js';
import { openLink } from './link.js';
import { motionCheck } from './motioncheck.js';
import { createFx } from './fxpanel.js';
import { Pipeline, engineStatus, engineBalance, estimate, normalizeSteps, runJob, LOCAL_MODELS } from './pipeline.js';
import { icon } from './icons.js';
import { morph, fillRange } from './dom.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const EMBEDDED = /\bClaude\//.test(navigator.userAgent); // Claude's browser pane: no pop-up windows
const store = {
  get(k, d) { try { const v = localStorage.getItem('studio.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('studio.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const MODEL_EXT = /\.(glb|gltf|fbx|obj|bvh)$/i; // models, and motions (.fbx .bvh) for the model that is open
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const paint = () => Promise.race([new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))), sleep(150)]);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Math.round(n || 0).toLocaleString('en-US');
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const typing = e => !!(e.target && e.target.closest && e.target.closest('input[type=text],input:not([type]),textarea,select'));
const fileStem = s => String(s || 'model').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9 _()-]+/g, '_').trim() || 'model';
const isMixamo = u => /^https:\/\/www\.mixamo\.com\//.test(u || '');

const ENGINE_NAMES = { pixal3d: 'Pixal3D', trellis: 'TRELLIS.2', tripo: 'Tripo' };
const RIG_NAMES = { skintokens: 'SkinTokens', mixamo: 'Mixamo', tripo: 'Tripo' };
// Which download (setup_engines.py part) each free engine comes in.
const PART_OF = { pixal3d: '3d', trellis: '3d', views: '3d', skintokens: 'rig', video: 'video', pictures: 'pictures', kimodo: 'motion', llama: 'motion' };
const NO_COMFY = ['rig', 'motion']; // engine parts that do not run in ComfyUI
const DEFAULT_SUGGEST = [
  { label: 'Idle', query: 'idle' }, { label: 'Walking', query: 'walking' }, { label: 'Running', query: 'running' },
  { label: 'Jump', query: 'jump' }, { label: 'Punch', query: 'punching' }, { label: 'Dance', query: 'dancing' },
  { label: 'Wave', query: 'waving' }, { label: 'Death', query: 'dying' },
];
const SLOT_ORDER = ['front', 'back', 'left', 'right'];
const titled = s => String(s).replace(/(^|[\s_-])([a-z])/g, (m, a, b) => (a ? ' ' : '') + b.toUpperCase()).trim();

async function upload(file) {
  const r = await fetch('/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'X-Studio': '1' }, body: file });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Upload failed');
  return j;
}

function toastIn(box, text, { kind, action, ms } = {}, onAct) {
  const t = document.createElement('div');
  t.className = 'toast' + (kind === 'err' ? ' err' : '');
  const span = document.createElement('span');
  span.textContent = text;
  t.append(span);
  // "Show in folder" only for a file that is in a folder (a file the browser downloaded has no path)
  if (action && !(action.act && action.act.type === 'reveal' && !action.act.path)) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { t.remove(); onAct(action); };
    t.append(b);
  }
  box.append(t);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => t.remove(), ms || (action ? 10000 : kind === 'err' ? 8000 : 4500));
}

if (params.get('panel') === 'toolbox' || /^\/toolbox\/?$/.test(location.pathname)) panelMain();
else studioMain();

// =====================================================================
// Toolbox in its own window
// =====================================================================
function panelMain() {
  const owner = params.get('owner') || '';
  document.title = 'Toolbox · Just Add Z';
  document.body.classList.add('tb-only');
  const tb = $('toolbox');
  const toasts = document.createElement('div');
  toasts.id = 'ptoasts';
  document.body.replaceChildren(tb, toasts);
  $('tbHint').textContent = 'Own window · drag it to any screen';
  const body = $('tbBody');
  body.innerHTML = '<div class="waiting">Connecting to the 3D window…</div>';
  for (const b of tb.querySelectorAll('.acts button')) {
    const m = b.dataset.mode;
    if (m === 'window') { b.classList.add('on'); b.title = 'This is the toolbox window'; }
    if (m === 'dock') b.title = 'Put the toolbox back in the 3D window';
    if (m === 'float') b.title = 'Float it over the 3D view';
    if (m === 'hidden') b.title = 'Close and hide the toolbox';
  }
  if (!/^[A-Za-z0-9-]{4,64}$/.test(owner)) {
    body.innerHTML = '<div class="waiting"><b>Open the toolbox from the 3D window.</b><br>Use the pop-out button in its toolbox header.</div>';
    return;
  }
  let got = false, box = null;
  const link = openLink('main:' + owner, 'panel:' + owner, m => {
    if (m.type === 'state') { got = true; box.render(m.state); }
    else if (m.type === 'toast') toast(m.text, m);
    else if (m.type === 'close-panel') window.close();
    else if (m.type === 'hello-main') link.send({ type: 'hello' });
    else if (m.type === 'main-bye') { got = false; body.innerHTML = '<div class="waiting"><b>The 3D window was closed.</b><br>Open Just Add Z again; this window reconnects by itself.</div>'; }
  });
  const dispatch = action => {
    if (action.type === 'openUrl') { if (isMixamo(action.url)) window.open(action.url, '_blank', 'noopener'); return; }
    link.send({ type: 'action', action });
  };
  const toast = (text, opts) => toastIn(toasts, text, opts, a => dispatch(a.act));
  tb.querySelector('.acts').addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]');
    if (!b || b.dataset.mode === 'window') return;
    dispatch({ type: 'toolbox', mode: b.dataset.mode });
    setTimeout(() => window.close(), 400);
  });
  async function files(kind, list, slot) {
    if (kind === 'fxsheet' || kind === 'fxframes' || kind === 'fxvideo') {
      try {
        const items = [];
        for (const f of list) { const up = await upload(f); items.push({ url: up.url, path: up.path, name: f.name }); }
        dispatch(kind === 'fxsheet' ? { type: 'fxSheetUrl', url: items[0].url, name: items[0].name } : kind === 'fxvideo' ? { type: 'fxVideo', image: items[0].path, name: items[0].name } : { type: 'fxFramesUrls', items });
      } catch (e) { toast(e.message, { kind: 'err' }); }
      return;
    }
    for (const f of list) {
      try {
        const isImg = IMAGE_EXT.test(f.name) || /^image\//.test(f.type);
        if (kind === 'image' || isImg) {
          if (!isImg) throw new Error(f.name + ' is not a picture.');
          const up = await upload(f);
          dispatch({ type: 'image', slot: slot || 'auto', url: up.url, path: up.path, name: f.name });
        } else if (MODEL_EXT.test(f.name)) {
          const up = await upload(f);
          dispatch({ type: 'load', url: up.url, name: f.name, as: kind === 'anim' ? 'animation' : undefined });
        } else throw new Error(`Can't open ${f.name}. Use .glb .gltf .fbx .obj, a .bvh motion or a picture.`);
      } catch (e) { toast(e.message, { kind: 'err' }); }
    }
  }
  box = mountToolbox(body, { dispatch, files, isWindow: true });
  link.ready.then(() => link.send({ type: 'hello' }));
  // First time only: give the window a toolbox shape. After that the browser remembers where you put it.
  if (!store.get('tbwinSized', false)) {
    store.set('tbwinSized', true);
    if (window.outerWidth > 640 || window.outerHeight < 420) {
      try { window.resizeTo(400, Math.min(screen.availHeight - 40, 960)); } catch { /* not allowed here */ }
    }
  }
  setTimeout(() => { if (!got) body.innerHTML = '<div class="waiting"><b>The 3D window is not open.</b><br>Open Just Add Z, then pop the toolbox out again.</div>'; }, 4000);
  const geo = () => ({ x: window.screenX, y: window.screenY, w: window.innerWidth, h: window.innerHeight, ow: window.outerWidth, oh: window.outerHeight });
  let last = '';
  setInterval(() => {
    const g = geo(), k = JSON.stringify(g);
    if (k !== last) { last = k; link.send({ type: 'geo', geo: g }); }
  }, 1000);
  setInterval(() => link.send({ type: 'ping' }), 10000);
  window.addEventListener('pagehide', () => link.bye('bye'));
  window.addEventListener('keydown', e => {
    if (typing(e)) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'z') { e.preventDefault(); dispatch({ type: e.shiftKey ? 'redo' : 'undo' }); }
    else if (mod && k === 'y') { e.preventDefault(); dispatch({ type: 'redo' }); }
    else if (!mod && k === ' ') { e.preventDefault(); dispatch({ type: 'toggle' }); }
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    const list = [...e.dataTransfer.files];
    if (list.length) files('auto', list, 'auto');
  });
}

// =====================================================================
// The studio window
// =====================================================================
function studioMain() {
  const app = $('app');
  let winId = null;
  try { winId = sessionStorage.getItem('studio.win'); } catch { /* ignore */ }
  if (!winId) {
    winId = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2);
    try { sessionStorage.setItem('studio.win', winId); } catch { /* ignore */ }
  }
  let viewer;
  try { viewer = new Viewer($('vp'), store.get('view', {})); }
  catch (e) {
    // No 3D in this browser (WebGL is off or missing): say so, in place of an empty stage that waits forever.
    $('load').textContent = 'The 3D view could not start in this browser (' + ((e && e.message) || e) + '). Try Chrome or Edge, or turn on WebGL.';
    throw e;
  }
  const ui = Object.assign({ tab: 'model', source: 'one', engine: 'pixal3d', quality: 'standard', rigEngine: 'skintokens', format: 'glb', anims: true, transparent: false, seconds: 6, keep: 0.5 }, store.get('ui', {}));
  if (!ENGINE_NAMES[ui.engine]) ui.engine = 'pixal3d'; // older versions offered TRELLIS 2 and Hunyuan3D here
  if (!RIG_NAMES[ui.rigEngine]) ui.rigEngine = 'skintokens'; // and UniRig
  let images = {}, exportsList = [], busy = null;
  // The Export step is done once the model on screen has been exported; a newly opened model starts over.
  let exportedModel = null;
  const exportedNow = () => { if (exportedModel !== viewer.model) exportedModel = null; return !!exportedModel; };
  let engines = null, balanceInfo = null;
  let thumbId = null, thumbSvg = null, thumbKey = '', thumbTimer = null; // the model's small picture for the pane in the Claude app
  let suggestions = DEFAULT_SUGGEST, suggestNote = '';
  let tbMode = store.get('tbmode', 'dock');
  if (!['dock', 'float', 'window', 'hidden'].includes(tbMode)) tbMode = 'dock';
  let panelOpen = false, popup = null, scrubbing = false, queued = false, bridge = null, link = null;
  let opening = tbMode === 'window', lastPanelSeen = 0;
  const fxc = createFx({ viewer, toast: (t, o) => toast(t, o), render: () => render(), saveBlob: (b, n, d) => saveBlob(b, n, d), upload: (b, n) => upload(new File([b], n, { type: b.type })) });
  function setTab(t) {
    const was = ui.tab;
    ui.tab = t;
    if (t === 'fx' && was !== 'fx') fxc.enter();
    if (was === 'fx' && t !== 'fx') fxc.leave();
  }
  const pipe = new Pipeline({
    viewer, showImages: job => showImages(job), load: (url, name, as) => loadFromUrl(url, name, as),
    exportModel: (fmt, anims, opts) => doExport(fmt, anims, opts || { copy: false, work: true }), engine: () => ui.engine, rigEngine: () => ui.rigEngine, render: () => render(),
    toast: (t, o) => toast(t, o), copyOut: (path, dir) => copyOut(path, dir), done: () => { setTab('model'); },
    suggest: names => { suggestions = names.map(n => ({ label: titled(n), query: n })); suggestNote = 'From the automatic pipeline: pick these on Mixamo.'; setTab('animate'); },
  });
  const saveUi = () => store.set('ui', { source: ui.source, engine: ui.engine, quality: ui.quality, rigEngine: ui.rigEngine, format: ui.format, anims: ui.anims, transparent: ui.transparent, seconds: ui.seconds, keep: ui.keep });

  // ---------- toasts ----------
  function toast(text, opts = {}) {
    toastIn($('toasts'), text, opts, a => Promise.resolve().then(() => a.run ? a.run() : act(a.act)).catch(e => toast(e.message || String(e), { kind: 'err' })));
    if (panelOpen && link) link.send({ type: 'toast', text, kind: opts.kind, ms: opts.ms, action: opts.action && opts.action.act ? { label: opts.action.label, act: opts.action.act } : null });
  }

  // ---------- state ----------
  const fullState = () => ({
    ...ui, v: viewer.snapshot(), images, suggestions, suggestNote, exports: exportsList, exported: exportedNow(), busy,
    engines, balance: balanceInfo, fx: fxc.view(), pipe: pipe.view(), picJob, motionJob, copyTo: settings.copy_to,
    tripoRig: !!(pipe.tripo && pipe.tripo.rig && pipe.tripo.modelName === viewer.modelName),
  });
  const publicState = () => {
    const v = viewer.snapshot();
    return {
      model: v.model, clips: v.clips, current: v.current, playing: v.playing, speed: v.speed, time: viewer.timeInfo(),
      settings: v.settings, tool: v.tool, selected: v.selected, undo: v.undo, redo: v.redo,
      tab: ui.tab, toolbox: tbMode, toolboxWindowOpen: panelOpen, busy,
      images: Object.fromEntries(Object.entries(images).map(([k, x]) => [k, { name: x.name, path: x.path || null }])),
      exports: exportsList.slice(0, 5), suggestions, steps: doneSteps({ v, exported: exportedNow() }),
      pipeline: pipe.summary(), engines: engineSummary(), motionJob, thumb: thumbId,
      fx: (() => { const f = fxc.view(); return { layers: f.layers.map(l => l.name), selected: f.sel, playing: f.playing, solo: f.solo }; })(),
    };
  };

  // ---------- the model's picture for the pane in the Claude app ----------
  // Redrawn a moment after the model or its animation changes; the pane fetches it when the id in the state changes.
  // Another model (not just another animation) hides the old picture until the new one is ready.
  function previewSoon() {
    const model = viewer.model ? String(viewer.rev) : '';
    const key = model && `${model}|${viewer.current ? viewer.current.clip.name : ''}`;
    if (key === thumbKey) return;
    if (!model || model !== thumbKey.split('|')[0]) { thumbId = null; thumbSvg = null; }
    thumbKey = key;
    clearTimeout(thumbTimer);
    if (key) thumbTimer = setTimeout(makePreview, 1500);
  }
  const postPreview = (id, svg) => fetch(`/api/preview?id=${id}`, { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'image/svg+xml' }, body: svg });
  async function makePreview() {
    if (viewer.capturing) { thumbTimer = setTimeout(makePreview, 2000); return; } // a recording or picture is being made
    const key = thumbKey;
    let svg = null;
    try { svg = viewer.previewSvg(); } catch (e) { console.warn('Pane picture:', e); }
    if (!svg || key !== thumbKey) return;
    const id = Date.now().toString(36);
    try {
      const r = await postPreview(id, svg);
      if (!r.ok || key !== thumbKey) return;
      thumbId = id; thumbSvg = svg;
      if (bridge) bridge.push();
    } catch { /* the server is gone */ }
  }

  // ---------- drawing the chrome ----------
  const PLAY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7 4.5l12 7.5-12 7.5z"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/></svg>';
  const STEPS = [['model', 'Model'], ['rig', 'Rig'], ['animate', 'Animate'], ['export', 'Export']];
  const box = mountToolbox($('tbBody'), { dispatch: a => act(a), files: (kind, list, slot) => handleFiles(list, kind, slot) });

  function render() {
    if (queued) return;
    queued = true;
    setTimeout(draw, 0);
  }
  function draw() {
    queued = false;
    const s = fullState(), v = s.v, m = v.model, done = doneSteps(s);
    morph($('pipe'), STEPS.map(([k, l], i) => `${i ? '<span class="sep"></span>' : ''}<button class="chip${ui.tab === k ? ' on' : ''}${done[k] ? ' done' : ''}" data-tab="${k}" title="${l}: ${done[k] ? 'done' : 'step ' + (i + 1)}"><b data-key="${done[k] ? 'done' : 'n'}">${done[k] ? icon('check', 11) : i + 1}</b>${l}</button>`).join('')
      + `<span class="sep wide"></span><button class="chip fxchip${ui.tab === 'fx' ? ' on' : ''}" data-tab="fx" title="Skill effects"><b>${icon('sparkle', 11)}</b>Effects</button>`);
    $('engine').textContent = pipe.running ? 'Pipeline running…' : setupRun() ? 'Setting up the free engines…' : ui.engine === 'tripo' ? (engines && engines.tripo && engines.tripo.key ? 'Engine: Tripo (paid)' : 'Engine: Tripo (no key yet)') : localOk(ui.engine) ? `Engine: ${ENGINE_NAMES[ui.engine]} (free, this PC)` : engines ? `${ENGINE_NAMES[ui.engine]} is not set up yet` : '';
    $('undoBtn').disabled = !v.undo;
    $('undoBtn').title = v.undo ? `Undo ${v.undo.toLowerCase()} (Ctrl+Z)` : 'Nothing to undo';
    $('redoBtn').disabled = !v.redo;
    $('redoBtn').title = v.redo ? `Redo ${v.redo.toLowerCase()} (Ctrl+Shift+Z)` : 'Nothing to redo';
    $('tbBtn').classList.toggle('on', tbMode !== 'hidden');
    for (const b of document.querySelectorAll('#tools [data-t]')) b.classList.toggle('on', b.dataset.t === v.tool);
    for (const b of document.querySelectorAll('#shade [data-s]')) b.classList.toggle('on', b.dataset.s === v.settings.shading);
    $('bonesBtn').classList.toggle('on', !!(v.settings.bones && m && m.bones));
    $('bonesBtn').disabled = !(m && m.bones);
    for (const b of document.querySelectorAll('#shade [data-v]')) { b.classList.toggle('on', !!(v.settings[b.dataset.v] && m)); b.disabled = !m; }
    drawInspect(!!m);
    $('info').innerHTML = m
      ? `<b>${esc(m.name)}</b> · ${num(m.tris)} triangles${m.bones ? ` · ${m.bones} bones` : ''}${v.current ? ` · ${esc(v.current)}` : ''}${v.speed !== 1 ? ` · ${v.speed}×` : ''}`
      : 'Drop a model, a Mixamo animation or a picture here';
    $('clipname').textContent = v.current || '—';
    $('clipname').title = v.current || '';
    $('play').innerHTML = v.playing && v.current ? PAUSE : PLAY;
    $('play').disabled = !v.current;
    $('scrub').disabled = !v.current;
    app.className = 'tb-' + tbMode;
    for (const b of document.querySelectorAll('#tbHead .acts button')) b.classList.toggle('on', b.dataset.mode === tbMode);
    morph($('tbchip'), tbMode === 'hidden'
      ? '<span>Toolbox is hidden (N)</span><button data-chip="show">Show</button>'
      : panelOpen
        ? '<span>Toolbox is in its own window</span><button data-chip="dock">Bring it back</button>'
        : opening
          ? '<span>Opening the toolbox window…</span><button data-chip="dock">Cancel</button>'
          : '<span>Toolbox window is closed</span><button data-chip="window">Open it</button><button data-chip="dock">Dock</button>');
    if (tbMode === 'dock' || tbMode === 'float') box.render(s);
    if (panelOpen && link) link.sendState(s);
    previewSoon();
    if (bridge) bridge.push();
  }

  // ---------- timeline ----------
  (function timeline() {
    const t = viewer.timeInfo();
    if (t) {
      if (!scrubbing) { $('scrub').max = t.frames; $('scrub').value = t.frame; }
      const fr = `${t.frame} / ${t.frames}`;
      if ($('fr').textContent !== fr) $('fr').textContent = fr;
    } else if ($('fr').textContent) { $('fr').textContent = ''; $('scrub').value = 0; }
    fillRange($('scrub'));
    requestAnimationFrame(timeline);
  })();
  $('play').onclick = () => act({ type: 'toggle' });
  $('scrub').addEventListener('pointerdown', () => { scrubbing = true; });
  window.addEventListener('pointerup', () => { scrubbing = false; });
  $('scrub').addEventListener('input', e => { viewer.seekFrame(+e.target.value); render(); });

  // ---------- busy ----------
  async function withBusy(label, fn) {
    if (busy) throw new Error(`Still busy: ${busy.replace(/…$/, '')}. Try again in a moment.`);
    busy = label;
    $('busyLbl').textContent = label;
    $('busy').style.display = 'block';
    render();
    await paint();
    try { return await fn(); }
    finally { busy = null; $('busy').style.display = 'none'; render(); }
  }
  const setBusyLabel = label => { busy = label; $('busyLbl').textContent = label; render(); };

  // ---------- files ----------
  // quiet: an in-between file (exports\work), not shown in the list of saved files.
  async function saveBlob(blob, name, dir, quiet = false, replace = false) {
    // A browser that cannot read its own drawing back hands over an empty file: say so, and save nothing.
    if (!blob || !blob.size) throw new Error(`This browser gave back an empty file for "${name}", so nothing was saved. Open the studio in Chrome or Edge and try again.`);
    try {
      const r = await fetch('/api/save?name=' + encodeURIComponent(name) + (dir ? '&dir=' + encodeURIComponent(dir) : '') + (replace ? '&replace=1' : ''), { method: 'POST', headers: { 'X-Studio': '1' }, body: blob });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Save failed');
      if (!quiet) exportsList = [{ name: j.name, path: j.path, size: j.size, time: Date.now() / 1000 }, ...exportsList.filter(f => f.path !== j.path)].slice(0, 20);
      render();
      return { name: j.name, path: j.path, size: j.size };
    } catch {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 20000);
      return { name, path: null, size: blob.size, downloaded: true };
    }
  }
  const savedToast = s => toast(s.path ? `Saved ${s.name} (${mb(s.size)})` : `Downloaded ${s.name}`, s.path ? { action: { label: 'Show in folder', act: { type: 'reveal', path: s.path } } } : {});
  async function reveal(path) {
    const r = await fetch('/api/reveal', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not open the folder');
  }

  function autoSlot(name = '') {
    if (ui.source !== 'four') return 'one';
    const n = name.toLowerCase();
    for (const k of SLOT_ORDER) if (n.includes(k)) return k;
    return SLOT_ORDER.find(k => !images[k]) || 'front';
  }
  function setImage(slot, img) {
    images = { ...images, [slot]: img };
    setTab('model');
    render();
  }
  async function addImage(slot, file) {
    setImage(slot, { url: URL.createObjectURL(file), name: file.name });
    try {
      const up = await upload(file);
      if (images[slot] && images[slot].name === file.name) setImage(slot, { url: up.url, name: file.name, path: up.path });
    } catch { /* keep the local preview */ }
  }

  async function handleFiles(list, kind = 'auto', slot = 'auto') {
    if (kind === 'fxsheet' || kind === 'fxframes' || kind === 'fxvideo') {
      try { await fxc.files(kind, list, upload); render(); } catch (e) { toast(e.message || String(e), { kind: 'err' }); }
      return;
    }
    const imgs = list.filter(f => IMAGE_EXT.test(f.name) || /^image\//.test(f.type));
    const models = list.filter(f => MODEL_EXT.test(f.name) && !imgs.includes(f));
    const other = list.filter(f => !imgs.includes(f) && !models.includes(f));
    if (other.length) toast(`Can't open ${other.map(f => f.name).join(', ')}. Use .glb .gltf .fbx .obj, a .bvh motion or a picture.`, { kind: 'err' });
    if (kind === 'image' && models.length) toast('That box takes a picture. Drop models on the 3D view.', { kind: 'err' });
    if (imgs.length > 1 && ui.source !== 'four') { ui.source = 'four'; saveUi(); }
    for (const f of imgs) await addImage(slot && slot !== 'auto' && imgs.length === 1 ? slot : autoSlot(f.name), f);
    if (kind === 'image') return;
    for (const f of models) {
      try {
        await withBusy(`Opening ${f.name}…`, async () => afterOpen(await viewer.openFile(f, { as: kind === 'anim' ? 'animation' : undefined }), f.name));
      } catch (e) { toast(e.message || String(e), { kind: 'err' }); }
    }
  }

  async function loadFromUrl(url, name, as) {
    return withBusy(`Opening ${name || 'file'}…`, async () => {
      const r = await viewer.loadUrl(url, name, { as });
      afterOpen(r, name);
      return r;
    });
  }

  function afterOpen(r, name) {
    $('load').style.display = 'none';
    if (r.mode === 'animation') {
      setTab('animate');
      const added = viewer.clips.filter(e => r.clips.includes(e.clip.name));
      const worst = added.reduce((a, e) => Math.min(a, e.matched ?? 99), 99);
      if (worst < 12) toast(`Only ${worst} bones matched, so this animation may not fit well.`, { kind: 'err' });
    } else {
      setTab('model');
      suggestions = DEFAULT_SUGGEST; suggestNote = '';
      const st = viewer.stats();
      toast(`Opened ${name}: ${num(st.tris)} triangles${st.bones ? `, ${st.bones} bones` : ', no skeleton'}.`);
    }
    render();
  }

  // Cubi, the starter robot the studio opens with (made ready in this studio, facing the front). Without it, an empty stage.
  const STARTER = { url: 'assets/cubi.glb?v=2', name: 'Cubi' };

  async function loadStarter() {
    $('load').style.display = 'grid';
    try {
      await viewer.loadUrl(STARTER.url, STARTER.name, { as: 'model', onProgress: p => { $('load').textContent = `Loading Cubi, the starter robot… ${Math.round(p * 100)}%`; } });
    } catch {
      $('load').style.display = 'none';
      render();
      return;
    }
    viewer.frameModel();
    const idle = viewer.clips.find(e => /idle/i.test(e.clip.name));
    if (idle) viewer.play(idle.clip.name);
    $('load').style.display = 'none';
    render();
  }

  // ---------- actions ----------
  // copy: also copy it to the person's folder (settings), or to `out`; off for in-between files.
  async function doExport(format = ui.format, anims = ui.anims, { copy = true, out = null, work = false } = {}) {
    if (!viewer.model) throw new Error('Load or generate a model first.');
    if (!['glb', 'fbx', 'usdz'].includes(format)) throw new Error('Formats: glb, fbx, usdz');
    return withBusy(`Exporting ${format.toUpperCase()}…`, async () => {
      let data, ext;
      try { ({ data, ext } = await viewer.exportModel(format, { anims: anims && format !== 'usdz' })); }
      catch (e) {
        // The model's pictures are written through the browser. One that hands back nothing fails here, with words only a programmer reads.
        if (/instance of Blob|toBlob/i.test((e && e.message) || '')) throw new Error("This browser could not turn the model's pictures into files, so nothing was exported. Open the studio in Chrome or Edge and try again.");
        throw e;
      }
      const saved = await saveBlob(new Blob([data], { type: 'application/octet-stream' }), `${fileStem(viewer.modelName)}.${ext}`, work ? 'work' : '', work);
      if (work) return saved;
      exportedModel = viewer.model;
      const dir = copy ? out || settings.copy_to : null;
      if (dir && saved.path) {
        try { saved.copy = (await copyOut(saved.path, dir)).path; } catch (e) { saved.copyError = e.message; }
      }
      savedToast(saved);
      if (saved.copyError) toast(`Saved, but could not copy it to ${dir}: ${saved.copyError}`, { kind: 'err' });
      return saved;
    });
  }
  let settings = { copy_to: '' };
  async function loadSettings() {
    try { settings = await fetch('/api/settings').then(r => r.json()); } catch { /* keep the defaults */ }
    render();
    return settings;
  }
  async function saveSettings(change) {
    const r = await fetch('/api/settings', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(change) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not save the setting.');
    settings = { copy_to: j.copy_to || '' };
    render();
    return settings;
  }
  async function doScreenshot(transparent = ui.transparent) {
    return withBusy('Taking a screenshot…', async () => {
      const blob = await viewer.screenshot({ transparent });
      const saved = await saveBlob(blob, `${fileStem(viewer.modelName || 'scene')} screenshot.png`);
      savedToast(saved);
      return saved;
    });
  }
  async function doTurntable(seconds = ui.seconds) {
    if (!viewer.model) throw new Error('Load or generate a model first.');
    seconds = clamp(+seconds || 6, 2, 30);
    if (busy) throw new Error(`Still busy: ${busy.replace(/…$/, '')}.`);
    busy = `Recording a ${seconds} s turntable…`;
    render();
    try {
      const { blob, ext } = await viewer.turntable({ seconds });
      const saved = await saveBlob(blob, `${fileStem(viewer.modelName)} turntable.${ext}`);
      savedToast(saved);
      return saved;
    } finally { busy = null; render(); }
  }
  async function doDecimate(keep) {
    if (!viewer.model) throw new Error('Load or generate a model first.');
    keep = clamp(+keep || 0.5, 0.02, 1);
    return withBusy('Reducing polygons…', async () => {
      const r = await viewer.decimate(keep);
      toast(`Polygons: ${num(r.before)} → ${num(r.after)} triangles. Ctrl+Z undoes it.`);
      return r;
    });
  }
  function doTextures(size) {
    if (![512, 1024, 2048, 4096].includes(size)) throw new Error('Texture size: 512, 1024, 2048 or 4096');
    const r = viewer.resizeTextures(size);
    toast(r.changed ? `Shrank ${r.changed} texture${r.changed > 1 ? 's' : ''} to ${size} px. Ctrl+Z undoes it.` : `No texture was larger than ${size} px.`);
    return r;
  }
  // ---------- engines and the automatic pipeline ----------
  let setupTimer = null;
  async function refreshEngines() {
    try { engines = await engineStatus(); } catch { engines = null; }
    // On a Mac or Linux the free engines cannot run (the server says so): the choices that work there are picked.
    if (engines && engines.local && engines.local.can_install === false) {
      ui.engine = 'tripo';
      if (ui.rigEngine === 'skintokens') ui.rigEngine = 'mixamo';
    }
    // An AMD card: TRELLIS.2 is the default model engine there (Pixal3D is experimental on trellis.cpp). Switched once,
    // so a later pick of Pixal3D stays.
    if (local() && local().vulkan && !store.get('amdDefault', false)) {
      if (ui.engine === 'pixal3d') { ui.engine = local().vulkan.default || 'trellis'; saveUi(); }
      store.set('amdDefault', true);
    }
    fitDetail();
    clearTimeout(setupTimer);
    if (setupRun()) setupTimer = setTimeout(refreshEngines, 3000); // show the download as it goes
    render();
    return engines;
  }
  const local = () => (engines && engines.local) || null;
  // AMD cards: Pixal3D has no Draft (studio/vulkan.py says why). A Draft pick for it becomes Standard; TRELLIS.2 keeps Draft.
  const noDraft = (engine, detail) => !!(local() && local().vulkan && engine === 'pixal3d' && detail === 'draft');
  const fitDetail = () => { if (noDraft(ui.engine, ui.quality)) { ui.quality = 'standard'; saveUi(); } };
  const localOk = key => !!(local() && local()[key] && local()[key].installed);
  const setupRun = () => !!(local() && (local().setup || []).some(x => x.fresh && !['done', 'failed', 'error'].includes(x.state)));
  function engineSummary() {
    if (!engines) return null;
    const l = local() || {};
    return {
      model: ui.engine, rig: ui.rigEngine, tripo: { key: !!(engines.tripo && engines.tripo.key) },
      free: Object.fromEntries(Object.keys(PART_OF).map(k => [k, !!(l[k] && l[k].installed)])),
      setup: setupRun() ? (l.setup || []).filter(x => x.fresh).map(x => ({ parts: x.parts, state: x.state, gb: [+(x.done / 1e9).toFixed(1), +(x.total / 1e9).toFixed(1)] })) : null,
    };
  }
  // The person saw the sizes and licences and said yes (in the toolbox, or to Claude in chat).
  async function startSetup(parts) {
    const r = await fetch('/api/engine/setup', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ parts }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not start the setup.');
    toast('Downloading the free engines. Progress shows in the toolbox; you can keep working.');
    await refreshEngines();
    return j;
  }
  // The picture maker (FLUX.2 klein): words in, a picture in the slot (for people without Codex).
  let picJob = null;
  let motionJob = null; // a Kimodo motion being made (doKimodo)
  async function makePicture(prompt, slot) {
    prompt = String(prompt || '').trim();
    if (!prompt) throw new Error('Describe the picture first, for example "a dwarf blacksmith with a big hammer".');
    needLocal('pictures', 'The picture maker');
    if (picJob) throw new Error('A picture is already being made.');
    const into = slot || (ui.source === 'four' ? 'front' : 'one');
    picJob = { step: 'Starting…', progress: 0 };
    render();
    try {
      const r = await runJob('picture', { engine: 'flux', prompt, kind: 'character' }, j => { picJob = { step: j.step || '', progress: j.progress || 0 }; render(); });
      setImage(into, { url: '/inbox/' + encodeURIComponent(r.result.file), name: r.result.file, path: r.result.path });
      toast('Made a picture on this PC. Not quite right? Change the words and make another.');
      return { slot: into, path: r.result.path };
    } finally { picJob = null; render(); }
  }
  function needLocal(key, what) {
    if (localOk(key)) return;
    const amd = local() && local().vulkan;
    if (amd && amd.unavailable && amd.unavailable[PART_OF[key]]) throw new Error(amd.unavailable[PART_OF[key]]);
    if (setupRun()) throw new Error(`${what} is still being set up. Progress shows in the toolbox.`);
    throw new Error(`${what} is not set up yet. Set it up in the toolbox (a free download), or ask Claude in chat.`);
  }
  async function checkBalance() {
    balanceInfo = await engineBalance();
    render();
    return balanceInfo;
  }
  async function copyOut(path, dir) {
    const r = await fetch('/api/copy-out', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ path, dir }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Copy failed');
    return j;
  }
  function showImages(job) {
    if (job.views) {
      ui.source = 'four';
      images = Object.fromEntries(Object.entries(job.views).map(([k, v]) => [k, { url: v.url, name: v.name, path: v.local }]));
    } else if (job.images && job.images[0]) {
      ui.source = 'one';
      const v = job.images[0];
      images = { one: { url: v.url, name: v.name, path: v.local } };
    }
    setTab('model');
    saveUi();
    render();
  }
  function currentJob() {
    const name = (images.front || images.one || {}).name || 'model';
    if (ui.source === 'four') {
      const views = {};
      for (const k of SLOT_ORDER) if (images[k]) {
        if (!images[k].path) throw new Error(`The ${k} picture is still uploading. Try again in a moment.`);
        views[k] = { url: images[k].url, local: images[k].path, name: images[k].name };
      }
      if (!views.front) throw new Error('Add the front picture first.');
      return Object.keys(views).length > 1 ? { name, views } : { name, images: [views.front] };
    }
    if (!images.one) throw new Error('Add a picture first: click the box or drop one on the 3D view.');
    if (!images.one.path) throw new Error('The picture is still uploading. Try again in a moment.');
    return { name, images: [{ url: images.one.url, local: images.one.path, name: images.one.name }] };
  }
  function tripoReady() {
    if (!engines || !engines.tripo || !engines.tripo.key) throw new Error('Add your Tripo API key first: Model tab, under Engine.');
    return engines.tripo.prices || { generate: 0.3, rig: 0.25, animation: 0.1 };
  }
  function startPipeline(spec) {
    if (pipe.running) throw new Error('The pipeline is already running.');
    pipe.run(spec).catch(e => toast(e.message || String(e), { kind: 'err' }));
    return { started: true };
  }
  // One picture or several views: Pixal3D uses all views, TRELLIS.2 only the front.
  // On an AMD card trellis.cpp takes the front picture only, so no four-view engine is needed there.
  function localKey(job) { return ui.engine === 'pixal3d' && job.views && Object.keys(job.views).length > 1 && !(local() && local().vulkan) ? 'views' : ui.engine; }
  function doAuto(approved, anims) {
    const job = currentJob();
    if (ui.engine === 'tripo' || ui.rigEngine === 'tripo') tripoReady();
    if (ui.engine !== 'tripo') needLocal(localKey(job), ENGINE_NAMES[ui.engine]);
    if (ui.rigEngine === 'skintokens') needLocal('skintokens', 'SkinTokens');
    const steps = { model: true, rig: true, animate: anims || undefined, export: [ui.format === 'usdz' ? 'glb' : ui.format] };
    if (estimate(engines && engines.tripo && engines.tripo.prices, 1, normalizeSteps(steps), { model: ui.engine, rig: ui.rigEngine }) > 0 && !approved) throw new Error('Confirm the price first.');
    return startPipeline({ jobs: [job], steps, engine: ui.engine, rigEngine: ui.rigEngine, detail: ui.quality });
  }
  function doTripoAnimate(names, approved) {
    tripoReady();
    if (!approved) throw new Error('Confirm the price first.');
    if (!names || !names.length) throw new Error('Pick at least one animation.');
    return startPipeline({ jobs: [{ current: true, name: viewer.modelName }], steps: { model: false, rig: false, animate: names, export: false }, engine: 'tripo', rigEngine: 'tripo' });
  }

  function doGenerate(approved) {
    const have = ui.source === 'four' ? SLOT_ORDER.filter(k => images[k]) : (images.one ? ['one'] : []);
    if (!have.length) throw new Error(ui.source === 'four' ? 'Add the pictures first (at least the front).' : 'Add a picture first: click the box or drop one on the 3D view.');
    const job = currentJob();
    if (ui.engine === 'tripo') {
      tripoReady();
      if (!approved) throw new Error('Confirm the price first.');
    } else needLocal(localKey(job), ENGINE_NAMES[ui.engine]);
    return startPipeline({ jobs: [job], steps: { model: true, rig: false, animate: false, export: false }, engine: ui.engine, detail: ui.quality });
  }
  function doRig(approved) {
    const st = viewer.stats();
    if (!st) throw new Error('Load or generate a model first.');
    if (ui.rigEngine === 'tripo') {
      tripoReady();
      if (!approved) throw new Error('Confirm the price first.');
      return startPipeline({ jobs: [{ current: true, name: viewer.modelName }], steps: { model: false, rig: true, animate: false, export: false }, engine: 'tripo', rigEngine: 'tripo' });
    }
    if (ui.rigEngine === 'mixamo') {
      window.open('https://www.mixamo.com/', '_blank', 'noopener');
      toast('On mixamo.com: Upload Character (export it as FBX first), then drop the rigged FBX back here.');
      return { opened: 'mixamo' };
    }
    if (st.bones) throw new Error(`This model already has ${st.bones} bones.`);
    needLocal('skintokens', 'SkinTokens');
    return startPipeline({ jobs: [{ current: true, name: viewer.modelName }], steps: { model: false, rig: true, animate: false, export: false }, engine: ui.engine, rigEngine: 'skintokens' });
  }
  // Kimodo (NVIDIA): words in, a motion out on this PC, fitted to the character on screen like a dropped .bvh.
  async function doKimodo(text, { duration, seed, name } = {}) {
    text = String(text || '').trim();
    if (!text) throw new Error('Describe the motion first, for example "a tired zombie walk".');
    const st = viewer.stats();
    if (!st || !st.bones) throw new Error(st ? 'This character has no bones yet. Give it bones in the Rig tab first.' : 'Load a character with bones first.');
    // Kimodo makes a human's motion: on other bones (a spider's) it would run a minute and then not fit.
    if ((st.humanoid || 0) < 4) {
      const cr = viewer.creatureInfo();
      throw new Error('Kimodo makes motions for human-like bodies, and this skeleton does not look like one.' + (cr && cr.legs >= 4 ? ' Use the creature motions in the Animate tab instead.' : ''));
    }
    if (!localOk('kimodo')) {
      if (setupRun()) throw new Error('Kimodo is still being set up. Progress shows in the Animate tab.');
      toast('Kimodo is not set up yet: set it up in the Animate tab (a free download), or ask Claude in chat. Meanwhile, search Mixamo.', { action: { label: 'Search Mixamo', act: { type: 'openUrl', url: mixamoUrl(text) } } });
      return { installed: false, note: 'Motions from words are not set up on this PC yet (NVIDIA Kimodo with Llama 3, a free download). Ask the person first: engine_setup {parts: ["motion"]} answers with the size and licences to ask about. Meanwhile, the suggest command offers Mixamo animations that fit.' };
    }
    if (!localOk('llama')) throw new Error('Kimodo needs Llama 3 to read the words, and it is not downloaded yet. It needs your free Hugging Face access: ask Claude in chat to finish the setup.');
    if (motionJob) throw new Error('A motion is already being made.');
    const model = viewer.modelName;
    motionJob = { text, step: 'Starting…', progress: 0 };
    setTab('animate');
    render();
    try {
      const r = await runJob('motion', { engine: 'kimodo', text, duration, seed, name }, j => { motionJob = { text, step: j.step || '', progress: j.progress || 0 }; render(); });
      if (viewer.modelName !== model) throw new Error(`The motion is saved (${r.result.file}), but the character changed meanwhile. Drop the file on a character to use it.`);
      const res = await loadFromUrl('/inbox/' + encodeURIComponent(r.result.file), r.result.file, 'animation');
      toast(`Made "${r.result.text}" with Kimodo on this PC. Not quite right? Change the words and make another.`);
      return { clip: res && res.clips ? res.clips[0] : null, file: r.result.path, seconds: r.result.seconds, seed: r.result.seed, ran_on: r.result.on };
    } finally { motionJob = null; render(); }
  }
  // How clean the animations are on the character, and what each one does (motioncheck.js). The
  // picture of each clip goes to the exports' work folder, where a new check replaces the last.
  async function doMotionCheck(clips, { pictures } = {}) {
    if (!viewer.model) throw new Error('Load a character first.');
    const only = clips == null || clips === '' ? null : [...new Set([].concat(clips).map(matchClip))];
    const r = await withBusy('Checking the motions…', () => motionCheck(viewer, only, { pictures: pictures !== false && pictures !== 'false' }));
    for (const c of r.clips) {
      if (c.picture && !c.picture.size) c.picture = null; // an empty picture: see below
      if (!c.picture) continue;
      const saved = await saveBlob(c.picture, `${fileStem(viewer.modelName).slice(0, 40)} ${fileStem(c.clip).slice(0, 50)} check.png`, 'work', true, true);
      c.picture = saved.path;
    }
    // The numbers stand without the pictures, but whoever reads the answer must know there are none to look at.
    if (pictures !== false && pictures !== 'false' && r.clips.length && !r.clips.some(c => c.picture))
      r.no_pictures = 'This browser gave back empty pictures, so this check has numbers only. For the frame pictures, open the studio in Chrome or Edge and run the check again.';
    toast(`Motion check: ${r.summary}`, r.clips.some(c => c.verdict === 'fix') ? { kind: 'err' } : undefined);
    return r;
  }
  // The check of clips just added, for the answer to the command that added them. It never
  // fails that command: a creature, which this check does not cover, gets the reason instead.
  async function checkAdded(names) {
    try { return (await doMotionCheck(names)).clips; }
    catch (e) { return { skipped: e.message || String(e) }; }
  }
  // The Stats and UVs cards on the 3D view. They are drawn again only when the model changed.
  let uvSet = 0, uvShown = null;
  function drawInspect(has) {
    const st = viewer.settings, card = $('statsCard'), uv = $('uvCard');
    card.classList.toggle('on', !!(has && st.stats));
    if (has && st.stats) morph(card, viewer.infoRows().map(([k, val, sub]) => `<span${sub ? ' class="sub"' : ''}>${esc(k)}</span><b${sub ? ' class="sub"' : ''}>${esc(val)}</b>`).join(''));
    uv.classList.toggle('on', !!(has && st.uv));
    if (!(has && st.uv)) { uvShown = null; return; }
    const sh = viewer.uvSheet({ size: 1024, set: uvSet });
    $('uvNext').style.display = sh.sets > 1 ? '' : 'none';
    $('uvSize').textContent = uv.classList.contains('big') ? 'Smaller' : 'Larger';
    $('uvLbl').textContent = !sh.canvas ? 'This model has no UV layout'
      : `UV layout${sh.sets > 1 ? ` ${sh.set + 1} of ${sh.sets}` : ''} · ${sh.texture ? `${sh.texture[0]} × ${sh.texture[1]} texture` : 'no texture'}${sh.outside ? ` · ${num(sh.outside)} triangles outside the square` : ''}`;
    if (uvShown === sh.canvas) return;
    uvShown = sh.canvas;
    const c = $('uvCanvas').getContext('2d');
    c.clearRect(0, 0, 1024, 1024);
    if (sh.canvas) c.drawImage(sh.canvas, 0, 0, 1024, 1024);
  }
  // The mesh for Claude to look at: the numbers, and one picture with the wireframe over the model,
  // the UV layout on its texture and the numbers side by side.
  async function doInspect(a = {}) {
    if (!viewer.model) throw new Error('Load or generate a model first.');
    for (const k of ['wire', 'uv', 'stats']) if (a[k] != null) setView(k, a[k]);
    if (a.layout != null) { uvSet = Math.max(0, Math.round(+a.layout || 1) - 1); render(); }
    const st = viewer.settings, out = { numbers: viewer.meshInfo(), showing: { wire: !!st.wire, uv: !!st.uv, stats: !!st.stats } };
    if (a.picture === false || a.picture === 'false') return out;
    return withBusy('Drawing the mesh picture…', async () => {
      const r = await viewer.inspectSheet({ set: uvSet });
      const saved = await saveBlob(r.blob, `${fileStem(viewer.modelName || 'model').slice(0, 60)} mesh.png`, 'work', true, true);
      return { ...out, uv_layout: r.uv, picture: saved.path || saved.name };
    });
  }
  function setView(key, value) {
    if (key === 'shading' && !['solid', 'material', 'wire'].includes(value)) throw new Error('Shading: solid, material or wire');
    if (key === 'controls') value = value === 'simple' ? 'simple' : 'blender';
    if (['grid', 'shadows', 'bones', 'wire', 'uv', 'stats'].includes(key)) value = value === true || value === 'true' || value === 'on';
    viewer.set(key, value);
    store.set('view', viewer.settings);
  }
  // The animation a name means. Loosely for playing ("run" finds "Running"). sure: for removing
  // one, where a loose guess once took "Wave" for a name that only had the word in it: then the
  // name must be given, and must be the whole name or part of one animation's name only.
  function matchClip(q, sure = false) {
    const list = viewer.clips.map(e => e.clip.name);
    if (!list.length) throw new Error('This character has no animations yet.');
    if (q == null || q === '') {
      if (sure) throw new Error(`Say which animation. This character has: ${list.join(', ')}`);
      return viewer.current ? viewer.current.clip.name : list[0];
    }
    const low = String(q).toLowerCase();
    const within = list.filter(n => n.toLowerCase().includes(low));
    const hit = list.find(n => n === q) || list.find(n => n.toLowerCase() === low)
      || (sure ? (within.length === 1 ? within[0] : null) : within[0] || list.find(n => low.includes(n.toLowerCase())));
    if (!hit) {
      throw new Error(sure && within.length > 1 ? `"${q}" fits more than one animation (${within.join(', ')}): give the whole name.`
        : `No animation like "${q}". This character has: ${list.join(', ')}`);
    }
    return hit;
  }

  async function act(a) {
    try {
      switch (a.type) {
        case 'tab': {
          setTab(a.tab);
          if (tbMode === 'hidden') setMode(store.get('lastShown', 'dock'));
          break;
        }
        case 'source': ui.source = a.source === 'four' ? 'four' : 'one'; saveUi(); break;
        case 'set': ui[a.key] = a.value; saveUi(); fitDetail(); break;
        case 'image': setImage(a.slot && a.slot !== 'auto' ? a.slot : autoSlot(a.name), { url: a.url, name: a.name, path: a.path }); break;
        case 'clearImage': { const n = { ...images }; delete n[a.slot]; images = n; break; }
        case 'generate': doGenerate(a.approved); break;
        case 'auto': doAuto(a.approved, a.names); break;
        case 'tripoAnimate': doTripoAnimate(a.names, a.approved); break;
        case 'pipeStop': pipe.stop(); break;
        case 'pipeClear': pipe.clear(); break;
        case 'engineRefresh': await refreshEngines(); break;
        case 'engineBalance': await checkBalance(); break;
        case 'engineSetup': await startSetup(a.parts); break;
        case 'copyTo': await saveSettings({ copy_to: a.dir || '' }); toast(a.dir ? `Finished exports will also be copied to ${settings.copy_to}` : 'Exports stay in the studio\'s exports folder only.'); break;
        case 'makePicture': await makePicture(a.prompt, a.slot); break;
        case 'load': await loadFromUrl(a.url, a.name, a.as); break;
        case 'face': viewer.face(+a.deg); break;
        case 'decimate': await doDecimate(a.keep); break;
        case 'textures': doTextures(+a.size); break;
        case 'rig': doRig(a.approved); break;
        case 'play': viewer.play(a.name); viewer.setPlaying(true); break;
        case 'toggle': viewer.setPlaying(!viewer.playing); break;
        case 'inPlace': viewer.setInPlace(a.name, !!a.on); break;
        case 'removeClip': viewer.removeClip(a.name); break;
        case 'speed': viewer.setSpeed(+a.value); break;
        case 'kimodo': await doKimodo(a.text); break;
        case 'creature': { const r = viewer.addCreatureMotion(a.motion); toast(`Added "${r.name}" (${r.seconds}s)${r.fixed.length ? `, and gave ${r.fixed.length === 1 ? 'one leg' : r.fixed.length + ' legs'} new bones` : ''}.`); break; }
        case 'export': await doExport(); break;
        case 'screenshot': await doScreenshot(); break;
        case 'turntable': await doTurntable(); break;
        case 'reveal': await reveal(a.path); break;
        case 'undo': if (!viewer.undo()) toast('Nothing to undo.'); break;
        case 'redo': if (!viewer.redo()) toast('Nothing to redo.'); break;
        case 'view': setView(a.key, a.value); break;
        case 'toolbox': setMode(a.mode); break;
        case 'openUrl': if (isMixamo(a.url)) window.open(a.url, '_blank', 'noopener'); break;
        default: if (fxc.isFx(a.type)) await fxc.act(a);
      }
    } catch (e) {
      console.error(e);
      toast(e.message || String(e), { kind: 'err' });
    }
    render();
  }

  // ---------- toolbox placement: dock, float, own window, hidden ----------
  function placeFloat() {
    const tb = $('toolbox'), r = app.getBoundingClientRect();
    const g = store.get('tbfloat', null) || { x: r.width - 340, y: 92, w: 310, h: Math.min(r.height - 170, 640) };
    const w = clamp(g.w, 250, Math.max(250, r.width - 20)), h = clamp(g.h, 220, Math.max(220, r.height - 20));
    Object.assign(tb.style, { left: clamp(g.x, 0, Math.max(0, r.width - w)) + 'px', top: clamp(g.y, 0, Math.max(0, r.height - 60)) + 'px', width: w + 'px', height: h + 'px' });
  }
  const saveFloat = () => {
    const tb = $('toolbox');
    if (tbMode === 'float' && tb.offsetWidth) store.set('tbfloat', { x: tb.offsetLeft, y: tb.offsetTop, w: tb.offsetWidth, h: tb.offsetHeight });
  };
  let floatTimer = null;
  new ResizeObserver(() => { clearTimeout(floatTimer); floatTimer = setTimeout(saveFloat, 300); }).observe($('toolbox'));

  async function openPanel() {
    const g = store.get('tbwin', null);
    const query = `toolbox?owner=${encodeURIComponent(winId)}`;
    if (!EMBEDDED) {
      const w = g ? g.w : 340, h = g ? g.h : Math.min(screen.availHeight - 100, 880);
      const x = g ? g.x : window.screenX + window.outerWidth - w - 40, y = g ? g.y : window.screenY + 80;
      try { popup = window.open(query, 'studio-toolbox-' + winId.slice(0, 8), `popup=yes,width=${w},height=${h},left=${x},top=${y}`); } catch { popup = null; }
      if (popup) { askPlacement(g); return true; }
    }
    // No pop-up windows here (Claude's browser pane, or a blocker): the local server opens an app window.
    try {
      const r = await fetch('/api/open-window', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ query, geometry: g || { w: 360, h: 900 } }) });
      return r.ok;
    } catch { return false; }
  }
  async function askPlacement(g) {
    if (!g || !('getScreenDetails' in window) || store.get('askedPlacement', false)) return;
    const left = screen.availLeft ?? 0;
    if (g.x >= left && g.x < left + screen.availWidth) return;
    try {
      const p = await navigator.permissions.query({ name: 'window-management' });
      if (p.state !== 'prompt') return;
    } catch { return; }
    store.set('askedPlacement', true);
    toast('Want the toolbox to reopen on your other screen? Your browser will ask once.', { action: { label: 'Allow', run: () => window.getScreenDetails().catch(() => {}) } });
  }

  function applyMode(mode) {
    tbMode = mode;
    store.set('tbmode', mode);
    if (mode === 'dock' || mode === 'float') store.set('lastShown', mode);
    if (mode === 'float') placeFloat();
    else $('toolbox').style.cssText = '';
    draw();
  }
  function setMode(mode) {
    if (!['dock', 'float', 'window', 'hidden'].includes(mode)) throw new Error('Toolbox modes: dock, float, window, hidden');
    if (mode === 'window') {
      if (panelOpen) { if (popup) try { popup.focus(); } catch { /* ignore */ } }
      else if (!opening) {
        opening = true;
        openPanel().then(ok => {
          if (!ok) {
            opening = false;
            toast('Could not open the toolbox window.', { kind: 'err' });
            if (tbMode === 'window' && !panelOpen) applyMode(store.get('lastShown', 'dock'));
            return;
          }
          setTimeout(() => {
            if (panelOpen || !opening) return;
            opening = false;
            if (tbMode === 'window') { applyMode(store.get('lastShown', 'dock')); toast('The toolbox window did not connect, so it is back here.', { kind: 'err' }); }
          }, 20000);
        });
      }
    } else {
      opening = false;
      if (tbMode === 'window' && panelOpen) { link.send({ type: 'close-panel' }); panelOpen = false; popup = null; }
    }
    applyMode(mode);
    return true;
  }
  function toggleToolbox() {
    setMode(tbMode === 'hidden' ? store.get('lastShown', 'dock') : tbMode === 'window' ? (panelOpen ? 'dock' : 'window') : 'hidden');
  }

  $('tbHead').addEventListener('pointerdown', e => {
    if (tbMode !== 'float' || e.target.closest('button')) return;
    const head = $('tbHead'), tb = $('toolbox'), r = app.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, l: tb.offsetLeft, t: tb.offsetTop };
    head.setPointerCapture(e.pointerId);
    const move = ev => {
      tb.style.left = clamp(start.l + ev.clientX - start.x, 0, r.width - tb.offsetWidth) + 'px';
      tb.style.top = clamp(start.t + ev.clientY - start.y, 0, r.height - 40) + 'px';
    };
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); saveFloat(); };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
  $('tbHead').querySelector('.acts').addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]');
    if (b) setMode(b.dataset.mode);
  });
  $('tbchip').addEventListener('click', e => {
    const b = e.target.closest('[data-chip]');
    if (!b) return;
    const c = b.dataset.chip;
    setMode(c === 'show' ? store.get('lastShown', 'dock') : c);
  });
  window.addEventListener('resize', () => { if (tbMode === 'float') placeFloat(); });

  link = openLink('panel:' + winId, 'main:' + winId, m => {
    if (['hello', 'ping', 'geo', 'action'].includes(m.type)) lastPanelSeen = Date.now();
    if (m.type === 'hello') {
      panelOpen = true; opening = false;
      if (tbMode !== 'window') applyMode('window'); else draw();
    } else if (m.type === 'bye') {
      panelOpen = false; popup = null;
      setTimeout(() => { if (!panelOpen && tbMode === 'window') { applyMode(store.get('lastShown', 'dock')); toast('The toolbox is back in this window.'); } }, 1500);
      draw();
    } else if (m.type === 'geo') store.set('tbwin', m.geo);
    else if (m.type === 'action') act(m.action);
  });
  link.ready.then(() => link.send({ type: 'hello-main' }));
  if (opening) setTimeout(() => { if (!panelOpen && opening) { opening = false; draw(); } }, 3000);
  window.addEventListener('pagehide', () => link.bye('main-bye'));
  setInterval(() => {
    const gone = (popup && popup.closed) || (panelOpen && Date.now() - lastPanelSeen > 35000);
    if (!gone) return;
    popup = null;
    if (!panelOpen) return;
    panelOpen = false;
    if (tbMode === 'window') { applyMode(store.get('lastShown', 'dock')); toast('The toolbox is back in this window.'); } else draw();
  }, 1000);

  // ---------- header, tools, shading ----------
  $('pipe').addEventListener('click', e => { const c = e.target.closest('[data-tab]'); if (c) act({ type: 'tab', tab: c.dataset.tab }); });
  $('undoBtn').onclick = () => act({ type: 'undo' });
  $('redoBtn').onclick = () => act({ type: 'redo' });
  $('tbBtn').onclick = toggleToolbox;
  $('tools').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.t) { viewer.setTool(b.dataset.t); render(); }
    else if (b.dataset.act === 'frame') viewer.frameModel();
    else if (b.dataset.act === 'screenshot') act({ type: 'screenshot' });
    else if (b.dataset.act === 'turntable') act({ type: 'turntable' });
  });
  $('shade').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.s) act({ type: 'view', key: 'shading', value: b.dataset.s });
    else if (b.id === 'bonesBtn') act({ type: 'view', key: 'bones', value: !viewer.settings.bones });
    else if (b.dataset.v) act({ type: 'view', key: b.dataset.v, value: !viewer.settings[b.dataset.v] });
  });
  $('uvNext').onclick = () => { uvSet++; render(); };
  $('uvSize').onclick = () => { $('uvCard').classList.toggle('big'); render(); };

  // ---------- keyboard (Blender-style) ----------
  const SHADES = ['solid', 'material', 'wire'];
  window.addEventListener('keydown', e => {
    if (typing(e)) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'z') { e.preventDefault(); act({ type: e.shiftKey ? 'redo' : 'undo' }); return; }
    if (mod && k === 'y') { e.preventDefault(); act({ type: 'redo' }); return; }
    if (mod && /^Numpad[137]$/.test(e.code)) { e.preventDefault(); viewer.viewFrom({ Numpad1: 'back', Numpad3: 'left', Numpad7: 'bottom' }[e.code]); return; }
    if (mod || e.altKey) return;
    const tool = t => { viewer.setTool(t); render(); };
    switch (e.code === 'Space' ? ' ' : k) {
      case 'g': tool('translate'); break;
      case 'r': tool('rotate'); break;
      case 's': tool('scale'); break;
      case 'escape': if (viewer.tool !== 'select') tool('select'); else { viewer.select(null); render(); } break;
      case 'f': case 'home': viewer.frameModel(); break;
      case '1': viewer.viewFrom('front'); break;
      case '3': viewer.viewFrom('right'); break;
      case '7': viewer.viewFrom('top'); break;
      case '9': { const c = viewer.camera.position, t = viewer.orbit.target; c.sub(t).negate().add(t); viewer.orbit.update(); break; }
      case 'z': act({ type: 'view', key: 'shading', value: SHADES[(SHADES.indexOf(viewer.settings.shading) + 1) % 3] }); break;
      case 'b': act({ type: 'view', key: 'bones', value: !viewer.settings.bones }); break;
      case 'n': toggleToolbox(); break;
      case ' ': e.preventDefault(); act({ type: 'toggle' }); break;
      case 'arrowleft': case 'arrowright': {
        const t = viewer.timeInfo();
        if (t) { e.preventDefault(); viewer.seekFrame(t.frame + (k === 'arrowleft' ? -1 : 1)); render(); }
        break;
      }
      default: return;
    }
  });

  // ---------- drag and drop, paste ----------
  let depth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const hideDrop = () => { depth = 0; $('drop').style.display = 'none'; };
  window.addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; $('drop').style.display = 'grid'; } });
  window.addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) hideDrop(); });
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', hideDrop, true);
  window.addEventListener('drop', e => { e.preventDefault(); const list = [...(e.dataTransfer?.files || [])]; if (list.length) handleFiles(list); });
  window.addEventListener('paste', e => {
    if (typing(e)) return;
    const list = [...(e.clipboardData?.files || [])].filter(f => /^image\//.test(f.type));
    if (list.length) { e.preventDefault(); handleFiles(list, 'image'); }
  });

  // ---------- viewer events ----------
  viewer.addEventListener('change', render);
  viewer.addEventListener('toast', e => toast(e.detail.text, e.detail));
  viewer.addEventListener('recording', e => {
    const d = e.detail;
    $('rec').style.display = d ? 'flex' : 'none';
    if (!d) return;
    const end = performance.now() + d.seconds * 1000;
    const tickRec = () => {
      const left = Math.ceil((end - performance.now()) / 1000);
      if ($('rec').style.display === 'none') return;
      $('recLbl').textContent = `Recording turntable · ${Math.max(0, left)} s`;
      if (left > 0) setTimeout(tickRec, 250);
    };
    tickRec();
  });

  // ---------- link to Claude ----------
  const ok = r => r ?? { ok: true };
  const handlers = {
    get_state: () => publicState(),
    load: async a => {
      if (!a.url) throw new Error('Give a url, or a path to a file on this computer.');
      const r = await loadFromUrl(a.url, a.name || decodeURIComponent(a.url.split('/').pop()), a.as);
      const check = r && r.mode === 'animation' && r.clips && r.clips.length ? { check: await checkAdded(r.clips) } : {};
      return { ...r, ...check, state: publicState() };
    },
    play: a => { const n = matchClip(a.clip ?? a.name); viewer.play(n); viewer.setPlaying(true); return { playing: n }; },
    pause: () => { viewer.setPlaying(false); return ok(); },
    resume: () => { viewer.setPlaying(true); return ok(); },
    speed: a => { const v = +a.value; if (!(v >= 0.05 && v <= 10)) throw new Error('speed value must be between 0.05 and 10'); viewer.setSpeed(v); return { speed: v }; },
    seek: a => { viewer.seekFrame(+a.frame || 0); return viewer.timeInfo(); },
    in_place: a => { const n = matchClip(a.clip); viewer.setInPlace(n, a.on !== false); return { clip: n, inPlace: a.on !== false }; },
    remove_clip: a => { const n = matchClip(a.clip, true); viewer.removeClip(n); return { removed: n }; },
    shading: a => { setView('shading', a.mode); return ok(); },
    bones: a => { setView('bones', a.on !== false); return ok(); },
    grid: a => { setView('grid', a.on !== false); return ok(); },
    shadows: a => { setView('shadows', a.on !== false); return ok(); },
    controls: a => { setView('controls', a.mode); return ok(); },
    tool: a => { if (!['select', 'translate', 'rotate', 'scale'].includes(a.name)) throw new Error('Tools: select, translate, rotate, scale'); viewer.setTool(a.name); return ok(); },
    select: a => { viewer.select(a.on === false ? null : viewer.model); return ok(); },
    frame: () => { viewer.frameModel(); return ok(); },
    view: a => { viewer.viewFrom(a.dir); return ok(); },
    transform: a => viewer.setTransform(a),
    face: a => { viewer.face(+a.deg || 180); return ok(); },
    decimate: a => {
      const st = viewer.stats();
      if (!st) throw new Error('Load a model first.');
      return doDecimate(a.triangles ? +a.triangles / st.tris : +a.ratio);
    },
    textures: a => doTextures(+a.size),
    export: a => doExport(a.format || ui.format, a.anims !== false),
    screenshot: a => doScreenshot(!!a.transparent),
    inspect: a => doInspect(a),
    turntable: a => doTurntable(+a.seconds || ui.seconds),
    undo: () => ({ undid: viewer.undo() }),
    redo: () => ({ redid: viewer.redo() }),
    suggest: a => {
      const items = (a.items || []).map(x => typeof x === 'string' ? { label: x, query: x } : { label: String(x.label || x.query), query: String(x.query || x.label), why: x.why ? String(x.why) : undefined }).filter(x => x.label).slice(0, 12);
      if (!items.length) throw new Error('items: a list of animation names to search on Mixamo');
      suggestions = items; suggestNote = a.note ? String(a.note) : '';
      setTab('animate');
      if (tbMode === 'hidden') setMode(store.get('lastShown', 'dock'));
      toast('Claude suggested animations. See the Animate tab.');
      return { shown: items.length };
    },
    step: a => { if (!STEPS.some(s => s[0] === a.tab) && a.tab !== 'fx') throw new Error('Tabs: model, rig, animate, fx, export'); act({ type: 'tab', tab: a.tab }); return ok(); },
    toast: a => { toast(String(a.text || '').slice(0, 300)); return ok(); },
    toolbox: a => { if (!setMode(a.mode)) throw new Error('The browser blocked the pop-out window; ask the person to click "Open it" in the 3D window.'); return { mode: tbMode }; },
    set_image: a => { if (!a.url) throw new Error('Give a path to a picture.'); setImage(a.slot && a.slot !== 'auto' ? a.slot : autoSlot(a.name), { url: a.url, name: a.name, path: a.path }); return ok(); },
    generate: a => doGenerate(a.approved === true),
    rig: a => doRig(a.approved === true),
    engine_status: async () => {
      await refreshEngines();
      const t = engines && engines.tripo, l = local() || {};
      const parts = l.parts ? Object.fromEntries(Object.entries(l.parts).map(([k, x]) => [k, `${x.title}: ${x.gb} GB, ${x.licence}`])) : null;
      return {
        ...engineSummary(), tripo: t ? { key: !!t.key, prices: t.prices, animations: t.presets } : null,
        downloads: parts, comfyui_download_gb: l.comfy && !l.comfy.installed ? l.comfy_gb : 0, folder: l.dir || null,
        graphics_card: l.can_install === false ? `${l.gpu_note || 'The free engines only run on a Windows PC with an NVIDIA graphics card.'} Do not offer or start a download. The rest of the studio works on this computer, and Tripo makes models and bones on any computer.` : l.gpu ? `${l.gpu.name}, ${Math.round(l.gpu.mb / 1024)} GB` : l.vulkan ? `${l.vulkan.card.name}, ${Math.round(l.vulkan.card.mb / 1024)} GB, AMD (Vulkan). ${l.gpu_note} Engines here: trellis (the default here) and pixal3d (experimental here: ${l.vulkan.experimental && l.vulkan.experimental.pixal3d}), one picture only, about ${l.vulkan.minutes['512']} minutes at draft and ${l.vulkan.minutes['1024']} at standard on an 8 GB card; and flux, through trellis.cpp and stable-diffusion.cpp. ${l.vulkan.pixal3d_no_draft || ''} For bones and animations use Mixamo. A trellis.cpp the person already has: engine_setup {trellis_dir}.` : l.gpu === null ? `${l.gpu_note || 'No NVIDIA graphics card was found on this PC, and the free engines need one.'} Say so before any download, and do not start one for a card that is not NVIDIA. The rest of the studio works on any card, and Tripo makes models and bones on any PC.` : undefined,
        note: l.can_install === false ? "The free engines (pixal3d, trellis, skintokens, wan, kimodo) cannot run on this computer. Models and bones come from the person's own files, from Mixamo (a free website), or from Tripo, the paid cloud choice with the person's own key; never type a key yourself. Animations, creature motions, effect sheets from presets and exports all work here." : "Free engines run on this PC: pixal3d (one picture, or several views of one thing), trellis (one picture), skintokens (bones), wan (effect videos), kimodo (motions from words; it needs llama too). Tripo is the paid cloud choice with the person's own key; never type a key yourself. A free engine that is not set up needs engine_setup, and only after the person said yes to its size and licence.",
      };
    },
    make_picture: a => makePicture(a.prompt, a.slot),
    motion: async a => {
      const r = await doKimodo(a.text, a);
      return r && r.clip ? { ...r, check: await checkAdded([r.clip]) } : r;
    },
    motion_check: a => doMotionCheck(a.clips ?? a.clip, a),
    creature: a => {
      if (!viewer.model) throw new Error('Load a rigged model first.');
      const r = viewer.addCreatureMotion(String(a.motion || '').toLowerCase(), { name: a.name ? String(a.name) : undefined });
      return { ...r, legs: viewer.creatureInfo() };
    },
    copy_folder: async a => (a.dir === undefined ? loadSettings() : saveSettings({ copy_to: a.dir || '' })),
    set_engine: a => {
      if (a.model) { if (!ENGINE_NAMES[a.model]) throw new Error('model: pixal3d, trellis or tripo'); ui.engine = a.model; }
      if (a.rig) { if (!RIG_NAMES[a.rig]) throw new Error('rig: skintokens, mixamo or tripo'); ui.rigEngine = a.rig; }
      if (a.detail) { if (!['draft', 'standard', 'high'].includes(a.detail)) throw new Error('detail: draft, standard or high'); if (noDraft(ui.engine, a.detail)) throw new Error(local().vulkan.pixal3d_no_draft); ui.quality = a.detail; }
      saveUi();
      fitDetail();
      return { model: ui.engine, rig: ui.rigEngine, detail: ui.quality };
    },
    engine_setup: async a => {
      await refreshEngines();
      const l = local();
      if (!l) throw new Error('The studio server could not read the engines.');
      if (l.can_install === false) throw new Error(`${l.gpu_note || 'The free engines only run on a Windows PC with an NVIDIA graphics card.'} Nothing can be downloaded on this computer: tell the person, and offer Tripo (paid) or their own model files instead.`);
      if (a.trellis_dir && l.vulkan) { // AMD cards: a trellis.cpp the person already has, used in place (no download)
        const r = await fetch('/api/engine/trellis-dir', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: String(a.trellis_dir) }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'That folder could not be used.');
        await refreshEngines();
        return j;
      }
      const parts = [...new Set((Array.isArray(a.parts) ? a.parts : [a.parts]).map(x => String(x || '').toLowerCase()))].filter(k => l.parts[k]);
      if (!parts.length) throw new Error('parts: any of ' + Object.keys(l.parts).join(', '));
      const comfy = l.comfy && !l.comfy.installed && parts.some(k => !NO_COMFY.includes(k));
      const gb = parts.reduce((n, k) => n + l.parts[k].gb, 0) + (comfy ? l.comfy_gb : 0);
      const what = parts.map(k => `${l.parts[k].title} (${l.parts[k].gb} GB, ${l.parts[k].licence})`).join('; ');
      const gated = parts.includes('motion') ? ' Llama 3 is gated: the person asks for access on its Hugging Face page and signs in on this PC themselves (hf auth login); never ask for or type their token.' : '';
      const card = l.vulkan ? ` ${l.gpu_note}` : l.gpu === null ? ` ${l.gpu_note || 'No NVIDIA graphics card was found on this PC, and these engines need one.'} Tell the person when you ask.`
        : l.gpu && parts.includes('rig') && l.gpu.mb < 15000 ? ` This PC's graphics card has ${Math.round(l.gpu.mb / 1024)} GB, and bones need 16 GB or more: tell the person when you ask.` : '';
      // Words for Claude, who asks the person in the chat: not shown as a message in the window.
      if (a.approved !== true) throw Object.assign(new Error(`This downloads about ${gb.toFixed(1)} GB into ${l.dir}: ${what}${comfy ? `, plus ComfyUI (${l.comfy_gb} GB, GPL-3.0) to run them` : ''}. Ask the person first; on a yes, call again with approved: true.${gated}${card}`), { quiet: true });
      return startSetup(parts);
    },
    balance: () => checkBalance(),
    pipeline: async a => {
      const jobs = Array.isArray(a.jobs) ? a.jobs : [];
      if (!jobs.length) throw new Error('Give jobs: [{name, images: [path]}] or [{name, views: {front, back, left, right}}], or images: [paths] for one model each.');
      await refreshEngines();
      const steps = normalizeSteps(a.steps);
      const eng = { model: a.engine || ui.engine, rig: a.rig_engine || ui.rigEngine };
      if (!ENGINE_NAMES[eng.model]) throw new Error('engine: pixal3d, trellis or tripo');
      if (!RIG_NAMES[eng.rig]) throw new Error('rig_engine: skintokens, mixamo or tripo');
      if (steps.model && noDraft(eng.model, a.detail)) throw new Error(local().vulkan.pixal3d_no_draft);
      showImages(jobs[0]);
      const hasKey = !!(engines && engines.tripo && engines.tripo.key);
      if (((steps.model && eng.model === 'tripo') || (steps.rig && eng.rig === 'tripo')) && !hasKey) {
        throw new Error('Tripo has no API key yet, so the pictures are waiting in the Model tab. The person can paste their own key there (Engine: Tripo), or use the free engines: engine pixal3d and rig_engine skintokens.');
      }
      if (steps.model && LOCAL_MODELS.includes(eng.model)) for (const j of jobs) needLocal(eng.model === 'pixal3d' && j.views && Object.keys(j.views).length > 1 ? 'views' : eng.model, ENGINE_NAMES[eng.model]);
      if (steps.rig && eng.rig === 'skintokens') needLocal('skintokens', 'SkinTokens');
      const cost = estimate(engines && engines.tripo && engines.tripo.prices, jobs.length, steps, eng);
      const paid = [steps.model && eng.model === 'tripo' && 'model', steps.rig && eng.rig === 'tripo' && 'bones', eng.rig === 'tripo' && steps.animate.length && steps.animate.length + ' animations'].filter(Boolean).join(', ');
      if (cost > 0 && a.approved !== true) throw new Error(`This uses about $${cost.toFixed(2)} of the person's Tripo credit for ${jobs.length} model${jobs.length > 1 ? 's' : ''} (${paid}). Ask them first; on a yes, call again with approved: true.`);
      if (pipe.running) throw new Error('A pipeline is already running. Check it with pipeline_status, or stop it with pipeline_stop.');
      ui.engine = eng.model; ui.rigEngine = eng.rig; saveUi(); fitDetail();
      pipe.run({ jobs, steps, engine: eng.model, rigEngine: eng.rig, detail: a.detail || ui.quality, out: a.out || settings.copy_to || null }).catch(e => toast(e.message || String(e), { kind: 'err' }));
      await sleep(400);
      return { started: true, models: jobs.length, steps, engine: eng.model, rig_engine: eng.rig, estimate: cost, note: cost ? 'It runs in the 3D window (a few minutes per model). Check with pipeline_status.' : 'Free: it runs on this PC (about a minute per model, longer for the first). Check with pipeline_status.' };
    },
    pipeline_status: () => pipe.summary() || { running: false, note: 'No pipeline has run yet.' },
    pipeline_stop: () => ({ stopping: pipe.stop() }),
    ...fxc.handlers,
  };
  // Commands wait for the starter robot: the first one after the window opens then sees it, and a
  // file Claude opens right away is not replaced by the robot arriving a moment later. They also
  // wait for the first look at the engines (ten seconds at most): without it, a motion or a model
  // asked for as the window opens was answered "not set up" on a PC where everything is set up.
  let starter = null, firstLook = null;
  const wrapped = Object.fromEntries(Object.entries(handlers).map(([k, fn]) => [k, async args => {
    try { await starter; await firstLook; const r = await fn(args || {}); render(); return r; }
    catch (e) { if (!e || !e.quiet) toast(e.message || String(e), { kind: 'err' }); render(); throw e; }
  }]));
  bridge = startBridge({
    handlers: wrapped, getState: publicState,
    // Back in touch with the server (it may have restarted and forgotten the picture): send it again.
    onStatus: on => { if (on && thumbId && thumbSvg) postPreview(thumbId, thumbSvg).catch(() => {}); },
    onUpdate: function tell() {
      // Not in the middle of a job: reloading would stop it.
      if (busy || pipe.running || motionJob || picJob) return void setTimeout(tell, 5000);
      toast('Just Add Z was updated. Reload to use the new version. Export your model first: the scene is not kept.', { ms: 600000, action: { label: 'Reload', run: () => location.reload() } });
    },
  });

  // ---------- start ----------
  if (tbMode === 'float') placeFloat();
  draw();
  fetch('/api/files?dir=exports').then(r => r.json()).then(j => { exportsList = (j.files || []).slice(0, 20); render(); }).catch(() => {});
  firstLook = Promise.race([refreshEngines(), new Promise(res => setTimeout(res, 10000))]);
  loadSettings();
  if (ui.tab === 'fx') fxc.enter();
  starter = loadStarter().catch(e => { $('load').textContent = 'Could not load Cubi, the starter robot: ' + e.message; });
  window.studio = { viewer, act, state: publicState, fx: fxc, pipe }; // handy for debugging
}

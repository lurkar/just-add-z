// The toolbox panel. Renders from a plain state object and reports what the
// person did through dispatch(), so the same code runs docked, floating, or in
// its own window (where dispatch goes over a BroadcastChannel).

import { PRESETS, RAMP_NAMES } from './fxgen.js';
import { ANCHORS, STYLES, FACINGS, DESTINATIONS } from './fxview.js';
import { icon } from './icons.js';
import { morph, fillRange, fillPct } from './dom.js';
import { estimate, normalizeSteps } from './pipeline.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Math.round(n || 0).toLocaleString('en-US');
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const texLabel = px => !px ? 'none' : px >= 4096 ? `${px} px (4K)` : px >= 2048 ? `${px} px (2K)` : px >= 1024 ? `${px} px (1K)` : `${px} px`;

const TABS = [['model', 'Model'], ['rig', 'Rig'], ['animate', 'Animate'], ['export', 'Export'], ['fx', 'Effects']];
const PRESET_BY_ID = Object.fromEntries(PRESETS.map(p => [p.id, p]));
const GROUPS = [...new Set(PRESETS.map(p => p.group))];
const STEP_LABEL = { model: 'Model', rig: 'Bones', animate: 'Animate', export: 'Export' };
const STEP_ICON = { wait: 'circle', run: 'spinner', done: 'check', skip: 'minus', fail: 'x', you: 'user' };
const stepIcon = s => icon(STEP_ICON[s] || 'circle', 11, s === 'run' ? 'spin' : '');
const STEP_KEYS = ['model', 'rig', 'animate', 'export'];
const usd = n => '$' + (Math.round((+n || 0) * 100) / 100).toFixed(2);
const ENGINES = [
  ['pixal3d', 'Pixal3D · this PC, free'],
  ['trellis', 'TRELLIS.2 · this PC, free'],
  ['tripo', 'Tripo · cloud, paid'],
];
// On an AMD card (Vulkan) TRELLIS.2 comes first and is the default; Pixal3D is experimental there (studio/vulkan.py says why).
const AMD_ENGINES = [
  ['trellis', 'TRELLIS.2 · this PC, free'],
  ['pixal3d', 'Pixal3D (experimental on AMD) · this PC, free'],
  ['tripo', 'Tripo · cloud, paid'],
];
const RIGGERS = [
  ['skintokens', 'SkinTokens · this PC, free'],
  ['mixamo', 'Mixamo · website, free'],
  ['tripo', 'Tripo · cloud, paid'],
];
const FORMATS = [
  ['glb', 'GLB', 'Unity, Godot, Roblox, web'],
  ['fbx', 'FBX', 'Unreal, Unity, Blender'],
  ['usdz', 'USDZ', 'iPhone and iPad AR (no animation)'],
];
export const mixamoUrl = q => `https://www.mixamo.com/#/?page=1&query=${encodeURIComponent(q)}&type=Motion%2CMotionPack`;

export function doneSteps(s) {
  const m = s.v && s.v.model;
  return {
    model: !!m,
    rig: !!(m && m.bones),
    animate: !!(s.v && s.v.clips.length),
    export: !!s.exported,
  };
}

export function mountToolbox(el, { dispatch, files, isWindow = false }) {
  let state = null, holding = false, queued = false, keep = null;

  const picker = (accept, multiple, cb) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept; inp.multiple = multiple;
    inp.onchange = () => { if (inp.files.length) cb([...inp.files]); };
    inp.click();
  };

  el.addEventListener('pointerdown', () => { holding = true; });
  window.addEventListener('pointerup', () => { holding = false; if (queued) { queued = false; draw(); } });

  el.addEventListener('click', e => {
    const t = e.target.closest('[data-a]');
    if (!t || t.disabled || !el.contains(t)) return;
    const a = t.dataset.a, v = t.dataset.v, n = t.dataset.n;
    switch (a) {
      case 'tab': return dispatch({ type: 'tab', tab: v });
      case 'source': return dispatch({ type: 'source', source: v });
      case 'pick-image': return picker('image/*', v === 'auto', list => files('image', list, v));
      case 'clear-image': e.stopPropagation(); return dispatch({ type: 'clearImage', slot: v });
      case 'generate': return dispatch({ type: 'generate' });
      case 'open-file': return picker('.glb,.gltf,.fbx,.obj', true, list => files('model', list));
      case 'face': return dispatch({ type: 'face', deg: +v });
      case 'reduce': return dispatch({ type: 'decimate', keep: +el.querySelector('#tbKeep').value / 100 });
      case 'tex': return dispatch({ type: 'textures', size: +v });
      case 'rig': return dispatch({ type: 'rig' });
      case 'play': return dispatch({ type: 'play', name: n });
      case 'inplace': e.stopPropagation(); return dispatch({ type: 'inPlace', name: n, on: v !== 'on' });
      case 'del': e.stopPropagation(); return dispatch({ type: 'removeClip', name: n });
      case 'speed': return dispatch({ type: 'speed', value: +v });
      case 'add-anim': return picker('.fbx,.glb,.gltf,.bvh', true, list => files('anim', list));
      case 'kimodo': return dispatch({ type: 'kimodo', text: el.querySelector('#tbMotion').value.trim() });
      case 'creature': return dispatch({ type: 'creature', motion: v });
      case 'set': return dispatch({ type: 'set', key: n, value: isNaN(+v) ? v : +v });
      case 'export': return dispatch({ type: 'export' });
      case 'shot': return dispatch({ type: 'screenshot' });
      case 'turntable': return dispatch({ type: 'turntable' });
      case 'reveal': return dispatch({ type: 'reveal', path: n });
      case 'undo': return dispatch({ type: 'undo' });
      case 'redo': return dispatch({ type: 'redo' });
      case 'view': return dispatch({ type: 'view', key: n, value: v });
      case 'mixamo-site': return window.open('https://www.mixamo.com/', '_blank', 'noopener');
      case 'generate-tripo': {
        const pr = prices();
        if (!confirm(`Make a 3D model with Tripo?\n\nThis uses about ${usd(pr.generate)} of your Tripo credit.`)) return;
        return dispatch({ type: 'generate', approved: true });
      }
      case 'auto': {
        const cost = autoCost();
        if (cost > 0 && !confirm(`Make the model, add bones${state.rigEngine === 'tripo' ? ' and 4 animations (idle, walk, run, slash)' : ''}, then export it?\n\nThis uses about ${usd(cost)} of your Tripo credit.`)) return;
        return dispatch({ type: 'auto', approved: cost > 0 });
      }
      case 'make-pic': return dispatch({ type: 'makePicture', prompt: el.querySelector('#tbPicPrompt').value.trim() });
      case 'copy-to': return dispatch({ type: 'copyTo', dir: el.querySelector('#tbCopyTo').value.trim() });
      case 'copy-off': return dispatch({ type: 'copyTo', dir: '' });
      case 'engine-setup': {
        const l = state.engines && state.engines.local;
        if (!l || !l.parts) return;
        const parts = String(v).split(',').filter(k => l.parts[k]);
        const comfy = l.comfy && !l.comfy.installed && parts.some(k => !['rig', 'motion'].includes(k));
        const gb = parts.reduce((t, k) => t + l.parts[k].gb, 0) + (comfy ? l.comfy_gb : 0);
        const lines = parts.map(k => `• ${l.parts[k].title}: ${l.parts[k].gb} GB (${l.parts[k].licence})`);
        if (comfy) lines.push(`• ComfyUI, which runs them: ${l.comfy_gb} GB (GPL-3.0)`);
        const gated = parts.includes('motion') ? `\n\nLlama 3 comes last and needs your free Hugging Face access: ask for it at huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct and sign in on this PC first (Claude in chat can open the sign-in for you).` : '';
        if (!confirm(`Download and set up this free engine?\n\n${lines.join('\n')}\n\nAbout ${gb.toFixed(1)} GB from GitHub and Hugging Face into ${l.dir}. You can keep working while it downloads.${gated}`)) return;
        return dispatch({ type: 'engineSetup', parts });
      }
      case 'rig-tripo': {
        if (!confirm(`Add bones with Tripo?\n\nThis uses about ${usd(prices().rig)} of your Tripo credit.`)) return;
        return dispatch({ type: 'rig', approved: true });
      }
      case 'tripo-anim': {
        const names = [...el.querySelectorAll('input[data-tanim]:checked')].map(i => i.dataset.tanim);
        if (!names.length) return;
        if (!confirm(`Add ${names.length} animation${names.length > 1 ? 's' : ''} (${names.join(', ')}) with Tripo?\n\nThis uses about ${usd(names.length * prices().animation)} of your Tripo credit.`)) return;
        return dispatch({ type: 'tripoAnimate', names, approved: true });
      }
      case 'tripo-save': return saveTripoKey(el.querySelector('#tbTripoKey'));
      case 'tripo-forget':
        if (!confirm('Remove the saved Tripo API key from this computer?')) return;
        return saveTripoKey({ value: '' }, true);
      case 'tripo-balance': return dispatch({ type: 'engineBalance' });
      case 'pipe-stop': return dispatch({ type: 'pipeStop' });
      case 'pipe-clear': return dispatch({ type: 'pipeClear' });
      case 'fx-sel': return dispatch({ type: 'fxSel', index: +v });
      case 'fx-hide': e.stopPropagation(); return dispatch({ type: 'fxHide', index: +v });
      case 'fx-del': e.stopPropagation(); return dispatch({ type: 'fxDel', index: +v });
      case 'fx-add': return dispatch({ type: 'fxAdd' });
      case 'fx-dup': return dispatch({ type: 'fxDup' });
      case 'fx-play': return dispatch({ type: 'fxPlay' });
      case 'fx-stop': return dispatch({ type: 'fxStop' });
      case 'fx-solo': return dispatch({ type: 'fxSolo' });
      case 'fx-repeat': return dispatch({ type: 'fxRepeat', value: +v });
      case 'fx-seed': return dispatch({ type: 'fxSeed' });
      case 'fx-set': return dispatch({ type: 'fxSet', key: n, value: isNaN(+v) ? v : +v });
      case 'fx-save': return dispatch({ type: 'fxSave' });
      case 'fx-save-skill': return dispatch({ type: 'fxSaveSkill' });
      case 'fx-check': return dispatch({ type: 'fxCheck' });
      case 'fx-fix': return dispatch({ type: 'fxFix' });
      case 'fx-video': return dispatch({ type: 'fxVideo', prompt: el.querySelector('#tbFxPrompt').value.trim() });
      case 'fx-video-own': return picker('image/png,image/jpeg,image/webp', false, list => files('fxvideo', list));
      case 'fx-open-sheet': return picker('image/png,image/jpeg,image/webp', false, list => files('fxsheet', list));
      case 'fx-open-frames': return picker('image/png,image/jpeg,image/webp,video/mp4,video/webm', true, list => files('fxframes', list));
    }
  });

  const prices = () => (state && state.engines && state.engines.tripo && state.engines.tripo.prices) || { generate: 0.3, rig: 0.25, animation: 0.1 };
  const autoCost = () => estimate(prices(), 1, normalizeSteps({ model: true, rig: true }), { model: state.engine, rig: state.rigEngine });
  const localInfo = () => (state && state.engines && state.engines.local) || null;
  // On a Mac or Linux the free engines cannot run: their choices say where they do.
  const here = list => (localInfo() && localInfo().can_install === false ? list.map(([k, label]) => [k, label.replace('this PC, free', 'Windows with NVIDIA only')]) : list);
  const isLocal = key => { const l = localInfo(); return !!(l && l[key] && l[key].installed); };
  async function saveTripoKey(input, forget) {
    const key = input ? String(input.value || '').trim() : '';
    if (!forget && !key) return;
    try {
      const r = await fetch('/api/engine/key', { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not save the key.');
      if (input && input.value) input.value = '';
      dispatch({ type: 'engineRefresh' });
    } catch (err) { alert(err.message); }
  }

  el.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.set) dispatch({ type: 'set', key: t.dataset.set, value: t.type === 'checkbox' ? t.checked : t.value });
    if (t.dataset.view) dispatch({ type: 'view', key: t.dataset.view, value: t.checked });
    if (t.id === 'tbKeep') dispatch({ type: 'set', key: 'keep', value: +t.value / 100 });
    if (t.dataset.fx === 'preset') dispatch({ type: 'fxPreset', value: t.value });
    else if (t.dataset.fx) dispatch({ type: 'fxSet', key: t.dataset.fx, value: t.value });
    if (t.dataset.fxc) dispatch({ type: 'fxSet', key: t.dataset.fxc, value: t.checked });
    if (t.dataset.fxalpha) dispatch({ type: 'fxAlpha' });
    if (t.dataset.fxsync) dispatch({ type: 'fxRepeat', value: t.checked ? -1 : 2.5 });
    if (t.id === 'tbFxName') dispatch({ type: 'fxName', value: t.value });
    if (t.id === 'tbFxPrompt') dispatch({ type: 'fxPrompt', value: t.value });
  });

  el.addEventListener('input', e => {
    const t = e.target;
    if (t.type === 'range') fillRange(t);
    if (t.dataset.fxp || t.dataset.fxs) {
      const out = t.parentElement && t.parentElement.querySelector('.val');
      if (out) out.textContent = fmtVal(+t.value, t.dataset.unit || '', t.dataset.fxp ? 100 : 1);
      if (t.dataset.fxp) dispatch({ type: 'fxParam', key: t.dataset.fxp, value: +t.value / 100 });
      else dispatch({ type: 'fxSet', key: t.dataset.fxs, value: +t.value });
      return;
    }
    if (e.target.id !== 'tbKeep') return;
    keep = +e.target.value / 100;
    const out = el.querySelector('#tbKeepOut');
    if (out && state && state.v.model) out.textContent = `${e.target.value}% → about ${num(state.v.model.tris * keep)} triangles`;
  });

  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'tbMotion' && !state.motionJob) dispatch({ type: 'kimodo', text: e.target.value.trim() });
    if (e.key === 'Enter' && e.target.id === 'tbTripoKey') saveTripoKey(e.target);
    if (e.key === 'Enter' && e.target.id === 'tbCopyTo') dispatch({ type: 'copyTo', dir: e.target.value.trim() });
    if (e.key === 'Enter' && e.target.id === 'tbPicPrompt' && !state.picJob) dispatch({ type: 'makePicture', prompt: e.target.value.trim() });
    if (e.key === 'Enter' && e.target.id === 'tbFxPrompt' && !(state.fx && state.fx.video && state.fx.video.running)) dispatch({ type: 'fxVideo', prompt: e.target.value.trim() });
  });

  // Pictures can be dropped straight onto a slot.
  el.addEventListener('dragover', e => {
    const slot = e.target.closest('.slot');
    if (!slot) return;
    e.preventDefault(); e.stopPropagation();
    slot.classList.add('over');
  });
  el.addEventListener('dragleave', e => { const slot = e.target.closest('.slot'); if (slot) slot.classList.remove('over'); });
  el.addEventListener('drop', e => {
    const slot = e.target.closest('.slot');
    if (!slot) return;
    e.preventDefault(); e.stopPropagation();
    slot.classList.remove('over');
    const list = [...e.dataTransfer.files].filter(f => /^image\//.test(f.type));
    if (list.length) files('image', list, slot.dataset.v);
  });

  function fmtVal(v, unit, scale) {
    if (scale === 100) return Math.round(v) + '%';
    const r = Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 100) / 100;
    return r + unit;
  }
  function slider(label, attrs, min, max, step, value, unit = '', scale = 1) {
    return `<div class="sl"><span class="sl-l">${esc(label)}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" ${attrs} data-unit="${esc(unit)}" aria-label="${esc(label)}" style="--p:${fillPct(+value, min, max)}"><span class="val">${fmtVal(+value, unit, scale)}</span></div>`;
  }
  // The browser demo (js/demo.js) has no server behind it: no AI engines, and saved files are downloads.
  const demo = !!window.STUDIO_DEMO;
  const DEMO_INSTALL = '<a href="https://github.com/lurkar/just-add-z#install" target="_blank" rel="noopener">Install Just Add Z</a>';
  const DEMO_HIDE = ['Copy to your project', 'Saved files'];
  const demoNote = () => `<div class="note care">${icon('alert', 12)}Not in the browser demo: this part runs on your own PC. ${DEMO_INSTALL} to use it.</div>`;
  const demoIntro = () => sec('Browser demo',
    `<div class="note" style="margin-top:0;color:var(--muted)">You are trying Just Add Z in your browser. Cubi, your own models, Mixamo animations, skill effects and export all work here, and your files stay in this browser tab. Making models, bones and motions with AI runs on your own PC: ${DEMO_INSTALL} (free).</div>
     <div class="note">Made by lurkar. Independent project, not affiliated with or endorsed by Anthropic.</div>`);
  function sec(title, body) {
    if (demo) {
      if (DEMO_HIDE.includes(title)) return '';
      if (title === 'Export the model' || title === 'Pictures and video') body += '<div class="note">In the browser demo, saved files go to your Downloads folder.</div>';
      body = body.replace("They go to the fx folder inside the studio's exports folder.", 'In the browser demo they go to your Downloads folder.');
    }
    return `<div class="sec">${title ? `<h3>${esc(title)}</h3>` : ''}${body}</div>`;
  }
  function seg(items, current, attrs) {
    return `<div class="seg">${items.map(([v, label, tip]) => `<button ${attrs(v)} class="${String(current) === String(v) ? 'on' : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(label)}</button>`).join('')}</div>`;
  }
  function select(key, items, current) {
    return `<select data-set="${key}">${items.map(([v, l]) => `<option value="${v}"${v === current ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  }

  function slot(name, label, wide) {
    const img = state.images[name];
    return `<div class="slot${wide ? ' one' : ''}${img ? ' has' : ''}" data-a="pick-image" data-v="${name}" title="Click or drop a picture"${img ? ` style="background-image:url('${esc(img.url)}')"` : ''}>
      ${img ? `<span>${esc(label)}</span><button class="mini x" data-a="clear-image" data-v="${name}" title="Remove" aria-label="Remove this picture">${icon('x', 11)}</button>` : `<div>${icon('upload', 18)}<b style="font-weight:500">${esc(label)}</b><small>click or drop</small></div>`}</div>`;
  }

  // What picture makes a good model (the same tips as the README's "Questions from users").
  function picTips() {
    return `<div class="note tips"><b>A good picture:</b> one character standing, facing the front, with the arms a bit away from the body. A T-pose is not needed. Front, side and back views of the same figure give the best model${state.source === 'four' ? '.' : ': <button class="linkish" data-a="source" data-v="four">use Four views</button>.'}</div>`;
  }

  function modelTab() {
    const s = state, m = s.v.model;
    const amd = localInfo() && localInfo().vulkan; // an AMD card: the Vulkan engines (studio/vulkan.py)
    // The picture tips sit right under the picture boxes, so they are read before a picture is picked.
    const slots = (s.source === 'four'
      ? `<div class="slots">${slot('front', 'Front')}${slot('back', 'Back')}${slot('left', 'Left')}${slot('right', 'Right')}</div>`
      : `<div class="slots">${slot('one', 'Your picture', true)}</div>`) + picTips();
    const tripo = s.engine === 'tripo';
    const tk = s.engines && s.engines.tripo && s.engines.tripo.key;
    const pr = prices(), busy = s.pipe && s.pipe.running ? ' disabled' : '';
    let out = pipeCard();
    let make;
    if (demo) out += demoIntro();
    if (tripo) {
      make = tripoBox() + (tk ? `<button class="go" data-a="generate-tripo"${busy}>Generate 3D model · about ${usd(pr.generate)}</button>` + autoButton(busy) : '');
    } else if (isLocal(s.engine) && amd) {
      // AMD cards: trellis.cpp on Vulkan. One picture, trellis.cpp's own triangle budget, and a long wait on an 8 GB card.
      const min = amd.minutes || {};
      // Pixal3D has no Draft on AMD (studio/vulkan.py says why): only Standard and High are shown for it.
      const pix = s.engine === 'pixal3d';
      const details = [['draft', 'Draft', '512 grid, about 150,000 triangles, 1K texture'], ['standard', 'Standard', '1024 grid, about 300,000 triangles, 2K texture'], ['high', 'High', '1024 grid, about 300,000 triangles, 4K texture']].filter(d => !(pix && d[0] === 'draft'));
      make = `<label class="l">Detail</label>${seg(details, pix && s.quality === 'draft' ? 'standard' : s.quality, v => `data-a="set" data-n="quality" data-v="${v}"`)}
        <button class="go" data-a="generate"${busy}>Generate 3D model · free</button>${autoButton(busy)}
        ${amd.advice && s.quality !== 'draft' ? `<div class="note care">${icon('alert', 12)}${esc(amd.advice)}</div>` : ''}
        <div class="note">${s.source === 'four' ? 'On this AMD card only the front picture is used. ' : ''}${pix ? 'Pixal3D has no Draft on AMD cards. ' : ''}Runs on your AMD graphics card through Vulkan, so nothing leaves this PC. Slow: about ${min['512'] || 30} minutes at Draft and ${min['1024'] || 45} at Standard on an 8 GB card. Reduce polygons below makes it lighter.</div>`;
    } else if (isLocal(s.engine)) {
      make = `<label class="l">Detail</label>${seg([['draft', 'Draft', 'About 60,000 triangles, 1K textures'], ['standard', 'Standard', 'About 200,000 triangles, 2K textures'], ['high', 'High', 'About 500,000 triangles, 4K textures']], s.quality, v => `data-a="set" data-n="quality" data-v="${v}"`)}
        <button class="go" data-a="generate"${busy}>Generate 3D model · free</button>${autoButton(busy)}
        <div class="note">${s.source === 'four' && s.engine === 'trellis' ? 'TRELLIS.2 uses only the front picture; Pixal3D uses all the views. ' : ''}Runs on your graphics card, so nothing leaves this PC. About a minute; the first one after a restart takes longer.</div>`;
    } else {
      make = setupBox(amd && s.engine === 'pixal3d' ? 'pixal3d' : '3d');
    }
    out += sec('Make a model from pictures',
      seg([['one', 'One picture'], ['four', 'Four views']], s.source, v => `data-a="source" data-v="${v}"`) + slots + picMaker() +
      `<label class="l">Engine</label>${select('engine', amd ? AMD_ENGINES : here(ENGINES), s.engine)}` +
      (amd && amd.experimental && amd.experimental[s.engine] ? `<div class="note care">${icon('alert', 12)}${esc(amd.experimental[s.engine])}</div>` : '') + make);
    out += sec('Open a file',
      `<div class="btns"><button class="btn" data-a="open-file">Open .glb .fbx .obj…</button></div>
       <div class="note">Or drop it anywhere on the 3D view.</div>`);
    if (!m) return out;
    const k = keep ?? s.keep;
    out += sec('Make it game-ready',
      `<h4 style="margin-top:0">Face the front</h4>
       <div class="btns"><button class="btn" data-a="face" data-v="90" title="Turn left 90°">${icon('rotl')} 90°</button><button class="btn" data-a="face" data-v="180" title="Turn around">180°</button><button class="btn" data-a="face" data-v="-90" title="Turn right 90°">${icon('rotr')} 90°</button></div>
       <h4>Polygons <small style="font-weight:400;color:var(--faint)">now ${num(m.tris)} triangles</small></h4>
       <input type="range" id="tbKeep" min="2" max="100" step="1" value="${Math.round(k * 100)}" aria-label="Polygons to keep" style="--p:${fillPct(Math.round(k * 100), 2, 100)}">
       <div class="kv"><span id="tbKeepOut">${Math.round(k * 100)}% → about ${num(m.tris * k)} triangles</span></div>
       <div class="btns"><button class="btn" data-a="reduce">Reduce polygons</button></div>
       <h4>Texture size <small style="font-weight:400;color:var(--faint)">largest ${texLabel(m.textureMax)}</small></h4>
       ${seg([[512, '512'], [1024, '1K'], [2048, '2K'], [4096, '4K']], 0, v => `data-a="tex" data-v="${v}"${!m.textureMax || m.textureMax <= v ? ' disabled' : ''}`)}
       <div class="note">Shrinks textures larger than the size you pick. Undo with Ctrl+Z.</div>`);
    out += sec('Model', `
      <div class="kv"><span>Name</span><b>${esc(m.name)}</b></div>
      <div class="kv"><span>Triangles</span><b>${num(m.tris)}</b></div>
      <div class="kv"><span>Vertices</span><b>${num(m.verts)}</b></div>
      <div class="kv"><span>Meshes</span><b>${m.meshes}</b></div>
      <div class="kv"><span>Bones</span><b>${m.bones || 'none'}</b></div>
      <div class="kv"><span>Largest texture</span><b>${texLabel(m.textureMax)}</b></div>`);
    return out;
  }

  // A free engine that is not on this PC yet: what it is, its size and licence, and one button.
  function setupBox(part) {
    if (demo) return demoNote();
    const l = localInfo();
    if (!l || !l.parts) return '<div class="note">Checking the engines…</div>';
    const runs = (l.setup || []).filter(x => x.fresh && !['done', 'failed', 'error'].includes(x.state));
    if (runs.length) {
      return runs.map(x => {
        const pct = x.total ? Math.max(2, Math.round(x.done / x.total * 100)) : 2;
        return `<div class="note" style="margin-top:10px">Setting up ${esc((x.parts || []).map(k => (l.parts[k] || { title: k }).title).join(', '))} · ${(x.done / 1e9).toFixed(1)} of ${(x.total / 1e9).toFixed(1)} GB</div>
          <div class="bar"><i class="fill" style="width:${pct}%"></i></div>`;
      }).join('') + '<div class="note">You can keep working while it downloads.</div>';
    }
    // On a Mac or Linux the engines cannot be installed (the server says so): the reason, and no download button.
    if (l.can_install === false) {
      return `<div class="note care" style="margin-top:0">${icon('alert', 12)}${esc(l.gpu_note || 'The free engines only run on a Windows PC with an NVIDIA graphics card.')}${['3d', 'rig'].includes(part) ? ' Tripo (cloud, paid) works on any computer.' : ''}</div>`;
    }
    const amd = l.vulkan;
    if (amd && !l.parts[part]) { // bones, motions from words and effect videos need CUDA
      return `<div class="note care">${icon('alert', 12)}${esc((amd.unavailable || {})[part] || 'This is not available on AMD graphics cards yet.')}</div>`;
    }
    // On AMD, Pixal3D adds five files to TRELLIS.2's set, so without that set both come down together.
    const parts = amd && part === 'pixal3d' && !isLocal('trellis') ? ['3d', 'pixal3d'] : [part];
    const p = parts.length > 1 ? { title: parts.map(k => l.parts[k].title).join(' and '), gb: +parts.reduce((t, k) => t + l.parts[k].gb, 0).toFixed(1), licence: l.parts[part].licence } : l.parts[part];
    const comfy = l.comfy && !l.comfy.installed && !['rig', 'motion'].includes(part);
    const gb = p.gb + (comfy ? l.comfy_gb : 0);
    const failed = (l.setup || []).find(x => ['failed', 'error'].includes(x.state) && (x.parts || []).includes(part));
    const card = { rig: ' with 16 GB or more', motion: ' (Llama 3 uses about 17 GB of it, or runs on the processor when it has less)' }[part] || '';
    // The card as nvidia-smi names it; null when there is none (a server from before this check sends no such key).
    // gpu_note then says which card the PC has instead (AMD, Intel, or an NVIDIA one without its driver).
    const noCard = amd
      ? `<div class="note">${esc(l.gpu_note || '')}</div>`
      : l.gpu === null
      ? `<div class="note care">${icon('alert', 12)}${esc(l.gpu_note || 'No NVIDIA graphics card was found on this PC, and this engine needs one.')}${['3d', 'rig'].includes(part) ? ' Tripo (cloud, paid) works on any PC.' : ''}</div>`
      : l.gpu && part === 'rig' && l.gpu.mb < 15000
        ? `<div class="note care">${icon('alert', 12)}This PC's graphics card has ${Math.round(l.gpu.mb / 1024)} GB, and bones need 16 GB or more. Tripo (cloud, paid) works on any PC.</div>`
        : '';
    return `<div class="note care">${icon('alert', 12)}Not on this PC yet: a free ${gb.toFixed(1)} GB download.</div>${noCard}
      <div class="kv tall"><span>${esc(p.title)}</span><b>${p.gb} GB · ${esc(p.licence)}</b></div>
      ${comfy ? `<div class="kv tall"><span>ComfyUI, which runs it</span><b>${l.comfy_gb} GB · GPL-3.0</b></div>` : ''}
      <button class="go" data-a="engine-setup" data-v="${parts.join(',')}">Download and set up · ${gb.toFixed(1)} GB</button>
      <div class="note">From GitHub and Hugging Face, checked after the download, into ${esc(l.dir)}. ${amd ? `Runs on this PC's AMD card through Vulkan.${part === '3d' ? ' Already have trellis.cpp? Ask Claude in chat to use its folder instead.' : ''}` : `Needs an NVIDIA graphics card${card}.`}${failed && failed.error ? ' The last try stopped: ' + esc(failed.error) : ''}</div>`;
  }

  // Kimodo: words in, a motion for this character out. Set up in two steps, because Llama 3 needs the person's Hugging Face access.
  function motionBox() {
    const s = state, l = localInfo();
    if (s.motionJob) return `<div class="note" style="margin-top:0">${esc(s.motionJob.step || 'Making the motion…')}</div><div class="bar"><i class="fill" style="width:${Math.max(2, s.motionJob.progress || 0)}%"></i></div>`;
    if (!isLocal('kimodo')) return setupBox('motion');
    if (!isLocal('llama')) {
      const runs = l && (l.setup || []).some(x => x.fresh && !['done', 'failed', 'error'].includes(x.state));
      if (runs) return setupBox('motion');
      const failed = l && (l.setup || []).find(x => ['failed', 'error'].includes(x.state) && (x.parts || []).includes('motion'));
      return `<div class="note care" style="margin-top:0">${icon('alert', 12)}Kimodo is set up. Llama 3, which reads the words, still needs your free Hugging Face access.</div>
        <div class="note">Ask for it on <a href="https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct" target="_blank" rel="noopener">the Llama 3 page</a> (Meta answers by hand), sign in on this PC, then download it here: 16.1 GB.${failed && failed.error ? ' The last try stopped: ' + esc(failed.error) : ''}</div>
        <button class="go" data-a="engine-setup" data-v="motion">Download Llama 3 · 16.1 GB</button>`;
    }
    return `<input type="text" id="tbMotion" placeholder="e.g. a tired zombie walk">
      <button class="go" data-a="kimodo">Generate with Kimodo</button>
      <div class="note">Runs on this PC, free: 5 seconds of motion, about a minute. Each try is different; keep the ones you like.</div>`;
  }

  // No picture yet: the picture maker makes one from words (free, on this PC), if it is set up.
  function picMaker() {
    const s = state, want = s.source === 'four' ? 'front' : 'one';
    if (s.picJob) return `<div class="note" style="margin-top:8px">${esc(s.picJob.step || 'Making the picture…')}</div><div class="bar"><i class="fill" style="width:${Math.max(2, s.picJob.progress || 0)}%"></i></div>`;
    if (s.images[want]) return '';
    if (!isLocal('pictures')) {
      const l = localInfo();
      if (!l || !l.parts || !l.parts.pictures || l.can_install === false) return '';
      return `<div class="note" style="margin-top:8px">No picture? The free picture maker draws one from words on this PC (${l.parts.pictures.gb} GB download). <button class="linkish" data-a="engine-setup" data-v="pictures">Set it up</button></div>`;
    }
    return `<label class="l">No picture? Describe one</label>
      <input type="text" id="tbPicPrompt" placeholder="a dwarf blacksmith with a big hammer" spellcheck="false">
      <div class="btns"><button class="btn" data-a="make-pic">Make a picture · free</button></div>`;
  }

  function autoButton(busy) {
    const cost = autoCost();
    const label = state.rigEngine === 'tripo' ? 'Make, rig, animate and export' : state.rigEngine === 'mixamo' ? 'Make it and get it ready for Mixamo' : 'Make, rig and export';
    return `<button class="btn wide" data-a="auto"${busy}>${label} · ${cost > 0 ? 'about ' + usd(cost) : 'free'}</button>`;
  }

  function tripoBox() {
    if (demo) return demoNote();
    const t = state.engines && state.engines.tripo, pr = prices();
    if (!t) return '<div class="note">Checking the engine…</div>';
    if (t.key) {
      const bal = state.balance ? `${usd(state.balance.amount != null ? state.balance.amount : (state.balance.balance || 0) / 100)}` : '—';
      return `<div class="kv"><span>Tripo key</span><b>saved (${esc(t.hint || '')})${t.test ? ' · test server' : ''}</b></div>
        <div class="kv"><span>Balance</span><b>${bal}</b></div>
        <div class="btns"><button class="btn" data-a="tripo-balance">Check balance</button><button class="btn" data-a="tripo-forget">Remove key</button></div>
        <div class="note">Tripo prices (Nov 2026): about ${usd(pr.generate)} a model, ${usd(pr.rig)} for bones, ${usd(pr.animation)} an animation. Every paid step asks you first.</div>`;
    }
    return `<label class="l">Your Tripo API key</label>
      <input type="password" id="tbTripoKey" placeholder="tsk_…" autocomplete="off" spellcheck="false">
      <div class="btns"><button class="btn" data-a="tripo-save">Save key</button><a class="btn" href="https://developers.tripo3d.ai/en" target="_blank" rel="noopener">Get a key</a></div>
      <div class="note">The key stays on this computer (in the studio's own settings file) and is never shown again. Tripo charges about ${usd(pr.generate)} a model, ${usd(pr.rig)} for bones and ${usd(pr.animation)} an animation; every paid step asks you first.</div>`;
  }

  function pipeCard() {
    const p = state.pipe;
    if (!p) return '';
    const rows = p.jobs.map(j => {
      const running = STEP_KEYS.map(k => j.steps[k]).find(x => x.s === 'run' || x.s === 'you' || x.s === 'fail');
      return `<div class="pjob">
        <div class="pthumbs">${j.thumbs.slice(0, 4).map(t => `<i style="background-image:url('${esc(t.url)}')" title="${esc(t.view)}"></i>`).join('') || '<i class="none"></i>'}</div>
        <div class="pbody"><b>${esc(j.name)}</b>
          <div class="psteps">${STEP_KEYS.map(k => { const x = j.steps[k]; return `<span class="pst ${x.s}" title="${esc(x.note)}">${stepIcon(x.s)}${STEP_LABEL[k]}${x.s === 'run' ? ` ${x.p}%` : ''}</span>`; }).join('')}</div>
          ${running && running.note ? `<div class="pnote ${running.s}">${esc(running.note)}</div>` : j.error ? `<div class="pnote fail">${esc(j.error)}</div>` : j.note ? `<div class="pnote">${esc(j.note)}</div>` : ''}
        </div></div>`;
    }).join('');
    return sec(p.running ? 'Automatic pipeline · working' : 'Automatic pipeline',
      rows + (p.engine === 'tripo' || p.rigEngine === 'tripo' || p.cost > 0 ? `<div class="kv"><span>Tripo credit used</span><b>${usd(p.cost)}</b></div>` : '<div class="kv"><span>Cost</span><b>free · this PC</b></div>') +
      (p.note && !p.running ? `<div class="note" style="margin-top:0">${esc(p.note)}</div>` : '') +
      `<div class="btns">${p.running ? '<button class="btn" data-a="pipe-stop">Stop after this step</button>' : '<button class="btn" data-a="pipe-clear">Clear</button>'}</div>`);
  }

  function rigTab() {
    const s = state, m = s.v.model;
    if (!m) return sec('Rig', '<div class="note" style="margin-top:0">Load or generate a model first.</div>');
    let out;
    if (m.bones) {
      const human = m.humanoid >= 15;
      out = sec('Skeleton', `
        <div class="kv"><span>Bones</span><b>${m.bones}</b></div>
        <div class="kv"><span>Main body bones found</span><b>${m.humanoid} of 22</b></div>
        <div class="note ${human ? 'good' : 'care'}">${human ? icon('check', 12) + 'Ready for Mixamo and other humanoid animations.' : icon('alert', 12) + 'This skeleton does not look like a human one, so Mixamo animations may not fit.' + (m.creature && !m.creature.reason && m.creature.legs >= 4 ? ` It has ${m.creature.legs} legs: use Creature motions in the Animate tab.` : '')}</div>
        <label class="tg">Show bones <input type="checkbox" data-view="bones"${s.v.settings.bones ? ' checked' : ''}></label>`);
    } else {
      out = sec('Skeleton', `<div class="note" style="margin-top:0">This model has no skeleton yet. Add one to animate it.</div>`);
    }
    const tk = s.engines && s.engines.tripo && s.engines.tripo.key;
    const off = m.bones || (s.pipe && s.pipe.running) ? ' disabled' : '';
    let how;
    if (s.rigEngine === 'tripo') {
      how = tk ? `<button class="go" data-a="rig-tripo"${off}>Add bones with Tripo · about ${usd(prices().rig)}</button>` : '<div class="note">Add your Tripo API key first (Model tab, Engine: Tripo).</div>';
    } else if (s.rigEngine === 'mixamo') {
      how = `<button class="go" data-a="rig">Open mixamo.com</button>
        <div class="note">Export the model as FBX, upload it at mixamo.com (Upload Character), then drop the rigged FBX back here.</div>`;
    } else if (isLocal('skintokens')) {
      how = `<button class="go" data-a="rig"${off}>Add bones · free</button>
        <div class="note">SkinTokens runs on your graphics card (one to four minutes; the first after a restart takes longest). It works best on a character standing in a T or A pose.</div>`;
    } else {
      how = setupBox('rig');
    }
    out += sec(m.bones ? 'Rig again' : 'Auto-rig',
      `<label class="l" style="margin-top:0">Engine</label>${select('rigEngine', here(RIGGERS), s.rigEngine)}${how}${m.bones && s.rigEngine !== 'mixamo' ? '<div class="note">This model already has bones.</div>' : ''}`);
    return out;
  }

  function animateTab() {
    const s = state, v = s.v, m = v.model;
    if (!m) return sec('Animate', '<div class="note" style="margin-top:0">Load or generate a model first.</div>');
    const rows = v.clips.length ? v.clips.map(c => `
      <div class="row${c.name === v.current ? ' sel' : ''}" data-a="play" data-n="${esc(c.name)}" title="Play">
        <span class="nm">${c.name === v.current && v.playing ? icon('play', 11) : ''}${esc(c.name)}</span><small>${c.duration}s</small>
        <button class="mini${c.inPlace ? ' on' : ''}" data-a="inplace" data-n="${esc(c.name)}" data-v="${c.inPlace ? 'on' : 'off'}" title="Keep the character in place (for game engines)">In place</button>
        <button class="mini ico" data-a="del" data-n="${esc(c.name)}" title="Delete" aria-label="Delete ${esc(c.name)}">${icon('x', 12)}</button>
      </div>`).join('') : '<div class="note" style="margin-top:0">No animations yet.</div>';
    const speeds = [[0.5, '0.5×'], [1, '1×'], [1.5, '1.5×'], [2, '2×']];
    if (!speeds.some(([x]) => x === v.speed)) speeds.push([v.speed, v.speed + '×']);
    let out = sec('Animations', rows +
      `<label class="l">Speed</label>${seg(speeds, v.speed, x => `data-a="speed" data-v="${x}"`)}
       <div class="btns"><button class="btn" data-a="add-anim">Add animation file…</button></div>
       <div class="note">Drop a Mixamo .fbx or a motion-capture .bvh on the 3D view and it is fitted to this character.</div>`);
    if (m.bones) {
      out += sec(s.suggestNote ? 'Claude suggests' : 'Ideas from Mixamo',
        (s.suggestNote ? `<div class="note" style="margin:0 0 8px">${esc(s.suggestNote)}</div>` : '') +
        `<div class="chips">${s.suggestions.map(x => `<a href="${esc(mixamoUrl(x.query || x.label))}" target="_blank" rel="noopener" title="${esc(x.why || 'Search Mixamo')}">${esc(x.label)}</a>`).join('')}</div>
         <div class="note">Opens Mixamo (free Adobe account). Download as FBX, then drop it here. Ask Claude in chat for ideas that fit your character.</div>`);
    }
    if (s.tripoRig) {
      const pres = (s.engines && s.engines.tripo && s.engines.tripo.presets) || ['idle', 'walk', 'run', 'jump', 'slash', 'shoot', 'hurt', 'fall', 'turn', 'climb', 'dive'];
      const have = new Set(v.clips.map(c => c.name.toLowerCase()));
      out += sec('Tripo animations',
        `<div class="checks">${pres.map(n => `<label class="ck${have.has(n) ? ' had' : ''}"><input type="checkbox" data-tanim="${esc(n)}"${have.has(n) ? ' disabled' : ''}> ${esc(n)}</label>`).join('')}</div>
         <div class="btns"><button class="btn" data-a="tripo-anim"${s.pipe && s.pipe.running ? ' disabled' : ''}>Add the ticked ones</button></div>
         <div class="note">This model was rigged by Tripo, so its preset animations fit it exactly. About ${usd(prices().animation)} each.</div>`);
    }
    if (m.bones && m.humanoid < 15) {
      const c = m.creature;
      out += sec('Creature motions', c && !c.reason && c.legs >= 4
        ? `<div class="note" style="margin-top:0">Found ${c.legs} legs (${c.left} left, ${c.right} right). Made on this PC in a moment, free.</div>
           ${c.broken ? `<div class="note care">${icon('alert', 12)}${c.broken === 1 ? 'One leg is' : c.broken + ' legs are'} tied to the wrong bones. The first motion gives ${c.broken === 1 ? 'it new bones' : 'them new bones'}, mirrored from the other side (undo works).</div>` : ''}
           <div class="btns">${[['walk', 'Walk'], ['idle', 'Idle'], ['bite', 'Bite'], ['spit', 'Spit']].map(([k, l]) => `<button class="btn" data-a="creature" data-v="${k}">${l}</button>`).join('')}</div>
           <div class="note">For spiders, insects and other many-legged bodies. Bite and Spit are attacks (Spit is a shot from the mouth: a web, acid, fire). Turn the creature to face the front first (Model tab).</div>`
        : `<div class="note" style="margin-top:0">${esc((c && c.reason) || 'No legs found.')} Creature motions need bones and at least two legs on each side.</div>`);
    }
    if (m.bones) out += sec('Describe a motion', motionBox());
    return out;
  }

  function fxTab() {
    const f = state.fx;
    if (!f) return sec('Effects', '<div class="note" style="margin-top:0">Loading…</div>');
    const L = f.layers[f.sel] || f.layers[0];
    const P = L && L.preset ? PRESET_BY_ID[L.preset] : null;
    const anchorName = id => (ANCHORS.find(a => a[0] === id) || [id, id])[1];
    let out = sec('Skill layers',
      `<div class="files">${f.layers.map((x, i) => `<div class="row${i === f.sel ? ' sel' : ''}" data-a="fx-sel" data-v="${i}" title="Edit this layer">
          <span class="nm">${x.hidden ? '<s>' : ''}${esc(x.name)}${x.hidden ? '</s>' : ''}</span><small>${esc(anchorName(x.anchor))}${x.to ? ` → ${esc(anchorName(x.to))}` : ''}${x.start ? ` · ${x.start}s` : ''}</small>
          <button class="mini" data-a="fx-hide" data-v="${i}" title="Hide or show this layer">${x.hidden ? 'Show' : 'Hide'}</button><button class="mini ico" data-a="fx-del" data-v="${i}" title="Remove" aria-label="Remove ${esc(x.name)}">${icon('x', 12)}</button></div>`).join('')}</div>
       <div class="btns"><button class="btn" data-a="fx-add">${icon('plus')}Add layer</button><button class="btn" data-a="fx-dup">${icon('copy')}Duplicate</button></div>
       <div class="btns">${f.playing ? `<button class="btn on" data-a="fx-stop">${icon('stop')}Stop</button>` : `<button class="btn" data-a="fx-play">${icon('play')}Play</button>`}<button class="btn${f.solo ? ' on' : ''}" data-a="fx-solo" title="This layer alone, big, on black">Solo view</button></div>
       <label class="tg">Time it to the animation <input type="checkbox" data-fxsync="1"${f.repeat < 0 ? ' checked' : ''}></label>
       ${f.repeat < 0
        ? '<div class="note">The layers start each time the animation starts. "Starts at" is seconds into the animation, so a hit can land on its frame.</div>'
        : `<label class="l">Play again every</label>${seg([[0, 'Once'], [1.5, '1.5 s'], [2.5, '2.5 s'], [4, '4 s']], f.repeat, v => `data-a="fx-repeat" data-v="${v}"`)}`}`);
    if (!L) return out;
    const info = f.sheetInfo;
    let pic = '';
    if (P) {
      pic += `<select data-fx="preset">${GROUPS.map(g => `<optgroup label="${esc(g)}">${PRESETS.filter(p => p.group === g).map(p => `<option value="${p.id}"${p.id === L.preset ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</optgroup>`).join('')}</select>
        <div class="btns"><button class="btn" data-a="fx-seed" title="Same settings, a different random shape">${icon('dice')}Another version</button></div>
        ${P.params.map(([k, label]) => slider(label, `data-fxp="${k}"`, 0, 100, 1, Math.round((L.params[k] ?? 0.5) * 100), '', 100)).join('')}
        <label class="l">Frames</label>${seg([[16, '16 (4×4)'], [36, '36 (6×6)'], [64, '64 (8×8)']], L.frames, v => `data-a="fx-set" data-n="frames" data-v="${v}"`)}
        <label class="l">Frame size</label>${seg([[128, '128'], [208, '208'], [256, '256'], [512, '512']], L.cell, v => `data-a="fx-set" data-n="cell" data-v="${v}"`)}
        <label class="l">Colour</label>${seg([['color', 'Coloured', 'Coloured on black'], ['heat', 'Grey', 'Grey heat map: your game adds the colour']], L.color, v => `data-a="fx-set" data-n="color" data-v="${v}"`)}
        ${L.color === 'color' ? `<select data-fx="ramp">${Object.entries(RAMP_NAMES).map(([k, n]) => `<option value="${k}"${k === L.ramp ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>` : ''}
        ${P.loop === 'choice' ? `<label class="tg">Loops (plays round and round) <input type="checkbox" data-fxc="loop"${(L.loop == null ? P.loopDefault : L.loop) ? ' checked' : ''}></label>` : `<div class="note" style="margin-top:6px">${P.loop === 'always' ? 'Loops: the last frame runs into the first.' : 'Plays once, start to finish.'}</div>`}
        ${slider('Brightness', 'data-fxs="gain"', 0.2, 3, 0.05, L.gain, '×')}`;
    } else {
      pic += `<div class="kv"><span>Your picture</span><b title="${esc(L.image && L.image.name)}">${esc(L.image ? L.image.name : L.name)}</b></div>
        <label class="tg">Loops <input type="checkbox" data-fxc="loop"${L.loop ? ' checked' : ''}></label>
        <select data-fx="preset"><option value="" selected>Make a new picture instead…</option>${PRESETS.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>`;
    }
    if (f.thumb) pic += `<img class="sheet" src="${esc(f.thumb)}" alt="The flipbook sheet">`;
    if (info) pic += `<div class="note" style="margin-top:4px">${info.cols}×${info.rows} · ${info.frames} frames · ${info.w}×${info.h} px · ${info.loop ? 'loops' : 'plays once'}</div>`;
    pic += slider('Playback speed', 'data-fxs="fps"', 6, 60, 1, L.fps, ' fps');
    out += sec(`Picture: ${L.name}`, pic);
    const many = L.style !== 'one';
    out += sec('On the character',
      `<label class="l" style="margin-top:0">Where</label><select data-fx="anchor">${ANCHORS.map(([k, n]) => `<option value="${k}"${k === L.anchor ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
       <label class="l">Flies to</label><select data-fx="to">${DESTINATIONS.map(([k, n]) => `<option value="${k}"${k === (L.to || '') ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
       <label class="l">How many</label>${seg(STYLES, L.style, v => `data-a="fx-set" data-n="style" data-v="${v}"`)}
       ${slider('Size', 'data-fxs="size"', 0.05, 4, 0.05, L.size, ' m')}
       ${many ? slider(L.style === 'stream' ? 'Per second' : 'Count', 'data-fxs="count"', 1, 40, 1, L.count) + slider('Spread', 'data-fxs="spread"', 0, 1.5, 0.05, L.spread, ' m') : ''}
       ${slider('Rise', 'data-fxs="rise"', -1, 3, 0.05, L.rise, ' m/s')}
       ${slider('Starts at', 'data-fxs="start"', 0, 3, 0.05, L.start, ' s')}
       ${slider('Speed', 'data-fxs="speed"', 0.25, 3, 0.05, L.speed, '×')}
       ${L.style === 'stream' || (P && (P.loop === 'always' || (P.loop === 'choice' && (L.loop == null ? P.loopDefault : L.loop)))) || (!P && L.loop) ? slider(L.style === 'stream' ? 'Stream for' : 'Stays for', 'data-fxs="hold"', 0.3, 6, 0.1, L.hold, ' s') : ''}
       <label class="l">Facing</label>${seg(FACINGS, L.facing, v => `data-a="fx-set" data-n="facing" data-v="${v}"`)}
       <label class="l">Blend</label>${seg([['add', 'Glow'], ['smoke', 'Smoke (dark)']], L.blend, v => `data-a="fx-set" data-n="blend" data-v="${v}"`)}`);
    out += sec('Save',
      `<label class="l" style="margin-top:0">Skill name</label><input type="text" id="tbFxName" value="${esc(f.name)}" spellcheck="false">
       <label class="tg">Also save a see-through copy <input type="checkbox" data-fxalpha="1"${f.alpha ? ' checked' : ''}></label>
       <div class="btns"><button class="btn" data-a="fx-save">Save this picture</button><button class="btn" data-a="fx-save-skill">Save the whole skill</button></div>
       <div class="note">Sheets are saved on pure black (black = see-through with additive blending), with a .json that Pixi and three.js read. They go to the fx folder inside the studio's exports folder.</div>
       ${(f.saved || []).slice(0, 3).map(x => `<div class="row"><span class="nm" title="${esc(x.png)}">${esc(x.name)}</span><small>${esc(x.grid)}</small><button class="mini" data-a="reveal" data-n="${esc(x.png)}">Show</button></div>`).join('')}`);
    const c = f.check;
    out += sec('Bring your own',
      `<div class="btns"><button class="btn" data-a="fx-open-sheet">Open a sheet…</button><button class="btn" data-a="fx-open-frames">Frames or a video…</button></div>
       <div class="note" style="margin-top:4px">A sheet from Codex or any image tool (the grid comes from a name like "-4x4"), or numbered frames, an MP4 or a WebM. Your file is never changed.</div>
       ${c ? `<div class="check ${c.verdict === 'good' ? 'ok' : 'warn'}"><b>${c.verdict === 'good' ? icon('check') + 'Ready for a game' : icon('alert') + 'Needs fixing'}</b>${(c.problems || []).length ? `<ul>${c.problems.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : `<div>${c.grid[0]}×${c.grid[1]} frames, each inside its cell${c.offCenter ? '' : ' and centred'}; black is black.</div>`}${(c.notes || []).length ? `<div class="note" style="margin-top:4px">${c.notes.map(esc).join(' ')}</div>` : ''}</div>` : ''}
       <div class="btns"><button class="btn" data-a="fx-check">Check this picture</button><button class="btn" data-a="fx-fix" title="Centres the frames, fades each cell to black at its edge, makes the background pure black. Saves a copy.">Fix and save a copy</button></div>`);
    const vid = f.video;
    let ai;
    if (vid && vid.running) {
      ai = `<div class="note" style="margin-top:0">${esc(vid.step || 'Working…')}</div><div class="bar"><i class="fill" style="width:${Math.max(2, vid.progress || 0)}%"></i></div>`;
    } else if (isLocal('video')) {
      ai = `<div class="note" style="margin-top:0">Wan 2.2 turns one picture into a short moving effect on your graphics card, free. It starts from the fullest frame of this layer, or from your own picture, and comes back as a new layer.</div>
        <label class="l">What should happen</label>
        <input type="text" id="tbFxPrompt" value="${esc(f.prompt || '')}" placeholder="the fire swirls up and fades away" spellcheck="false">
        <button class="go" data-a="fx-video">Make a video from this layer · free</button>
        <div class="btns"><button class="btn" data-a="fx-video-own">Start from my picture…</button></div>
        ${vid && vid.error ? `<div class="note care">${icon('alert', 12)}${esc(vid.error)}</div>` : ''}`;
    } else {
      ai = setupBox('video');
    }
    out += sec('AI video · fire, smoke, water', ai);
    return out;
  }

  function exportTab() {
    const s = state, m = s.v.model;
    const fmt = FORMATS.find(f => f[0] === s.format) || FORMATS[0];
    let out = sec('Export the model',
      seg(FORMATS, s.format, v => `data-a="set" data-n="format" data-v="${v}"`) +
      `<div class="note" style="margin-top:0">${esc(fmt[2])}</div>
       <label class="tg">Include animations <input type="checkbox" data-set="anims"${s.anims && s.format !== 'usdz' ? ' checked' : ''}${s.format === 'usdz' ? ' disabled' : ''}></label>
       <button class="go" data-a="export"${m ? '' : ' disabled'}>Export ${esc(fmt[1])}</button>
       ${m && m.aiLabel ? `<div class="note">Made with ${esc(m.aiLabel)} AI. Every file exported from it keeps that label, as ${esc(m.aiLabel)}'s terms require.</div>` : ''}`);
    out += sec('Copy to your project',
      s.copyTo
        ? `<div class="kv"><span>Also copies to</span><b title="${esc(s.copyTo)}">${esc(s.copyTo)}</b></div>
           <div class="btns"><button class="btn" data-a="copy-off">Stop copying</button></div>
           <div class="note">Every export and every finished pipeline model also lands there. The copy in the studio's exports folder stays.</div>`
        : `<div class="note" style="margin-top:0">Off. Paste a folder, for example your game's models folder, and finished exports are copied there too.</div>
           <input type="text" id="tbCopyTo" placeholder="${/Mac/.test(navigator.userAgent) ? '/Users/you/MyGame/models' : 'C:\\MyGame\\models'}" spellcheck="false">
           <div class="btns"><button class="btn" data-a="copy-to">Use this folder</button></div>`);
    out += sec('Pictures and video',
      `<div class="btns"><button class="btn" data-a="shot">Screenshot</button></div>
       <label class="tg">Transparent background <input type="checkbox" data-set="transparent"${s.transparent ? ' checked' : ''}></label>
       <label class="l">Turntable video length</label>${seg([[4, '4 s'], [6, '6 s'], [10, '10 s']], s.seconds, v => `data-a="set" data-n="seconds" data-v="${v}"`)}
       <div class="btns"><button class="btn" data-a="turntable"${m ? '' : ' disabled'}>Record turntable</button></div>`);
    const list = (s.exports || []).slice(0, 8);
    out += sec('Saved files', list.length
      ? `<div class="files">${list.map(f => `<div class="row"><span class="nm" title="${esc(f.path)}">${esc(f.name)}</span><small>${mb(f.size)}</small><button class="mini" data-a="reveal" data-n="${esc(f.path)}">Show</button></div>`).join('')}</div>`
      : '<div class="note" style="margin-top:0">Nothing saved yet. Files go to the studio exports folder.</div>');
    return out;
  }

  function viewSec() {
    const st = state.v.settings;
    return sec('View',
      `<label class="tg">Grid <input type="checkbox" data-view="grid"${st.grid ? ' checked' : ''}></label>
       <label class="tg">Shadows <input type="checkbox" data-view="shadows"${st.shadows ? ' checked' : ''}></label>
       <label class="tg">Bones <input type="checkbox" data-view="bones"${st.bones ? ' checked' : ''}></label>
       <label class="l">Mouse</label>${seg([['blender', 'Blender style'], ['simple', 'Simple']], st.controls, v => `data-a="view" data-n="controls" data-v="${v}"`)}
       <div class="note" style="margin-top:0">${st.controls === 'blender' ? 'Middle mouse turns the view, Shift + middle pans, wheel zooms, left click selects. Alt + left drag also turns.' : 'Left drag turns the view, right drag pans, wheel zooms, click selects.'}</div>`);
  }

  function draw() {
    if (!state) return;
    if (holding) { queued = true; return; }
    const s = state, done = doneSteps(s);
    const tab = { model: modelTab, rig: rigTab, animate: animateTab, fx: fxTab, export: exportTab }[s.tab] ? s.tab : 'model';
    let html = '';
    if (s.busy) html += `<div class="busy-note" data-key="busy">${esc(s.busy)}</div>`;
    if (isWindow) html += `<div class="undo-row" data-key="undo"><button class="btn" data-a="undo"${s.v.undo ? '' : ' disabled'} title="Ctrl+Z">${icon('undo')}<span class="ell">${esc(s.v.undo ? 'Undo ' + s.v.undo.toLowerCase() : 'Undo')}</span></button><button class="btn" data-a="redo"${s.v.redo ? '' : ' disabled'} title="Ctrl+Shift+Z">${icon('redo')}Redo</button></div>`;
    html += `<div class="tabs" data-key="tabs" role="tablist">${TABS.map(([k, l]) => `<button data-a="tab" data-v="${k}" role="tab" aria-selected="${tab === k}" class="${tab === k ? 'on' : ''}"${isWindow && done[k] ? ' title="Done"' : ''}>${isWindow && done[k] ? icon('check', 11) : ''}${l}</button>`).join('')}</div>`;
    if (s.pipe && s.pipe.running && tab !== 'model') html += `<div class="busy-note" data-key="pipe-note">Automatic pipeline working · see the Model tab</div>`;
    // Each tab is its own block, so switching tabs swaps it whole instead of blending one into the other.
    const fxKey = tab === 'fx' && s.fx ? `-${s.fx.sel}-${(s.fx.layers[s.fx.sel] || {}).preset || 'own'}` : '';
    html += `<div data-key="tab-${tab}${fxKey}">${{ model: modelTab, rig: rigTab, animate: animateTab, fx: fxTab, export: exportTab }[tab]()}${tab !== 'fx' ? viewSec() : ''}</div>`;
    const before = el.querySelector('[data-key^="tab-"]');
    const swapped = !before || before.getAttribute('data-key').split('-')[1] !== tab;
    morph(el, html);
    if (swapped) el.scrollTop = 0;
  }

  return {
    render(s) {
      if (state && s.keep !== state.keep) keep = null;
      if (state && state.v.model && s.v.model && s.v.model.tris !== state.v.model.tris) keep = null;
      state = s;
      draw();
    },
  };
}

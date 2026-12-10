// The automatic pipeline: pictures in, a game-ready model out. Per model:
// make it (Pixal3D or TRELLIS.2 on this PC, or Tripo), add bones (SkinTokens
// on this PC, Tripo, or the free Mixamo route), put animations on it, export.
// The person sees each step in the toolbox.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const titled = s => String(s).replace(/(^|[\s_-])([a-z])/g, (m, a, b) => (a ? ' ' : '') + b.toUpperCase()).trim();
export const STEP_KEYS = ['model', 'rig', 'animate', 'export'];
export const DEFAULT_ANIMS = ['idle', 'walk', 'run', 'slash'];
export const LOCAL_MODELS = ['pixal3d', 'trellis'];
export const LOCAL_RIGS = ['skintokens'];
// How much detail a model made on this PC keeps (triangles, texture size in px).
export const DETAIL = { draft: { faces: 60000, texture: 1024 }, standard: { faces: 200000, texture: 2048 }, high: { faces: 500000, texture: 4096 } };
const secs = t => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || `The studio server answered ${r.status}.`);
  return j;
}
export const engineStatus = () => fetch('/api/engine/status').then(r => r.json());
export const saveKey = key => post('/api/engine/key', { key });
export async function engineBalance() {
  const r = await fetch('/api/engine/balance');
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not read the balance.');
  return j;
}

// Runs one engine job on the server and waits for it, reporting progress.
export async function runJob(kind, args, onProgress, stopped) {
  const { id } = await post('/api/engine/job', { kind, args });
  for (;;) {
    await sleep(1500);
    if (stopped && stopped()) { await post('/api/engine/cancel', { id }).catch(() => {}); throw new Error('Stopped.'); }
    const r = await fetch('/api/engine/job?id=' + encodeURIComponent(id));
    const j = await r.json().catch(() => ({}));
    if (onProgress) onProgress(j);
    if (j.status === 'done') return j;
    if (j.status === 'failed' || !r.ok) throw new Error(j.error || 'The engine failed.');
  }
}

// Only Tripo costs money; Tripo's preset animations need a Tripo rig, otherwise they come from Mixamo (free).
export function estimate(prices, jobs, steps, eng = {}) {
  const p = prices || { generate: 0.3, rig: 0.25, animation: 0.1 };
  const model = eng.model || 'tripo', rig = eng.rig || 'tripo';
  const anims = Array.isArray(steps.animate) && rig === 'tripo' ? steps.animate.length : 0;
  const per = (steps.model && model === 'tripo' ? p.generate : 0) + (steps.rig && rig === 'tripo' ? p.rig : 0) + anims * p.animation;
  return Math.round(per * jobs * 100) / 100;
}

export function normalizeSteps(st) {
  const s = st || {};
  const anim = s.animate === false ? [] : Array.isArray(s.animate) ? s.animate.map(String).slice(0, 12) : s.animate === true || s.animate == null ? DEFAULT_ANIMS : [];
  const exp = s.export === false ? [] : Array.isArray(s.export) ? s.export.filter(f => ['glb', 'fbx', 'usdz'].includes(f)) : ['glb'];
  return { model: s.model !== false, rig: s.rig !== false, animate: anim, export: exp };
}

export class Pipeline {
  // ctx: { viewer, showImages(job), load(url, name, as) -> result, exportModel(fmt, anims) -> saved,
  //        suggest(names), engine() -> 'pixal3d'|'trellis'|'tripo', rigEngine() -> 'skintokens'|'mixamo'|'tripo',
  //        render(), toast(text, opts), copyOut(path, dir) }
  constructor(ctx) {
    this.ctx = ctx;
    this.state = null;
    this.stopping = false;
    this.tripo = null; // { model, rig, rigType, modelName } for the model on screen
  }
  get running() { return !!(this.state && this.state.running); }
  view() { return this.state ? JSON.parse(JSON.stringify(this.state)) : null; }
  summary() {
    const s = this.state;
    if (!s) return null;
    return {
      running: s.running, engine: s.engine, rigEngine: s.rigEngine, cost: s.cost, note: s.note,
      jobs: s.jobs.map(j => ({ name: j.name, steps: Object.fromEntries(STEP_KEYS.map(k => [k, j.steps[k].s + (j.steps[k].s === 'run' ? ` ${j.steps[k].p}%` : '')])), note: j.note, files: j.files, error: j.error })),
    };
  }
  stop() {
    if (!this.running) return false;
    this.stopping = true;
    this.state.note = 'Stopping after this step…';
    this.ctx.render();
    return true;
  }
  clear() { if (!this.running) { this.state = null; this.ctx.render(); } }

  set(job, key, s, p = 0, note = '') {
    job.steps[key] = { s, p: Math.round(p), note };
    this.ctx.render();
  }

  // spec: { jobs: [{ name, images: [{url, local, name}] } | { name, views: {front: {...}, ...} }], steps,
  //         engine, rigEngine, detail: 'draft'|'standard'|'high', out }
  async run(spec) {
    if (this.running) throw new Error('The pipeline is already running. Stop it first.');
    const steps = normalizeSteps(spec.steps);
    const jobs = (spec.jobs || []).filter(j => j && (j.views || (j.images && j.images.length) || j.current));
    if (!jobs.length) throw new Error('No pictures to work from.');
    this.stopping = false;
    this.state = {
      running: true, engine: spec.engine || this.ctx.engine(), rigEngine: spec.rigEngine || (this.ctx.rigEngine ? this.ctx.rigEngine() : 'mixamo'),
      detail: DETAIL[spec.detail] ? spec.detail : 'standard', steps, out: spec.out || null, cost: 0, note: '', started: Date.now(),
      jobs: jobs.map((j, i) => ({
        name: String(j.name || (j.views ? (j.views.front || {}).name : j.images && j.images[0] && j.images[0].name) || `Model ${i + 1}`).replace(/\.[^.]+$/, '').slice(0, 60),
        thumbs: j.views ? Object.entries(j.views).map(([k, v]) => ({ view: k, url: v.url })) : (j.images || []).map(v => ({ view: 'one', url: v.url })),
        src: j, files: [], note: '', error: null, current: !!j.current,
        steps: Object.fromEntries(STEP_KEYS.map(k => [k, { s: (k === 'model' ? steps.model && !j.current : k === 'rig' ? steps.rig : k === 'animate' ? steps.animate.length > 0 : steps.export.length > 0) ? 'wait' : 'skip', p: 0, note: '' }])),
      })),
    };
    this.ctx.render();
    try {
      for (const job of this.state.jobs) {
        if (this.stopping) { job.note = 'Not started (stopped).'; continue; }
        try { await this.one(job, steps); }
        catch (e) {
          job.error = e.message || String(e);
          for (const k of STEP_KEYS) if (job.steps[k].s === 'run') job.steps[k] = { s: 'fail', p: job.steps[k].p, note: job.error };
          this.ctx.toast(`${job.name}: ${job.error}`, { kind: 'err' });
        }
      }
    } finally {
      this.state.running = false;
      this.state.note = this.stopping ? 'Stopped.' : 'Finished.';
      this.stopping = false;
      if (this.ctx.done) this.ctx.done();
      this.ctx.render();
    }
    return this.summary();
  }

  async one(job, steps) {
    const ctx = this.ctx, engine = this.state.engine, rigEngine = this.state.rigEngine, src = job.src;
    const stopped = () => this.stopping;
    const credits = j => { if (j && j.credits) { this.state.cost = Math.round((this.state.cost + j.credits / 100) * 100) / 100; } };
    if (!job.current) ctx.showImages(src);

    // 1. the model
    if (job.steps.model.s === 'wait') {
      const local = LOCAL_MODELS.includes(engine);
      if (!local && engine !== 'tripo') {
        this.set(job, 'model', 'fail', 0, `Unknown 3D engine "${engine}". Pick Pixal3D, TRELLIS.2 or Tripo in the Model tab.`);
        for (const k of ['rig', 'animate', 'export']) if (job.steps[k].s === 'wait') this.set(job, k, 'skip', 0, 'Needs a model first.');
        job.error = 'No 3D engine.';
        return;
      }
      this.set(job, 'model', 'run', 1, 'Starting…');
      const t0 = Date.now();
      const args = src.views
        ? { name: job.name, views: Object.fromEntries(Object.entries(src.views).map(([k, v]) => [k, v.local])) }
        : { name: job.name, images: [src.images[0].local] };
      if (local) Object.assign(args, { engine }, DETAIL[this.state.detail]);
      const r = await runJob('generate', args, j => this.set(job, 'model', 'run', j.progress || 0, j.step || ''), stopped);
      credits(r);
      await ctx.load('/inbox/' + encodeURIComponent(r.result.file), job.name, 'model');
      this.tripo = local ? null : { model: r.result.task_id, rig: null, rigType: null, modelName: ctx.viewer.modelName };
      const st = ctx.viewer.stats();
      this.set(job, 'model', 'done', 100, (st ? `${st.tris.toLocaleString('en-US')} triangles` : 'Done') + (local ? ` · ${secs(t0)}, free` : '') + (r.result && r.result.note ? ` · ${r.result.note}` : '')); // note: AMD cards (studio/vulkan.py)
    }
    if (this.stopping) return;

    // 2. bones
    if (job.steps.rig.s === 'wait') {
      const st = ctx.viewer.stats();
      if (!st) throw new Error('No model on screen to rig.');
      if (st.bones) this.set(job, 'rig', 'done', 100, `Already has ${st.bones} bones`);
      else if (LOCAL_RIGS.includes(rigEngine)) {
        this.set(job, 'rig', 'run', 1, 'Starting…');
        const t0 = Date.now();
        const saved = await ctx.exportModel('glb', false);
        const r = await runJob('rig', { engine: rigEngine, name: job.name, path: saved.path }, j => this.set(job, 'rig', 'run', j.progress || 0, j.step || ''), stopped);
        await ctx.load('/inbox/' + encodeURIComponent(r.result.file), job.name, 'model');
        const after = ctx.viewer.stats();
        this.set(job, 'rig', 'done', 100, `${after ? after.bones : '?'} bones · ${secs(t0)}, free`);
      } else if (rigEngine === 'tripo') {
        this.set(job, 'rig', 'run', 1, 'Starting…');
        let args;
        if (this.tripo && this.tripo.model && this.tripo.modelName === ctx.viewer.modelName) args = { name: job.name, task_id: this.tripo.model };
        else { const saved = await ctx.exportModel('glb', false); args = { name: job.name, path: saved.path }; }
        const r = await runJob('rig', args, j => this.set(job, 'rig', 'run', j.progress || 0, j.step || ''), stopped);
        credits(r);
        await ctx.load('/inbox/' + encodeURIComponent(r.result.file), job.name, 'model');
        this.tripo = { ...(this.tripo || {}), rig: r.result.task_id, rigType: r.result.rig_type, modelName: ctx.viewer.modelName };
        const after = ctx.viewer.stats();
        this.set(job, 'rig', 'done', 100, `${after ? after.bones : '?'} bones (${r.result.rig_type})`);
      } else {
        const saved = await ctx.exportModel('fbx', false, { copy: false }); // the person uploads this one, so it goes in exports
        this.set(job, 'rig', 'you', 0, `Your turn: upload ${saved.name} at mixamo.com (Upload Character), then drop the rigged FBX here.`);
        if (job.steps.animate.s === 'wait') this.set(job, 'animate', 'wait', 0, 'After the rig.');
        job.note = 'Waiting for you on Mixamo.';
        return;
      }
    }
    if (this.stopping) return;

    // 3. animations
    if (job.steps.animate.s === 'wait') {
      const names = steps.animate;
      const tripoRig = this.tripo && this.tripo.rig && this.tripo.modelName === ctx.viewer.modelName;
      if (rigEngine === 'tripo' && tripoRig) {
        this.set(job, 'animate', 'run', 1, 'Starting…');
        const r = await runJob('animate', { name: job.name, rig_task_id: this.tripo.rig, rig_type: this.tripo.rigType, animations: names, in_place: true },
          j => this.set(job, 'animate', 'run', j.progress || 0, j.step || ''), stopped);
        credits(r);
        let added = 0;
        for (const f of r.result.files) {
          const res = await ctx.load('/inbox/' + encodeURIComponent(f.file), job.name, 'animation');
          const clips = res && res.clips ? res.clips : [];
          const taken = new Set(ctx.viewer.clips.map(c => c.clip.name));
          clips.forEach((n, i) => {
            const e = ctx.viewer.clips.find(c => c.clip.name === n);
            if (!e) return;
            const own = n.startsWith(job.name + ' ') ? n.slice(job.name.length + 1) : n;
            const want = titled(clips.length === f.names.length ? f.names[i] : f.names.find(x => own.toLowerCase().includes(x)) || own);
            let name = want;
            for (let k = 2; taken.has(name) && name !== n; k++) name = `${want} ${k}`;
            taken.delete(n); taken.add(name);
            e.clip.name = name;
          });
          added += clips.length;
        }
        ctx.viewer.changed();
        this.set(job, 'animate', 'done', 100, `${added} animation${added === 1 ? '' : 's'}`);
      } else if (ctx.viewer.stats() && ctx.viewer.stats().bones) {
        ctx.suggest(names);
        this.set(job, 'animate', 'you', 0, 'Your turn: pick the animations on Mixamo (Animate tab), then drop them here.');
      } else this.set(job, 'animate', 'skip', 0, 'Needs bones first.');
    }
    if (this.stopping) return;

    // 4. export
    if (job.steps.export.s === 'wait') {
      this.set(job, 'export', 'run', 10, 'Saving…');
      for (const fmt of steps.export) {
        const saved = await ctx.exportModel(fmt, true, { copy: true, out: this.state.out });
        if (saved.path) job.files.push(saved.path);
        if (saved.copy) job.files.push(saved.copy);
        if (saved.copyError) job.note = 'Could not copy it to your folder: ' + saved.copyError;
      }
      this.set(job, 'export', 'done', 100, job.files.map(p => p.split(/[\\/]/).pop()).join(', '));
    }
  }
}

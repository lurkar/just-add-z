import { atom, read, update } from 'claude-code'
import type { AskOptions, EngineInterface, FsEntry, Register, Timer, ToolCallResult } from 'claude-code'

import type { StudioFile, StudioJob, StudioPipeline, StudioPreview, StudioStatus } from '../types'

// Just Add Z lives in a local web app (three.js) served by server.py on this
// port. This mod starts it, opens its window, shows its progress in a pane,
// gives Claude a tool that sends it commands, and watches Codex picture jobs:
// when Codex has made pictures for 3D (or effect sheets) it asks the person, and
// on a yes hands Claude the pictures to run through the studio. The 3D engines
// run free on this PC (Pixal3D, TRELLIS.2, SkinTokens, Wan 2.2), or on Tripo
// with the person's own key, which costs money. The studio ships inside the mod
// as studio/; the person's own files (settings, exports) live in the plugin's
// data folder, which outlives updates.
const PANE = 'just-add-z'
const PORT = 8765
const BASE = `http://127.0.0.1:${PORT}`
const POST_HEADERS = { 'X-Studio': '1', 'Content-Type': 'application/json' }
const TOOL = 'studio'
const TOOL_NAME = 'mcp__just-add-z__studio'

const status = atom({ plugin: 'just-add-z', key: 'status' } as const, null, { shape: 'status-3' })
const preview = atom({ plugin: 'just-add-z', key: 'preview' } as const, null as StudioPreview | null)
const note =atom({ plugin: 'just-add-z', key: 'note' } as const, null)
const watch = atom({ plugin: 'just-add-z', key: 'watch' } as const, null)
const asking = atom({ plugin: 'just-add-z', key: 'codexAsk' } as const, true)

const COMMANDS = [
  'get_state', 'load', 'play', 'pause', 'resume', 'speed', 'seek', 'in_place', 'remove_clip',
  'face', 'transform', 'decimate', 'textures', 'export', 'screenshot', 'turntable', 'inspect',
  'view', 'frame', 'shading', 'bones', 'grid', 'shadows', 'controls', 'tool', 'select',
  'undo', 'redo', 'suggest', 'step', 'toast', 'toolbox', 'set_image', 'generate', 'rig',
  'engine_status', 'set_engine', 'engine_setup', 'make_picture', 'motion', 'motion_check', 'creature', 'copy_folder', 'balance',
  'pipeline', 'pipeline_status', 'pipeline_stop',
  'fx_presets', 'fx_state', 'fx_make', 'fx_layers', 'fx_play', 'fx_stop', 'fx_solo',
  'fx_save', 'fx_save_skill', 'fx_import', 'fx_frames', 'fx_video', 'fx_check', 'fx_fix', 'fx_copy',
]

const TOOL_DESCRIPTION = [
  "Drive the person's Just Add Z window: a local 3D workspace for making models from pictures, rigging, fitting animations, building skill effects (flipbook sprite sheets) and exporting game-ready files. Opens the studio first if it is closed.",
  'Input: { cmd, args }. Commands:',
  '- get_state: the model (triangles, bones, largest texture, aiLabel: "Tripo" when its file says Tripo made it), animation clips, current clip, speed, toolbox mode, recently saved files, the pipeline, the engines and the effect layers.',
  "- load {path, as?}: open a file on this computer (.glb .gltf .fbx .obj, or a .bvh motion). An .fbx with bones, or a motion-capture .bvh, dropped on a rigged character is added as an animation and fitted to its bones and its body: feet flat on the floor and apart, hands kept out of the body (Mixamo clips, mocap and text-to-motion files). as: 'model' | 'animation' forces it.",
  '- play {clip}, pause, resume, speed {value 0.05-10}, seek {frame}, in_place {clip, on} (removes forward root motion for game engines), remove_clip {clip}. Clip names match loosely ("run" finds "Running").',
  '- face {deg: 90 | -90 | 180}: turn the model to face the front. transform {position [x,y,z], rotation [deg x,y,z], scale}.',
  '- decimate {ratio 0-1 | triangles n}: fewer polygons, UVs and skin weights kept. textures {size 512|1024|2048|4096}: shrink larger textures.',
  '- export {format glb|fbx|usdz, anims?}: saves to the studio exports folder and returns the path. USDZ is for iPhone AR and carries no animation. A model with an aiLabel keeps it in every file (GLB generator, FBX and USDZ creator), as Tripo\'s terms require; never strip it.',
  '- screenshot {transparent?} returns a PNG path: Read it to see the view. turntable {seconds} records an MP4 (or WebM) orbit.',
  "- inspect {wire?, uv?, stats?, layout?, picture?}: the mesh up close. Answers with the model's numbers (triangles, vertices, meshes, materials, each texture and its size, UV layouts, bones, animations, size in metres) and a PNG path: one picture with the wireframe over the model as the camera sees it, the flat UV layout on its texture, and the numbers, side by side. Read it to judge the topology and the UVs; set the camera first with view {dir}. wire, uv and stats (true | false) also switch the Edges, UVs and Stats views in the 3D window for the person; layout picks the UV layout when a model has several textures (1 is the largest); picture: false answers with the numbers only.",
  '- view {dir front|back|left|right|top|bottom}, frame, shading {mode solid|material|wire}, bones/grid/shadows {on}, controls {mode blender|simple}, tool {name select|translate|rotate|scale}, select {on}.',
  '- undo, redo. suggest {items [{label, query, why}], note}: shows Mixamo search chips in the Animate tab, for animations that fit this character. step {tab model|rig|animate|fx|export}, toast {text}, toolbox {mode dock|float|window|hidden}.',
  '- set_image {path, slot?}: put a picture in the Model tab (slot one, or front|left|back|right for four views).',
  "- Engines. Free, on this PC: pixal3d (a model from one picture, or from several views of one figure; the default), trellis (one picture), skintokens (bones, with Mixamo bone names on a two-armed, two-legged body), wan (effect videos), flux (pictures from words, an optional download), kimodo (motions from words, an optional download). Tripo is the paid cloud choice, with the person's own API key. engine_status: what is set up, what each download weighs and its licence, the person's choices. set_engine {model?: pixal3d|trellis|tripo, rig?: skintokens|mixamo|tripo, detail?: draft|standard|high}. engine_setup {parts: [3d, rig, video, pictures, motion], approved}: downloads a free engine (gigabytes); without approved: true it answers with the sizes and licences to ask about, and approved: true only after the person said yes. On an AMD graphics card (engine_status says so) the free engines are trellis (the default there), pixal3d (experimental there; one picture only) and flux, run through Vulkan by trellis.cpp and stable-diffusion.cpp; its parts are 3d, pixal3d and pictures, a model takes about 30 to 50 minutes, and bones come from Mixamo. engine_setup {trellis_dir} uses a trellis.cpp folder the person already has, with no download. balance: the Tripo balance. Never ask for or type an API key: the person pastes the Tripo key in the studio's Model tab.",
  '- generate {approved?}: a model from the Model tab pictures with the chosen engine. rig {approved?}: bones for the model on screen. Free engines need no approval; Tripo costs money (about $0.30 a model, $0.25 for bones) and without approved: true answers with the price to ask about.',
  '- make_picture {prompt, slot?}: the free picture maker draws a character picture from words into the Model tab (only when the pictures part is set up).',
  '- motion {text, duration?, seed?, name?}: NVIDIA Kimodo makes a motion from words on this PC, free ("a tired zombie walk"; duration 1-10 seconds, 5 by default; about a minute), and adds it as an animation fitted to the rigged character on screen; name is the animation\'s name (from the words when absent). Each seed gives a different take. Say what the arms do: words like guard, patrol or soldier can make it hold an invisible rifle. It needs the motion part set up, including Llama 3, which is gated: the person asks for access on its Hugging Face page and signs in on this PC with hf auth login themselves; never ask for or type their token.',
  '- motion_check {clips?, pictures?}: how clean the animations are on the two-legged character on screen, and what each one does: all of them, or the ones named. For each clip: verdict ("fix" or "clean"); problems, which are always faults (a hand or wrist inside the body, feet through each other, a foot under the floor, a foot that is not flat, a character that floats, skin that hangs below the waist such as a cape, a long coat, a skirt or a tail passing through a leg); notes, which are faults unless the motion asks for them (a foot held off the floor, both feet in the air, a hand that jumps, an end that does not meet the start, not facing the front); does (its length, where it travels, which way it faces, how high each hand goes, whether it can loop), to hold against what was asked for; look_at, the frames worth seeing; and picture, a PNG sheet of six frames seen from the character\'s front and side with its feet close up, the floor as an orange line, a red dot on every hand point inside the body and a blue dot on every cape, coat, skirt or tail point inside a leg. Read each picture: the numbers do not show how it looks. motion, and load of an animation, run this check on the new clip and answer with it under check. Not for creatures. pictures: false leaves the PNGs out.',
  "- creature {motion: walk|idle|bite|spit, name?}: for bodies that are not human (spiders, insects, other many-legged creatures with bones): makes the motion in code on this PC, free, in a moment, fitted to the creature's own legs (found by shape, whatever the bones are called). walk loops in place and idle loops; bite and spit (a shot from the mouth: a web, acid, fire; web is still accepted) are attacks, and the result says when the bite lands or the shot leaves the mouth, for the game's damage. A leg that an auto-rig tied to the wrong bones first gets new bones mirrored from its twin (undoable). The creature must face the front (face command) first.",
  '- pipeline {jobs, steps?, engine?, rig_engine?, detail?, out?, approved?}: pictures in, game-ready models out, step by step in the toolbox. jobs: [{name, images: [path]}] for one picture, or [{name, views: {front, left?, back?, right?}}] for views of one figure (front required, two views at least). steps: {model?: true, rig?: true, animate?: ["idle","walk","run","slash"] | false, export?: ["glb","fbx"]}. engine pixal3d|trellis|tripo and rig_engine skintokens|mixamo|tripo default to the person\'s choice in the studio. With free engines it costs nothing and animations are suggested from Mixamo for the person to add; with Tripo bones, Tripo animations (idle walk run jump slash shoot hurt fall turn climb dive) cost $0.10 each, a model about $0.30 and bones $0.25, and without approved: true it answers with the estimate; pass approved: true only after the person agreed to that cost. out: a folder to copy the finished files into (never overwrites); by default the folder the person set with copy_folder. pipeline_status shows each step, pipeline_stop stops after the current step.',
  '- copy_folder {dir?}: the folder finished exports are also copied into (a game\'s models folder, say). No dir: shows it; dir "": stops copying. Off until the person picks one.',
  '- Skill effects (Effects tab; flipbook sheets on pure black, previewed in 3D on the character): fx_presets lists the 18 effects with their settings, colours, places, styles and facings. fx_make {preset?, new?, layer?, params?, frames?, cell?, seed?, ramp?, color?, loop?, gain?, fps?, anchor?, to?, style?, size?, count?, spread?, rise?, start?, speed?, hold?, facing?, blend?, name?} makes or changes a layer. anchor \'mouth\' follows a creature\'s mouth; to: \'target\' | \'targetGround\' makes the layer fly there (a shot) during its time on screen (hold, for a looping picture). fx_layers {layers: [those fields], repeat?, name?} replaces the skill with timed layers (start in seconds); repeat: \'animation\' starts the layers each time the current animation starts, so start is seconds into it: time a skill to an attack\'s hit. fx_play, fx_stop, fx_solo {on}, fx_state.',
  '- fx_save {layer?, name?, alpha?}: saves the sheet PNG and its JSON (and a transparent copy) to exports/fx. fx_save_skill {name, alpha?}: every layer plus <name>.skill.json. fx_import {path, cols?, rows?, name?} brings in a sheet; fx_frames {paths: [pictures in order] or [one video], frames?} makes one from frames. fx_video {prompt, image?, frames?, loop?}: Wan 2.2 makes a short video on this PC, free, from the fullest frame of the selected layer (or from image, a picture path) and turns it into a new layer; the prompt says what should happen ("the fire swirls up and fades away"). fx_check finds cut-off, off-centre and empty frames and a grey background; fx_fix saves a fixed copy. fx_copy {path, dir}: copy a saved file into a folder.',
  'Every scene change is undoable by the person (Ctrl+Z).',
].join('\n')

const SECTION =
  'Just Add Z mod: when the person works on 3D models, rigging, animation, skill effects (VFX flipbooks) or game exports, they can open Just Add Z with /3d, and you can drive it with the studio tool (mcp__just-add-z__studio; load it with ToolSearch if it is deferred). Look at the view by taking a screenshot and reading the PNG. After you add, make or change a motion, its motion_check command says how clean it is (hands inside the body, feet flat and on the floor) and draws the frames to look at; the mod\'s check-work skill has the steps to follow before you show, export or film a character. Suggest Mixamo animations that fit their character with its suggest command. For spiders and other bodies that are not human, its creature command makes walk, idle and attack motions, free. The free engines run on the person\'s PC (Pixal3D or TRELLIS.2 for models, SkinTokens for bones, Kimodo for motions from words, Wan 2.2 for effect videos); downloading one (engine_setup) needs their yes to its size and licence first. On a Mac the free engines cannot run and are never offered (engine_status says so): there, models and bones come from their own model files, Mixamo or Tripo. A person\'s first /3d asks a few setup questions (engines, Tripo, a folder for exports, the question after Codex jobs); /3d setup asks them again. The mod\'s setup skill has the steps for a new person: what their PC can run, the setup questions, Tripo\'s two ways, and a studio that does not start; follow it when the person is new, asks how this works, or something is not set up. Tripo is the paid choice: its steps take approved: true only after the person agreed to the price; never ask for or type the Tripo key. When Tripo\'s own connector is connected (tools named mcp__tripo__…), you can make the model there instead, with the person\'s Tripo Studio credits and their yes to each paid step, then load its file into the studio. After a Codex picture job for 3D or for effect sheets, this mod asks the person in a dialog and, on a yes, tells you what to do with the pictures.'

const KEYWORDS = /\b(3d|mixamo|rig|rigging|rigged|fbx|glb|gltf|usdz|bvh|mocap|turntable|retarget\w*|low[- ]?poly|polygons?|vfx|flipbook|sprite ?sheets?)\b/i

// ---------- Codex picture jobs ----------
// A wrapper script (tools/agents/codex-task.ps1 -Ticket <file>) or a plain `codex exec`, as a command, not inside a search.
const WRAPPER = /(?:^|[;&|\n])\s*(?:&\s*)?['"]?[^'";&|\n]*codex-task\.ps1['"]?\s[^\n;|]*-Ticket\b/i
const DIRECT = /(?:^|[;&|\n])\s*(?:&\s*)?['"]?(?:[^\s'";&|]*[\\/])?codex(?:\.exe|\.cmd)?['"]?\s+exec\b/i
const FOR_3D = /\b(3d|tripo|turn-?arounds?|multi-?views?|four views|4 views|front view|back view|side view|orthographic|a-pose|t-pose|model sheet|image[- ]to[- ]3d)\b/i
const VIEW_WORD = /[-_ ](front|back|left|right|side|rear)$/i
// Effect sheets: the job talks about them, or the picture's name carries its grid ("fire-4x4.png").
const FOR_FX = /\b(vfx|flipbooks?|sprite ?sheets?|spritesheets?|effect sheets?|fx sheets?|skill effects?)\b/i
const GRID_NAME = /[-_ ]\d{1,2}x\d{1,2}\.(png|jpe?g|webp)$/i
const IMAGE = /\.(png|jpe?g|webp)$/i
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'android', 'ios', 'venv', '__pycache__', 'coverage', 'screenshots', 'shots', 'exports', 'inbox', 'cache', 'tmp', 'temp', 'logs', 'target', 'library', 'packages'])
const WATCH_LIMIT_MS = 45 * 60_000
const ANIMS = ['idle', 'walk', 'run', 'slash']

type Reply = { status: number; ok: boolean; json: Record<string, unknown> | null }
type Pic = { path: string; size: number; mtimeMs: number }
type CodexJob = { started: number; roots: string[]; ticket: string | null; inputs: string[]; text: string }
type Prices = { generate: number; rig: number; animation: number }
type ShellCall = { command?: unknown; run_in_background?: unknown; tool_use_id?: string }

const asError = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const mb = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const money = (n: number): string => `$${n.toFixed(2)}`
const slash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
const nameOf = (p: string): string => p.replace(/^.*[\\/]/, '')
const stemOf = (p: string): string => nameOf(p).replace(IMAGE, '').replace(VIEW_WORD, '').toLowerCase()
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
const isAbsolute = (p: string): boolean => /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]/.test(p)
const resolveIn = (base: string, p: string): string => (isAbsolute(p) ? slash(p) : `${slash(base)}/${slash(p).replace(/^\.\//, '')}`)
const quoted = (s: string): string => s.replace(/^['"]|['"]$/g, '')

async function getJson($: EngineInterface, path: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await $.http.fetch(`${BASE}${path}`)
    return r.ok ? (JSON.parse(r.text) as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function post($: EngineInterface, path: string, body: unknown): Promise<Reply> {
  const r = await $.http.fetch(`${BASE}${path}`, { method: 'POST', headers: POST_HEADERS, body: JSON.stringify(body ?? {}) })
  let json: Record<string, unknown> | null = null
  try {
    json = JSON.parse(r.text) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: r.status, ok: r.ok, json }
}

type Health = { windows: number; root: string | null }

async function health($: EngineInterface): Promise<Health | null> {
  const h = await getJson($, '/api/health')
  return h && h.ok === true ? { windows: Number(h.windows) || 0, root: typeof h.root === 'string' ? h.root : null } : null
}

const samePath = (a: string, b: string): boolean => slash(a).toLowerCase() === slash(b).toLowerCase()

async function pluginEnv($: EngineInterface): Promise<Record<string, string>> {
  return $.process.hookEnv().catch(() => ({}) as Record<string, string>)
}

// The studio inside this mod (studio/ next to hooks/).
async function studioFolder($: EngineInterface): Promise<string | null> {
  const env = await pluginEnv($)
  const dir = env.CLAUDE_PLUGIN_ROOT ? `${slash(env.CLAUDE_PLUGIN_ROOT)}/studio` : null
  return dir && (await $.fs.exists(`${dir}/server.py`).catch(() => false)) ? dir : null
}

// Which system the mod runs on: what Python is called there, and what to tell a person who has none.
type System = 'windows' | 'macos' | 'linux'

async function systemOf($: EngineInterface): Promise<System> {
  let platform: string | undefined
  try {
    platform = (await $.session.info()).platform
  } catch {
    platform = undefined
  }
  return platform === 'macos' ? 'macos' : platform === 'linux' || platform === 'wsl' ? 'linux' : 'windows'
}

const PYTHON_HELP: Record<System, string> = {
  windows: 'python.org/downloads, with "Add python.exe to PATH" ticked in its installer',
  macos: 'python.org/downloads, or "xcode-select --install" in Terminal',
  linux: "the python3 package of your system's package manager",
}

// Start server.py in the background (it outlives this session); it returns once the server answers.
// The person's settings, exports and downloads list go to the plugin's data folder, kept across updates.
async function startServer($: EngineInterface, open = true): Promise<void> {
  const dir = await studioFolder($)
  if (!dir) throw new Error('The studio folder (with server.py) was not found.')
  const env = await pluginEnv($)
  const data = env.CLAUDE_PLUGIN_DATA ? ['--data', slash(env.CLAUDE_PLUGIN_DATA)] : []
  const args = [`${dir}/server.py`, '--detach', ...(open ? ['--open'] : []), '--port', String(PORT), ...data]
  let last = ''
  // Whether a Python ran at all. Without one, Windows answers "Python was not found" from its Store
  // shortcut (code 9009) and the py launcher "No suitable Python runtime found"; the person is then told what to install.
  // A Mac and Linux call it python3 (a Mac without it answers with a note about its developer tools). On
  // Windows that name can be the Store's empty shortcut, so there it is python, then the py launcher.
  const system = await systemOf($)
  const pythons = system === 'windows' ? [['python'], ['py', '-3']] : [['python3'], ['python']]
  let hasPython = false
  for (const py of pythons) {
    let said = ''
    try {
      const r = await $.process.run([...py, ...args], { cwd: dir, timeoutMs: 25000 })
      if (r.exitCode === 0) return
      said = (r.stderr || r.stdout).trim()
      if (r.exitCode !== 9009 && !/Python was not found|No suitable Python|not recognized|xcode-select|developer tools/i.test(said)) hasPython = true
    } catch (err) {
      said = asError(err)
      if (/tim(e|ed) ?out/i.test(said)) hasPython = true
    }
    // Away from Windows the first name (python3) is the one whose answer says what went wrong.
    if (system === 'windows' || !last) last = said
  }
  const fix = hasPython ? '' : ` It needs Python 3 (${PYTHON_HELP[system]}): install it, then type /3d again.`
  throw new Error(`Python could not start Just Add Z.${fix} ${last.slice(0, 300)}`)
}

// Waits for a 3D window to connect. The server holds the request open until one does,
// so the waiting is the server's and a slow start does not run the hook out of time.
async function waitForWindow($: EngineInterface): Promise<Health | null> {
  for (let i = 0; i < 3; i++) {
    const r = await getJson($, '/api/wait-window?timeout=12')
    if (!r || r.ok !== true) break
    const windows = Number(r.windows) || 0
    if (windows > 0 || i === 2) return { windows, root: typeof r.root === 'string' ? r.root : null }
  }
  // A server started before this version has no such address: look a few times instead.
  let h = await health($)
  for (let i = 0; i < 12 && h && h.windows === 0; i++) {
    await $.clock.sleep(500)
    h = await health($)
  }
  return h
}

// A studio started from another folder (an older version of this mod, after an update) stops so this
// one can start, unless it is in the middle of work. True when it stopped.
async function giveWay($: EngineInterface, h: Health): Promise<boolean> {
  const dir = await studioFolder($)
  if (!h.root || !dir || samePath(h.root, dir)) return false
  const st = await getJson($, '/api/state')
  const s = st && st.state && typeof st.state === 'object' ? (st.state as Record<string, any>) : {}
  if (s.busy || (s.pipeline && s.pipeline.running)) return false
  await post($, '/api/shutdown', {}).catch(() => null)
  for (let i = 0; i < 12 && (await health($)); i++) await $.clock.sleep(250)
  return true
}

// The server running with a 3D window connected; starts and opens what is missing.
// A page in Claude's browser panel is not counted. True when it had to open a window.
async function ensureOpen($: EngineInterface): Promise<boolean> {
  let h = await health($)
  if (h && (await giveWay($, h))) h = null
  if (h && h.windows > 0) return false
  await update($, note, () => (h ? 'Opening the 3D window…' : 'Starting Just Add Z…'))
  try {
    if (!h) await startServer($)
    else await post($, '/api/open-window', {})
    h = await waitForWindow($)
  } finally {
    await update($, note, () => null)
  }
  if (!h) throw new Error(`Just Add Z did not start. Check that Python 3 is installed (${PYTHON_HELP[await systemOf($)]}), then type /3d again.`)
  if (h.windows === 0) throw new Error('Just Add Z is running, but its window did not connect. Open http://localhost:8765 in Chrome or Edge.')
  return true
}

// Brings the open 3D window in front of other windows. False when there is no such window
// (the studio is only in a browser tab); null when the server cannot look (a Mac or Linux, an older server).
async function showWindow($: EngineInterface): Promise<boolean | null> {
  try {
    const r = await post($, '/api/show-window', {})
    if (!r.ok || !r.json || r.json.supported === false) return null
    return Number(r.json.shown) > 0
  } catch {
    return null
  }
}

// A mod's web call lasts 30 s at most, so the studio answers a longer command with "still running"
// (202 and the job's id) after `HOLD` seconds, and this checks back until it is done (the studio
// gives up on it after `timeout` seconds).
const HOLD = 20

async function command($: EngineInterface, cmd: string, args: Record<string, unknown> = {}, timeout = 150): Promise<unknown> {
  let r = await post($, '/api/command', { cmd, args, timeout, hold: HOLD })
  for (let checks = Math.ceil(timeout / HOLD) + 3; r.status === 202 && typeof r.json?.pending === 'string' && checks > 0; checks--) {
    r = await post($, '/api/command-result', { id: r.json.pending, hold: HOLD })
  }
  if (r.json && r.json.ok === true) return r.json.result
  throw new Error(typeof r.json?.error === 'string' ? r.json.error : r.status === 202 ? `Just Add Z is still working on ${cmd}.` : `Just Add Z answered ${r.status}.`)
}

function readPipeline(p: unknown): StudioPipeline | null {
  if (!p || typeof p !== 'object') return null
  const s = p as Record<string, any>
  const jobs: StudioJob[] = Array.isArray(s.jobs)
    ? s.jobs.slice(0, 8).map((j: any): StudioJob => ({
        name: String(j.name ?? ''),
        steps: {
          model: String(j.steps?.model ?? ''),
          rig: String(j.steps?.rig ?? ''),
          animate: String(j.steps?.animate ?? ''),
          export: String(j.steps?.export ?? ''),
        },
        note: String(j.note ?? ''),
        error: typeof j.error === 'string' ? j.error : null,
        files: Array.isArray(j.files) ? j.files.map(String).slice(0, 6) : [],
      }))
    : []
  return { isRunning: !!s.running, cost: Number(s.cost) || 0, note: String(s.note ?? ''), jobs }
}

function readStatus(h: { windows: number } | null, st: Record<string, unknown> | null): StudioStatus {
  const s = (st ?? {}) as Record<string, any>
  const model = s.model && typeof s.model === 'object' ? s.model : null
  const eng = s.engines && typeof s.engines === 'object' ? s.engines : null
  const NAMES: Record<string, string> = { pixal3d: 'Pixal3D', trellis: 'TRELLIS.2', tripo: 'Tripo' }
  const engine = !eng
    ? null
    : eng.model === 'tripo'
      ? eng.tripo && eng.tripo.key ? 'Tripo (paid)' : 'Tripo, no key yet'
      : eng.free && eng.free[eng.model] ? `${NAMES[eng.model] ?? eng.model} (free)` : `${NAMES[eng.model] ?? eng.model} is not set up yet`
  const setup = eng && Array.isArray(eng.setup) && eng.setup.length
    ? `Setting up the free engines: ${eng.setup.map((x: any) => `${Number(x.gb?.[0]) || 0} of ${Number(x.gb?.[1]) || 0} GB`).join(', ')}`
    : null
  return {
    isRunning: !!h,
    windows: h ? h.windows : 0,
    model: model ? { name: String(model.name ?? ''), tris: Number(model.tris) || 0, bones: Number(model.bones) || 0, textureMax: Number(model.textureMax) || 0 } : null,
    clips: Array.isArray(s.clips) ? s.clips.map((c: any) => ({ name: String(c.name), duration: Number(c.duration) || 0, inPlace: !!c.inPlace })) : [],
    current: typeof s.current === 'string' ? s.current : null,
    isPlaying: !!s.playing,
    speed: Number(s.speed) || 1,
    busy: typeof s.busy === 'string' ? s.busy : null,
    toolbox: typeof s.toolbox === 'string' ? s.toolbox : null,
    steps: s.steps && typeof s.steps === 'object' ? { model: !!s.steps.model, rig: !!s.steps.rig, animate: !!s.steps.animate, export: !!s.steps.export } : null,
    exports: Array.isArray(s.exports) ? s.exports.slice(0, 4).map((f: any): StudioFile => ({ name: String(f.name), path: String(f.path), size: Number(f.size) || 0 })) : [],
    pipeline: readPipeline(s.pipeline),
    engine,
    setup,
    fx: s.fx && typeof s.fx === 'object' && Array.isArray(s.fx.layers) ? { layers: s.fx.layers.length, isPlaying: !!s.fx.playing } : null,
  }
}

// How many looks in a row found no server. While it is closed, the pane looks less often.
let misses = 0

async function refresh($: EngineInterface): Promise<void> {
  const h = await health($)
  misses = h ? 0 : misses + 1
  const st = h && h.windows > 0 ? await getJson($, '/api/state') : null
  const raw = st && st.state && typeof st.state === 'object' ? (st.state as Record<string, unknown>) : null
  const next = readStatus(h, raw)
  const now = await read($, status)
  if (JSON.stringify(now) !== JSON.stringify(next)) await update($, status, () => next)
  await refreshPicture($, raw && typeof raw.thumb === 'string' ? raw.thumb : null)
}

// The 3D window draws a new picture of the model a moment after each change and names it in its
// state (`thumb`); the pane fetches a picture once, when that name changes.
async function refreshPicture($: EngineInterface, thumb: string | null): Promise<void> {
  const have = await read($, preview)
  if ((have ? have.id : null) === thumb) return
  if (!thumb) {
    await update($, preview, () => null)
    return
  }
  const p = await getJson($, `/api/preview?id=${encodeURIComponent(thumb)}`)
  const svg = p && p.id === thumb && typeof p.svg === 'string' ? p.svg : ''
  if (!svg.startsWith('<svg') || svg.length > 131072) return
  await update($, preview, () => ({ id: thumb, svg }))
}

// The pane's timer: every 3 s while the studio runs, every 15 s once it has been closed a while.
async function tick($: EngineInterface): Promise<void> {
  if (misses >= 4 && misses % 5 !== 4) {
    misses += 1
    return
  }
  await refresh($)
}

// ---------- Codex pictures → 3D models ----------

// What a Codex command is about and where its pictures can land, read before it runs.
async function describeJob($: EngineInterface, cmd: string): Promise<CodexJob> {
  const cwd = await $.session.cwd().catch(() => '')
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const home = env.USERPROFILE || env.HOME || ''
  const fromWrapper = /([A-Za-z]:[\\/][^'"\n;&|]*?)[\\/]tools[\\/]agents[\\/]codex-task\.ps1/i.exec(cmd)?.[1]
  const fromFlag = /\s-C\s+('[^']+'|"[^"]+"|\S+)/.exec(cmd)?.[1]
  const project = fromWrapper ? slash(fromWrapper) : fromFlag ? resolveIn(cwd, quoted(fromFlag)) : cwd ? slash(cwd) : ''
  const ticketArg = /-Ticket\s+('[^']+'|"[^"]+"|\S+)/i.exec(cmd)?.[1]
  const ticket = ticketArg ? resolveIn(cwd || project, quoted(ticketArg)) : null
  const imagesArg = /-Images\s+((?:'[^']*'|"[^"]*"|[^\s'",;|]+)(?:\s*,\s*(?:'[^']*'|"[^"]*"|[^\s'",;|]+))*)/i.exec(cmd)?.[1]
  const inputs = imagesArg ? imagesArg.split(',').map(s => resolveIn(cwd || project, quoted(s.trim()))).filter(s => IMAGE.test(s)) : []
  let text = cmd
  if (ticket) text += '\n' + (await $.fs.read(ticket, { length: 65536 }).catch(() => ''))
  const roots = [project, home ? `${slash(home)}/.codex/generated_images` : ''].filter(Boolean)
  return { started: Date.now(), roots: [...new Set(roots)], ticket, inputs, text }
}

// Pictures (8 KB and up) written since `since`, in the project and Codex's own picture folder.
async function newPictures($: EngineInterface, roots: string[], since: number): Promise<Pic[]> {
  const found: Pic[] = []
  const seen = new Set<string>()
  let dirs = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || dirs >= 4000 || found.length >= 60) return
    dirs++
    let list: FsEntry[]
    try {
      list = await $.fs.list(dir)
    } catch {
      return
    }
    for (const en of list) {
      const n = en.name.toLowerCase()
      if (en.kind === 'dir') {
        if (!n.startsWith('.') && !SKIP_DIRS.has(n)) await walk(`${dir}/${en.name}`, depth + 1)
      } else if (en.kind === 'file' && IMAGE.test(n) && en.size >= 8192 && en.mtimeMs >= since) {
        const path = `${dir}/${en.name}`
        if (!seen.has(path.toLowerCase())) {
          seen.add(path.toLowerCase())
          found.push({ path, size: en.size, mtimeMs: en.mtimeMs })
        }
      }
    }
  }
  for (const r of roots) await walk(r, 0)
  return found.sort((a, b) => a.path.localeCompare(b.path))
}

type Engines = { hasTripo: boolean; prices: Prices; hasFree: boolean; hasFreeRig: boolean }

// Which engines are ready. Starts the studio server (no window) when it is not running.
async function engineInfo($: EngineInterface): Promise<Engines | null> {
  if (!(await health($))) {
    try {
      await startServer($, false)
    } catch {
      return null
    }
  }
  const st = await getJson($, '/api/engine/status')
  const t = st && st.tripo && typeof st.tripo === 'object' ? (st.tripo as Record<string, any>) : null
  if (!t) return null
  const l = st && st.local && typeof st.local === 'object' ? (st.local as Record<string, any>) : {}
  const p = t.prices && typeof t.prices === 'object' ? t.prices : {}
  return {
    hasTripo: !!t.key,
    prices: { generate: Number(p.generate) || 0.3, rig: Number(p.rig) || 0.25, animation: Number(p.animation) || 0.1 },
    hasFree: !!(l.pixal3d && l.pixal3d.installed),
    hasFreeRig: !!(l.skintokens && l.skintokens.installed),
  }
}

// Codex made effect sheets: offer to load, check, fix and place them in the Effects tab.
async function offerEffects($: EngineInterface, job: CodexJob, pics: Pic[]): Promise<string | null> {
  const source = job.ticket ? `ticket ${nameOf(job.ticket).replace(/\.md$/i, '')}` : 'a Codex job'
  const list = pics.map(p => `- ${p.path}`).join('\n')
  const question = `Codex made ${plural(pics.length, 'effect picture')} (${source}). Load ${pics.length === 1 ? 'it' : 'them'} into Just Add Z's Effects tab, check and fix ${pics.length === 1 ? 'it' : 'them'}, and show ${pics.length === 1 ? 'it' : 'them'} on the character?`
  let answer: string
  try {
    answer = await $.ui.ask(question, { header: 'Just Add Z', options: ['Load and check them', 'Not now'] })
  } catch {
    $.ui.toast(`Codex made ${plural(pics.length, 'effect picture')}. Ask Claude to load them into Just Add Z whenever you like.`, { timeoutMs: 8000 })
    return null
  }
  if (answer === 'Not now') return null
  const ticketLine = job.ticket ? ` The ticket (${job.ticket}) says what each sheet is and its grid.` : ''
  return `Just Add Z: Codex (${source}) made ${plural(pics.length, 'new picture')}:\n${list}\nThe person said "${answer}" to loading them into the Effects tab.${ticketLine}\nWith the studio tool (${TOOL_NAME}): for each flipbook sheet, fx_import {path, name} (the grid comes from a name like "-4x4", or pass cols and rows), then fx_check; when it needs fixing, fx_fix. Place it on the character with fx_make {anchor, style, size, facing, blend} (fx_presets lists the places), play it, take a screenshot to look, and save it with fx_save. Leave out pictures that are not effect sheets and say which.`
}

// Asks the person about the new pictures. Returns the note Claude reads next, or null for nothing.
async function offer($: EngineInterface, job: CodexJob, pics: Pic[]): Promise<string | null> {
  const source = job.ticket ? `ticket ${nameOf(job.ticket).replace(/\.md$/i, '')}` : 'a Codex job'
  const list = pics.map(p => `- ${p.path}`).join('\n')
  const given = job.inputs.length ? `\nPictures Codex was given to start from (often the front views): ${job.inputs.join(', ')}` : ''
  const ticketLine = job.ticket ? ` The ticket (${job.ticket}) says what each picture is.` : ''
  const head = `Just Add Z: Codex (${source}) made ${plural(pics.length, 'new picture')}:\n${list}${given}`
  const eng = await engineInfo($)
  const models = Math.max(1, new Set(pics.map(p => stemOf(p.path))).size)
  const howTo =
    'Read the pictures. Group the views of one figure into one job, { name, views: { front, left, back, right } } (front required; a front picture Codex started from counts), and make each other picture meant for a 3D model its own job, { name, images: [path] }. Leave out pictures not meant to become models (icons, effects, UI, backgrounds) and say which.'
  if (eng && eng.hasFree) {
    const rig = eng.hasFreeRig ? 'skintokens' : 'mixamo'
    const fullLabel = eng.hasFreeRig ? 'Model, bones and export (free)' : 'Model and export (free)'
    const modelLabel = 'Models only (free)'
    const question = `Codex made ${plural(pics.length, 'new picture')} for 3D (${source}), about ${plural(models, 'model')}. Make the 3D models now? It runs free on this PC (Pixal3D${eng.hasFreeRig ? ' and SkinTokens' : ''}), about 2 minutes a model.`
    let answer: string
    try {
      answer = await $.ui.ask(question, { header: 'Just Add Z', options: [fullLabel, modelLabel, 'Not now'] })
    } catch {
      $.ui.toast(`Codex made ${plural(pics.length, 'picture')} for 3D. Ask Claude to make the models whenever you like.`, { timeoutMs: 8000 })
      return null
    }
    if (answer === 'Not now') return null
    const steps = answer === modelLabel ? { model: true, rig: false, animate: false, export: ['glb'] } : { model: true, rig: true, animate: ANIMS, export: ['glb'] }
    const said = answer === fullLabel || answer === modelLabel ? `chose "${answer}"` : `answered in their own words: "${answer}"`
    return `${head}\nThe person ${said} in the Just Add Z dialog.${ticketLine}\nNow: ${howTo} Then call the studio tool (${TOOL_NAME}) with cmd "pipeline" and args { jobs, steps: ${JSON.stringify(steps)}, engine: "pixal3d", rig_engine: "${rig}" }. It is free, so it needs no approval; if their answer asked for something else, do that instead. Tell the person it is running; pipeline_status shows each step, and the animations are suggested from Mixamo afterwards.`
  }
  if (!eng || !eng.hasTripo) {
    $.ui.toast(`Codex made ${plural(pics.length, 'picture')} for 3D. To turn them into models, set up the free engine in Just Add Z (Model tab) or add a Tripo key.`, { timeoutMs: 12000 })
    return `${head}\nNo 3D engine is set up in Just Add Z yet, so nothing was started. The free engine (Pixal3D) is a download the person can start in the Model tab, or you can offer it with engine_setup (ask about its size and licence first); or they paste their own Tripo key there. Never ask for a key in chat or type it.`
  }
  const p = eng.prices
  const full = p.generate + p.rig + ANIMS.length * p.animation
  const fullLabel = `Model, bones, animations (~${money(full * models)})`
  const modelLabel = `Models only (~${money(p.generate * models)})`
  const question = `Codex made ${plural(pics.length, 'new picture')} for 3D (${source}), about ${plural(models, 'model')}. Tripo charges about ${money(full)} a model with bones and ${ANIMS.length} animations, or ${money(p.generate)} for the model alone. Make the 3D models now?`
  let answer: string
  try {
    answer = await $.ui.ask(question, { header: 'Just Add Z', options: [fullLabel, modelLabel, 'Not now'] })
  } catch {
    $.ui.toast(`Codex made ${plural(pics.length, 'picture')} for 3D. Ask Claude to make the models whenever you like.`, { timeoutMs: 8000 })
    return null
  }
  if (answer === 'Not now') return null
  const steps =
    answer === fullLabel
      ? { model: true, rig: true, animate: ANIMS, export: ['glb'] }
      : answer === modelLabel
        ? { model: true, rig: false, animate: false, export: ['glb'] }
        : null
  if (!steps) {
    return `${head}\nThe Just Add Z dialog asked the person: "${question}" They answered in their own words: "${answer}".${ticketLine}\nDo what they said with the studio tool (${TOOL_NAME}) and its pipeline command (engine "tripo", rig_engine "tripo"). ${howTo} Pass approved: true only for what they agreed to; if it is unclear, ask them first.`
  }
  const cap = answer === fullLabel ? full * models : p.generate * models
  return `${head}\nThe person chose "${answer}" in the Just Add Z dialog (Tripo, about ${money(answer === fullLabel ? full : p.generate)} a model).${ticketLine}\nNow: ${howTo} Then call the studio tool (${TOOL_NAME}) with cmd "pipeline" and args { jobs, steps: ${JSON.stringify(steps)}, engine: "tripo", rig_engine: "tripo", approved: true }. That spends about ${money(cap)} at most; if your jobs would cost more than that, ask the person first. Tell the person it is running; pipeline_status shows each step.`
}

// After Codex finished: the note for Claude, or null when there is nothing to offer.
async function afterCodex($: EngineInterface, job: CodexJob): Promise<string | null> {
  const pics = await newPictures($, job.roots, job.started - 2000)
  if (!pics.length) return null
  const sheets = pics.filter(p => GRID_NAME.test(nameOf(p.path)))
  if (sheets.length || FOR_FX.test(job.text)) return offerEffects($, job, sheets.length ? sheets : pics)
  const about3d = FOR_3D.test(job.text) || pics.some(p => VIEW_WORD.test(nameOf(p.path).replace(IMAGE, '')))
  if (!about3d) {
    $.ui.toast(`Codex made ${plural(pics.length, 'picture')}; the job is not about 3D, so no models are offered.`, { timeoutMs: 6000 })
    return null
  }
  return offer($, job, pics)
}

async function isNewer($: EngineInterface, path: string, since: number): Promise<boolean> {
  const st = await $.fs.stat(path).catch(() => null)
  return !!st && st.mtimeMs >= since - 2000
}

async function tail($: EngineInterface, path: string): Promise<string> {
  const st = await $.fs.stat(path).catch(() => null)
  if (!st) return ''
  const offset = Math.max(0, st.size - 4096)
  return $.fs.read(path, { offset, length: st.size - offset }).catch(() => '')
}

// Codex jobs watched in the background, and shell calls in flight (for .catch); both start over on a reload.
const watches = new Map<string, { timer: Timer; label: string }>()
const runs = new Map<string, Promise<ToolCallResult>>()

async function showWatches($: EngineInterface): Promise<void> {
  await update($, watch, () => (watches.size ? `Waiting for Codex: ${[...watches.values()].map(w => w.label).join(', ')}` : null))
}

// A Codex job left running in the background: wait until it finishes, then ask.
function watchInBackground($: EngineInterface, job: CodexJob, resultText: string): void {
  const outFile = /([A-Za-z]:[\\/][^\s"'<>|]+?\.output)\b/.exec(resultText)?.[1] ?? null
  const answerFile = job.ticket ? `${job.ticket.replace(/\.md$/i, '')}.answer.txt` : null
  const id = `${job.started}-${watches.size}`
  let last = ''
  let same = 0
  let isBusy = false
  const timer = $.clock.every(5000, () => {
    if (isBusy) return
    isBusy = true
    void (async () => {
      try {
        let isDone = Date.now() - job.started > WATCH_LIMIT_MS
        if (!isDone && answerFile) isDone = await isNewer($, answerFile, job.started)
        if (!isDone && outFile) isDone = /codex (exit=|LIMIT)/.test(await tail($, outFile))
        if (!isDone && !answerFile && !outFile) {
          // no finish line to read: wait until the new pictures stop changing
          const pics = await newPictures($, job.roots, job.started - 2000)
          const key = pics.map(p => `${p.path}:${p.size}`).join('|')
          same = key && key === last ? same + 1 : 0
          last = key
          isDone = same >= 3
        }
        if (!isDone) return
        timer.cancel()
        watches.delete(id)
        await showWatches($)
        const text = await afterCodex($, job)
        if (text) await $.prompt.submit({ text })
      } catch {
        // keep watching; the time limit ends it
      } finally {
        isBusy = false
      }
    })()
  })
  watches.set(id, { timer, label: job.ticket ? nameOf(job.ticket).replace(/\.md$/i, '') : 'codex exec' })
  void showWatches($)
}

// Bash and PowerShell calls: a Codex job passes through untouched, and afterwards its new pictures are offered for 3D.
async function onShell<R extends ToolCallResult>($: EngineInterface, e: ShellCall, run: () => Promise<R>): Promise<R> {
  const cmd = typeof e.command === 'string' ? e.command : ''
  // a plain `codex exec` counts only outside quotes (a search for the words is not a run)
  if (!WRAPPER.test(cmd) && !DIRECT.test(cmd.replace(/"[^"]*"|'[^']*'/g, '""'))) return run()
  let job: CodexJob | null = null
  try {
    if ((await $.store.get('codexWatch')) !== 'off') job = await describeJob($, cmd)
  } catch {
    job = null
  }
  if (job) job.started = Date.now()
  const out = await run()
  if (!job || out.deny !== undefined || out.isError) return out
  try {
    if (e.run_in_background === true) {
      watchInBackground($, job, typeof out.text === 'string' ? out.text : '')
      return out
    }
    const text = await afterCodex($, job)
    return text ? ({ ...out, context: [...(out.context ?? []), text] } as R) : out
  } catch {
    return out
  }
}

// Runs the call once; a .catch after a failure hands back that same run instead of running it again.
async function shell<R extends ToolCallResult>($: EngineInterface, e: ShellCall, next: () => Promise<R>): Promise<R> {
  const id = e.tool_use_id
  let ran: Promise<R> | null = null
  const run = () => {
    if (!ran) {
      ran = next()
      if (id) runs.set(id, ran)
    }
    return ran
  }
  const out = await onShell($, e, run)
  if (id) runs.delete(id)
  return out
}

// ---------- First run ----------
// A new person's first /3d (and /3d setup) asks a few short questions: which free engines to download
// (sizes and licences shown first; nothing downloads without a yes), whether to use Tripo (paid; they
// paste their own key in the studio, never in chat), a folder of theirs to copy exports into (off unless
// they pick one) and, where Codex is on this PC, whether to be asked after its picture jobs.

// makes: which engines a part makes ready, when the server says (the AMD parts do; the NVIDIA ones use PART_READY).
type SetupPart = { title: string; gb: number; licence: string; makes?: string[] }
type Setup = {
  dir: string
  parts: Record<string, SetupPart>
  comfyGb: number
  hasComfy: boolean
  ready: Record<string, boolean>
  isSettingUp: boolean
  hasTripoKey: boolean
  hasCard: boolean
  card: { name: string; gb: number } | null
  // When no NVIDIA card answered: the server's sentence on why, and whether Windows names an AMD or Intel
  // card instead (the engines are then not offered) or an NVIDIA one without its driver. On a Mac or Linux
  // the kind is "mac" or "linux": the engines cannot be installed there, so they are not offered either.
  cardNote: string
  cardKind: string
  // An AMD card with Vulkan: the engines run through trellis.cpp and stable-diffusion.cpp (studio/vulkan.py).
  amd: { name: string; gb: number } | null
  prices: Prices
}

// What each download part makes ready, and the questions' engine choices (a choice offers only its missing parts).
const PART_READY: Record<string, string[]> = { '3d': ['pixal3d', 'views'], rig: ['skintokens'], video: ['video'], motion: ['kimodo', 'llama'], pictures: ['pictures'] }
const NO_COMFY = new Set(['rig', 'motion'])
const ENGINE_CHOICES = [
  { name: 'Models and bones', parts: ['3d', 'rig'], what: 'Pixal3D and TRELLIS.2 turn pictures into 3D models, and SkinTokens gives a character bones' },
  { name: 'Effect videos', parts: ['video'], what: 'Wan 2.2 turns an effect picture into a short video of fire, smoke or water' },
  { name: 'Motions from words', parts: ['motion'], what: 'NVIDIA Kimodo makes an animation from a sentence, such as "a tired zombie walk"' },
  { name: 'Pictures from words', parts: ['pictures'], what: 'FLUX.2 draws a character picture to start from' },
]
// On an AMD card (Vulkan): one picture in, a model out; Pixal3D adds five files to TRELLIS.2's set.
const AMD_CHOICES = [
  { name: '3D models', parts: ['3d'], what: 'TRELLIS.2 turns one picture into a 3D model' },
  { name: 'Pixal3D (experimental on AMD)', parts: ['pixal3d'], what: 'a second model maker (it needs the 3D models too). Experimental on AMD: its camera estimate step (MoGe) is not ported to trellis.cpp yet, so shapes can come out rotated or split' },
  { name: 'Pictures from words', parts: ['pictures'], what: 'FLUX.2 draws a character picture to start from' },
]
const isFolder = (s: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(s.trim())

// Tripo's own connector (its hosted MCP server, signed in with the person's Tripo Studio account) is
// connected when the session has its tools. The studio does not use it: Claude does, and loads the
// file into the studio. The two commands are the ones in Tripo's guide.
const TRIPO_CONNECT = 'claude mcp add --transport http --scope user tripo https://msapi.tripo3d.ai/mcp'
const TRIPO_LOGIN = 'claude mcp login tripo'
async function hasTripoConnector($: EngineInterface): Promise<boolean> {
  const tools = await $.tool.list().catch(() => [])
  return tools.some(t => t.mcp && /tripo/i.test(t.name))
}
const gb = (n: number): string => `${Math.round(n * 10) / 10} GB`
const shorten = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// The engines' sizes, licences and what is set up, from the studio server (started without a window).
async function setupInfo($: EngineInterface): Promise<Setup | null> {
  if (!(await health($))) {
    try {
      await startServer($, false)
    } catch {
      return null
    }
  }
  const st = await getJson($, '/api/engine/status')
  const l = st && st.local && typeof st.local === 'object' ? (st.local as Record<string, any>) : null
  const t = st && st.tripo && typeof st.tripo === 'object' ? (st.tripo as Record<string, any>) : null
  if (!l || !t || !l.parts || typeof l.parts !== 'object') return null
  const parts: Record<string, SetupPart> = {}
  for (const [k, v] of Object.entries(l.parts as Record<string, any>)) {
    parts[k] = { title: String(v?.title ?? k), gb: Number(v?.gb) || 0, licence: String(v?.licence ?? ''), ...(Array.isArray(v?.makes) ? { makes: v.makes.map(String) } : {}) }
  }
  const ready: Record<string, boolean> = {}
  for (const k of [...Object.values(PART_READY).flat(), 'trellis']) ready[k] = !!(l[k] && l[k].installed)
  const vk = l.vulkan && typeof l.vulkan === 'object' && l.vulkan.card ? l.vulkan.card : null
  const p = t.prices && typeof t.prices === 'object' ? t.prices : {}
  return {
    dir: String(l.dir ?? ''),
    parts,
    comfyGb: Number(l.comfy_gb) || 0,
    hasComfy: !!(l.comfy && l.comfy.installed),
    ready,
    isSettingUp: Array.isArray(l.setup) && l.setup.some((x: any) => x && x.fresh && !['done', 'failed', 'error'].includes(String(x.state))),
    hasTripoKey: !!t.key,
    hasCard: l.gpu !== null,
    card: l.gpu && typeof l.gpu === 'object' && typeof l.gpu.name === 'string' ? { name: String(l.gpu.name), gb: Math.round((Number(l.gpu.mb) || 0) / 1024) } : null,
    cardNote: typeof l.gpu_note === 'string' ? l.gpu_note : '',
    cardKind: l.other_card && typeof l.other_card === 'object' ? String(l.other_card.kind ?? '') : '',
    amd: vk ? { name: String(vk.name ?? ''), gb: Math.round((Number(vk.mb) || 0) / 1024) } : null,
    prices: { generate: Number(p.generate) || 0.3, rig: Number(p.rig) || 0.25, animation: Number(p.animation) || 0.1 },
  }
}

type FirstRun = { text: string; wantsTripo: boolean }

// Asks the questions; a dismissed dialog skips the rest. Null when the studio could not be reached
// (the questions wait for the next /3d).
async function firstRun($: EngineInterface, isFirst: boolean): Promise<FirstRun | null> {
  const info = await setupInfo($)
  if (!info) return null
  const said: string[] = []
  let wantsTripo = false
  let isDismissed = false
  // The first question that is asked opens with what these questions are.
  let intro = `${isFirst ? 'Welcome to Just Add Z' : 'Just Add Z setup'}: a few questions, about a minute. Nothing downloads and nothing is paid for without your yes, and /3d setup asks them again.\n\n`
  const ask = async (question: string, options: AskOptions): Promise<string | null> => {
    if (isDismissed) return null
    const whole = intro + question
    intro = ''
    try {
      return await $.ui.ask(whole, options)
    } catch {
      isDismissed = true
      return null
    }
  }
  const sizeOf = (parts: string[]): number => parts.reduce((n, p) => n + (info.parts[p]?.gb ?? 0), 0)

  // 1. The free engines, then their total size and licences.
  const readyOf = (p: string): string[] => info.parts[p]?.makes ?? PART_READY[p] ?? []
  const offered = (info.amd ? AMD_CHOICES : ENGINE_CHOICES).map(c => ({ name: c.name, what: c.what, parts: c.parts.filter(p => info.parts[p] && !readyOf(p).every(k => info.ready[k])) })).filter(
    c => c.parts.length,
  )
  // On an AMD or Intel card, and on a Mac or Linux, the ComfyUI engines cannot run, so they are not offered: the
  // Tripo question opens with why. An AMD card with Vulkan gets its own engines instead.
  const isOtherSystem = info.cardKind === 'mac' || info.cardKind === 'linux'
  const isOtherCard = !info.hasCard && !info.amd && (info.cardKind === 'amd' || info.cardKind === 'intel' || isOtherSystem) && !!info.cardNote
  let lead = ''
  if (info.isSettingUp) said.push('The free engines are downloading already.')
  else if (offered.length && isOtherCard) {
    lead = `${info.cardNote} So I am not offering those downloads. The studio itself works ${isOtherSystem ? 'here' : 'on any graphics card'}: it opens your files, fits Mixamo animations, makes creature motions and effect sheets, and exports for game engines.

`
    said.push(`${info.cardNote} The rest of the studio works ${isOtherSystem ? 'here' : 'on any card'}.`)
  } else if (offered.length) {
    const labels = offered.map(c => `${c.name} · ${gb(sizeOf(c.parts))}`)
    const isSmallCard = !!info.card && info.card.gb < 15 && offered.some(c => c.parts.includes('rig'))
    const card = info.amd
      ? `They run on this PC's AMD graphics card (${info.amd.name}, ${info.amd.gb} GB) through Vulkan, with trellis.cpp and stable-diffusion.cpp. A model takes about half an hour or more on it. Bones, motions from words and effect videos do not run on AMD cards yet; Mixamo, a free website, adds bones and animations. Already have trellis.cpp? Type its folder under Other.`
      : !info.hasCard
      ? info.cardNote
        ? `${info.cardNote} Tripo, the paid cloud choice, works on any PC.`
        : 'They need an NVIDIA graphics card, and none was found on this PC, so they will most likely not run here. Tripo, the paid cloud choice, works without one.'
      : info.card
        ? `They run on this PC's NVIDIA graphics card (${info.card.name}, ${info.card.gb} GB).${isSmallCard ? ' Bones need 16 GB or more, so SkinTokens may not run on it: Mixamo, a free website, or Tripo can add bones instead.' : ''}`
        : "They run on this PC's NVIDIA graphics card."
    const answer = await ask(
      `Local AI, free: which should Just Add Z download to this PC? These are open models that run on your own PC, with no cost per use.\n${offered.map(c => `• ${c.name}: ${c.what}.`).join('\n')}\n${card} You see the total size and each licence before anything downloads. Without them the studio still opens your files, fits Mixamo animations, makes effect sheets and exports.${labels.length > 1 ? ' Pick any, or type "none" under Other.' : ''}`,
      labels.length > 1 ? { header: 'Engines', options: labels, multiSelect: true } : { header: 'Engines', options: [labels[0] ?? '', 'Not now'] },
    )
    // AMD: a folder typed under Other is a trellis.cpp the person already has, used in place.
    if (info.amd && answer && isFolder(answer)) {
      const r = await post($, '/api/engine/trellis-dir', { dir: answer.trim() }).catch(() => null)
      said.push(r && r.ok ? `The studio uses the trellis.cpp in ${answer.trim()}, with no download.` : `That folder could not be used${r && typeof r.json?.error === 'string' ? `: ${r.json.error}` : ''}. /3d setup asks again.`)
    }
    const chosen = new Set((answer ?? '').split(',').map(s => s.trim()))
    const parts = offered.filter((_, i) => chosen.has(labels[i] ?? '')).flatMap(c => c.parts)
    if (parts.includes('pixal3d') && !parts.includes('3d') && !info.ready.trellis && info.parts['3d']) parts.unshift('3d') // Pixal3D shares TRELLIS.2's files
    if (parts.length) {
      const comfy = info.comfyGb > 0 && !info.hasComfy && parts.some(p => !NO_COMFY.has(p))
      const total = sizeOf(parts) + (comfy ? info.comfyGb : 0)
      const lines = parts.map(p => `• ${info.parts[p]?.title}: ${gb(info.parts[p]?.gb ?? 0)}, ${info.parts[p]?.licence}`)
      if (comfy) lines.push(`• ComfyUI, which runs them: ${gb(info.comfyGb)}, GPL-3.0`)
      const gated = parts.includes('motion') ? '\nLlama 3 is gated: first ask for access on its Hugging Face page, then sign in on this PC with "hf auth login".' : ''
      const go = await ask(
        `Download ${gb(total)} into ${info.dir}? It runs in the background, and you can keep working meanwhile. Each engine is someone else's free project under its own licence (links in the mod's README):\n${lines.join('\n')}${gated}`,
        { header: 'Download', options: ['Download now', 'Not now'] },
      )
      if (go === 'Download now') {
        const r = await post($, '/api/engine/setup', { parts }).catch(() => null)
        const why = r && typeof r.json?.error === 'string' ? `: ${r.json.error}` : ''
        said.push(r && r.ok ? `Downloading ${gb(total)} of free engines in the background; the Just Add Z pane shows the progress.` : `The download did not start${why}. The studio's Model tab offers it again.`)
      } else if (go !== null) said.push("Nothing downloaded; the studio's Model tab offers the engines any time.")
    } else if (answer !== null) said.push("Nothing downloaded; the studio's Model tab offers the engines any time.")
  }

  // 2. Tripo, the paid choice, two ways: its connector (Claude works in the person's Tripo Studio
  // account) or an API key in the studio (the studio calls Tripo itself, on a separate balance).
  if (!info.hasTripoKey) {
    const hasConnector = await hasTripoConnector($)
    const price = `about ${money(info.prices.generate)} a model and ${money(info.prices.rig)} for bones; prices may change`
    const connector = 'Yes, the connector'
    const key = hasConnector ? 'Yes, add a key too' : 'Yes, my API key'
    const answer = hasConnector
      ? await ask(
          `${lead}Tripo is a paid cloud service that makes models and bones without a big graphics card. Its connector is already connected here, so I can make models in your Tripo Studio account, with its credits, and bring them into the studio; I ask before each step that costs credits. The studio can also call Tripo by itself with an API key from Tripo's developer platform (a separate balance, ${price}). You would paste that key into the studio's Model tab, never into the chat. Add an API key as well?`,
          { header: 'Tripo', options: ['No, the connector is enough', key] },
        )
      : await ask(
          `${lead}${lead ? 'Use Tripo for AI models and bones?' : 'Use Tripo as well?'} It is a paid cloud service that makes models and bones without a big graphics card. There are two ways to use it:\n• Connector: I work in your Tripo Studio account and use its credits. You sign in once in the browser, and there is no key.\n• API key: the studio calls Tripo by itself, on a separate balance from Tripo's developer platform (${price}). You paste the key into the studio's Model tab, never into the chat.`,
          { header: 'Tripo', options: [lead ? 'No, not now' : 'No, free engines only', connector, key] },
        )
    if (answer === key) {
      wantsTripo = true
      said.push("Tripo: paste your key in the studio's Model tab.")
    } else if (answer === connector) {
      said.push(`Tripo's connector: run "${TRIPO_CONNECT}" in a terminal, then "${TRIPO_LOGIN}", and sign in to Tripo in the browser that opens (or ask me to run them). A new chat then has Tripo's tools.`)
    } else if (hasConnector && answer !== null) {
      said.push("Tripo: I use its connector, and ask before each step that costs credits.")
    }
  }

  // 3. A folder of theirs that finished exports are also copied into (off unless they pick one).
  const cwd = slash(await $.session.cwd().catch(() => ''))
  const now = await getJson($, '/api/settings')
  const current = now && typeof now.copy_to === 'string' ? now.copy_to : ''
  const here = cwd ? `Yes, into ${shorten(nameOf(cwd) || cwd, 24)}` : ''
  const copy = await ask(
    `Also copy each finished export into a folder of yours, such as your game's models folder? ${current ? `Now: ${current}.` : 'Off unless you choose one.'}${cwd ? ` This session's folder is ${cwd}.` : ''} For another folder, type its full path under Other.`,
    { header: 'Exports', options: [current ? 'Stop copying' : 'No copies', here || 'Not now'] },
  )
  if (copy && copy !== 'Not now') {
    const dir = copy === 'No copies' || copy === 'Stop copying' ? '' : copy === here ? cwd : quoted(copy.trim())
    const r = await post($, '/api/settings', { copy_to: dir }).catch(() => null)
    if (r && r.ok) said.push(dir ? `Finished exports are also copied into ${dir}.` : 'Exports stay in the studio only.')
    else said.push(`Exports are not copied${r && typeof r.json?.error === 'string' ? ` (${r.json.error})` : ''}; /3d setup asks again.`)
  }

  // 4. The question after Codex picture jobs, for people who have Codex.
  const env = await pluginEnv($)
  const home = env.USERPROFILE || env.HOME || ''
  if (home && (await $.fs.exists(`${slash(home)}/.codex`).catch(() => false))) {
    const answer = await ask('When Codex makes pictures for 3D or effect sheets, should Just Add Z ask you whether to turn them into models or effects?', {
      header: 'Codex',
      options: ['Yes, ask me', 'No'],
    })
    if (answer === 'Yes, ask me' || answer === 'No') {
      const want = answer === 'No' ? 'off' : 'on'
      await $.store.set('codexWatch', want)
      await update($, asking, () => want === 'on')
      said.push(want === 'on' ? 'After Codex picture jobs you are asked.' : 'Codex pictures are not offered.')
    }
  }

  await $.store.set('setup', 'done')
  if (isDismissed) said.push('/3d setup asks these questions again.')
  return { text: said.join(' '), wantsTripo }
}

export const register: Register = on => {
  let hinted = false
  let isSetupTold = false

  // A session that loaded the mod while it was running may not list the mod's skill: the note
  // in Claude's prompt then says where its file is, so Claude can read it. Looked up once, here:
  // the prompt's own hook only adds text.
  let skillFile: string | null = null
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const env = await pluginEnv($)
    const file = env.CLAUDE_PLUGIN_ROOT ? `${slash(env.CLAUDE_PLUGIN_ROOT)}/skills/check-work/SKILL.md` : null
    skillFile = file && (await $.fs.exists(file).catch(() => false)) ? file : null
    await $.command.register({ name: '3d', description: 'Open Just Add Z: models, animations, skill effects, game-ready export', argumentHint: '[setup | stop | pane | watch on|off]' })
    await $.tool.register({
      name: TOOL,
      description: TOOL_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', enum: COMMANDS, description: 'The command to run in the 3D window.' },
          args: { type: 'object', description: "The command's arguments, as listed in the description." },
        },
        required: ['cmd'],
      },
    })
    await update($, watch, () => null)
    const ask = (await $.store.get('codexWatch').catch(() => null)) !== 'off'
    await update($, asking, () => ask)
    void refresh($).catch(() => undefined)
    $.clock.every(3000, () => tick($))
    return started
  })

  on('prompt.compose', async ($, e, next) => {
    const out = await next(e)
    const where = skillFile ? ` If check-work is not in your skill list, read it at ${skillFile} before you check a motion; the setup skill is beside it, at ${skillFile.replace('/check-work/', '/setup/')}.` : ''
    return { ...out, sections: [...out.sections, { id: 'just-add-z:guide', text: SECTION + where, scope: 'session' as const }] }
  })

  on('prompt.submit', async ($, e, next) => {
    if (!hinted && typeof e.text === 'string' && KEYWORDS.test(e.text)) {
      const s = await read($, status)
      if (!s || !s.isRunning) {
        hinted = true
        $.ui.toast('Working on 3D? Type /3d to open Just Add Z.', { timeoutMs: 8000 })
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'PowerShell' }, ($, e, next) => shell($, e, () => next(e))).catch(
    ($, e, next) => (e.tool_use_id && runs.get(e.tool_use_id)) || next(e),
  )
  on('tool.call', { tool: 'Bash' }, ($, e, next) => shell($, e, () => next(e))).catch(
    ($, e, next) => (e.tool_use_id && runs.get(e.tool_use_id)) || next(e),
  )

  on('command.run', { command: '3d' }, async ($, e) => {
    const arg = String(e.args ?? '').trim().toLowerCase()
    if (arg === 'stop') {
      const h = await health($)
      if (!h) return { text: 'Just Add Z is not running.' }
      await post($, '/api/shutdown', {})
      await refresh($)
      return { text: 'Just Add Z stopped. Its window stays open until you close it; /3d starts it again.' }
    }
    if (arg.startsWith('watch')) {
      const want = arg.endsWith('off') ? 'off' : arg.endsWith('on') ? 'on' : null
      if (want) {
        await $.store.set('codexWatch', want)
        await update($, asking, () => want === 'on')
      }
      const isOff = (want ?? (await $.store.get('codexWatch'))) === 'off'
      return {
        text: isOff
          ? 'Codex watcher off: pictures from Codex are not offered for 3D. /3d watch on turns it back on.'
          : 'Codex watcher on: when a Codex job makes pictures for 3D or effect sheets, you are asked what to do with them. /3d watch off stops it.',
      }
    }
    if (arg === 'pane') {
      await $.ui.open({ id: PANE, title: 'Just Add Z' })
      return { text: 'Just Add Z pane opened.' }
    }
    // A new person's first /3d, or /3d setup: the setup questions come before the window.
    const isNew = (await $.store.get('setup').catch(() => 'done')) !== 'done'
    const setup = arg === 'setup' || isNew ? await firstRun($, isNew) : null
    // After the questions: a few things to say that show how it works, with or without an engine.
    const next = setup
      ? 'To see how it works, ask me to "show Cubi\'s animations" or "export Cubi for Godot", drop a Mixamo .fbx on the window, or, once an engine is in, drop a picture and say "make a model from this picture".'
      : 'Drop a model or a Mixamo .fbx on it, or ask me to work in it.'
    await $.ui.open({ id: PANE, title: 'Just Add Z' })
    try {
      let opened = await ensureOpen($)
      const inFront = opened ? null : await showWindow($)
      if (inFront === false) {
        // Open only in a browser tab: give it a window of its own.
        await post($, '/api/open-window', {})
        opened = true
      }
      if (setup?.wantsTripo) {
        // The Model tab with Tripo chosen shows the box for their key.
        await command($, 'set_engine', { model: 'tripo' }).catch(() => null)
        await command($, 'step', { tab: 'model' }).catch(() => null)
      }
      await refresh($)
      const how = opened ? 'Just Add Z is open in its own window' : inFront ? 'Just Add Z was already open; its window is now in front' : 'Just Add Z is already open in its own window'
      return { text: `${how}. ${setup?.text ? `${setup.text} ` : ''}${next}` }
    } catch (err) {
      return { text: `${setup?.text ? `${setup.text} ` : ''}${asError(err)}` }
    }
  })

  on('tool.run', { tool: TOOL_NAME }, async ($, e) => {
    // A tool's arguments sit beside `tool` on the event.
    const input = e as unknown as { cmd?: unknown; args?: unknown }
    const cmd = typeof input.cmd === 'string' ? input.cmd : ''
    const args = input.args && typeof input.args === 'object' ? (input.args as Record<string, unknown>) : {}
    if (!COMMANDS.includes(cmd)) return { deny: `Unknown command "${cmd}". Commands: ${COMMANDS.join(', ')}` }
    try {
      await ensureOpen($)
      void $.ui.open({ id: PANE, title: 'Just Add Z' })
      // A motion from words loads Llama 3 (16 GB) first: allow it several minutes.
      const result = await command($, cmd, args, cmd === 'motion' ? 900 : 150)
      void refresh($).catch(() => undefined) // the pane catches up; a failed look is retried by its timer
      let text = JSON.stringify(result, null, 1)
      if (cmd === 'screenshot' && result && typeof result === 'object' && 'path' in result) {
        text += '\nRead this PNG file to see the view.'
      }
      if (cmd === 'inspect' && text.includes(' mesh.png"')) {
        text += '\nRead the picture file to see the wireframe and the UV layout.'
      }
      if (text.includes(' check.png"')) {
        text += '\nRead each picture file before you call a motion clean: it shows the frames the numbers point to. Hold "does" against what was asked for.'
      }
      // Claude's first command for a person who has not been through the setup questions: say so, once.
      if (!isSetupTold) {
        isSetupTold = true
        if ((await $.store.get('setup').catch(() => 'done')) !== 'done') {
          text += "\nFirst use on this PC: the person has not answered Just Add Z's setup questions yet (free engines, Tripo, a folder for exports). /3d setup asks them in about a minute; the mod's setup skill says what each one means and how to go through them in the chat."
        }
      }
      return { result: text.length > 60000 ? text.slice(0, 60000) + '…' : text }
    } catch (err) {
      return { deny: asError(err) }
    }
  }).catch(() => ({ deny: 'Just Add Z could not run that command.' }))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Progress } = ui
    const Svg = 'Svg' in ui ? ui.Svg : null // drawn by the desktop app, the editor and the phone, not the terminal
    const pic = await read($, preview)
    const s = await read($, status)
    const busyNote = await read($, note)
    const watching = await read($, watch)
    const run = (cmd: string, args: Record<string, unknown> = {}) => async () => {
      try {
        const result = (await command($, cmd, args)) as { name?: string; size?: number } | null
        if (result && typeof result === 'object' && result.name) $.ui.toast(`Saved ${result.name}${result.size ? ` (${mb(result.size)})` : ''}`)
      } catch (err) {
        $.ui.toast(asError(err))
      }
      await refresh($)
    }
    const openStudio = async () => {
      try {
        await ensureOpen($)
      } catch (err) {
        $.ui.toast(asError(err))
      }
      await refresh($)
    }
    const watchLine = watching ? <Text dimColor>{watching}</Text> : null
    const isAsking = await read($, asking)
    const askToggle = (
      <Button
        key="codex"
        plain
        label={`${isAsking ? '◉' : '○'} Ask me after Codex pictures: ${isAsking ? 'on' : 'off'}`}
        onPress={async () => {
          const want = isAsking ? 'off' : 'on'
          await $.store.set('codexWatch', want)
          await update($, asking, () => want === 'on')
          $.ui.toast(want === 'on' ? 'After a Codex picture job for 3D or effects, you will be asked what to do with the pictures.' : 'Codex pictures will not be offered for 3D.')
        }}
      />
    )

    if (busyNote) {
      return (
        <Box flexDirection="column" gap={1} padding={1}>
          <Text bold>Just Add Z</Text>
          <Progress label={busyNote} />
        </Box>
      )
    }

    if (!s || !s.isRunning || s.windows === 0) {
      return (
        <Box flexDirection="column" gap={1} padding={1}>
          <Text bold>Just Add Z</Text>
          <Text dimColor>{s && s.isRunning ? 'Running, but its window is closed.' : 'Closed.'} Make models from pictures, fit animations, build skill effects, and export for games.</Text>
          {watchLine}
          {askToggle}
          <Box flexDirection="row" gap={1}>
            <Button key="open" variant="primary" label={s && s.isRunning ? 'Open the 3D window' : 'Open Just Add Z'} onPress={openStudio} />
            {s && s.isRunning ? <Button key="stop" label="Stop" onPress={async () => { await post($, '/api/shutdown', {}).catch(() => null); await refresh($) }} /> : null}
          </Box>
        </Box>
      )
    }

    const steps = s.steps ?? { model: false, rig: false, animate: false, export: false }
    const STEP_NAMES = { model: 'Model', rig: 'Rig', animate: 'Animate', export: 'Export' } as const
    const stepText = (['model', 'rig', 'animate', 'export'] as const).map(k => `${steps[k] ? '✓' : '○'} ${STEP_NAMES[k]}`).join('   ')
    const m = s.model
    const pl = s.pipeline
    const JOB_STEPS = [['model', 'model'], ['rig', 'bones'], ['animate', 'animations'], ['export', 'export']] as const
    const mark = (v: string): string =>
      v.startsWith('done') ? '✓' : v.startsWith('run') ? '◐' : v.startsWith('fail') ? '✗' : v.startsWith('you') ? '☞' : v.startsWith('skip') ? '–' : '○'
    const jobLine = (j: StudioJob): string =>
      JOB_STEPS.map(([k, label]) => `${mark(j.steps[k])} ${label}${j.steps[k].startsWith('run ') ? ` ${j.steps[k].slice(4)}` : ''}`).join('  ')

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold>Just Add Z</Text>
          <Text dimColor>● open{s.toolbox === 'window' ? ' · toolbox in its own window' : ''}</Text>
        </Box>
        <Text>{stepText}</Text>
        {m ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="column">
              <Text weight="semibold">{m.name}</Text>
              <Text dimColor>
                {m.tris.toLocaleString('en-US')} triangles · {m.bones ? `${m.bones} bones` : 'no skeleton'} · textures {m.textureMax || '—'} px
              </Text>
            </Box>
            {Svg && pic ? <Svg source={pic.svg} alt={`${m.name} from the front and the back${s.current ? `, posed by ${s.current}` : ''}`} /> : null}
          </Box>
        ) : (
          <Text dimColor>No model yet. Drop a .glb, .fbx or .obj on the 3D window.</Text>
        )}
        {pl && pl.jobs.length ? (
          <Box flexDirection="column">
            <Text weight="semibold">
              Automatic pipeline · {pl.isRunning ? 'running' : pl.note || 'finished'}
              {pl.cost ? ` · ${money(pl.cost)} spent` : ''}
            </Text>
            {pl.jobs.map(j => (
              <Box key={`job-${j.name}`} flexDirection="column">
                <Text>{j.name}</Text>
                <Text dimColor>{jobLine(j)}</Text>
                {j.error ? <Text dimColor>✗ {j.error}</Text> : j.note ? <Text dimColor>{j.note}</Text> : null}
              </Box>
            ))}
            {pl.isRunning ? <Button key="pstop" label="Stop after this step" onPress={run('pipeline_stop')} /> : null}
          </Box>
        ) : null}
        {watchLine}
        {s.clips.length ? (
          <Box flexDirection="column">
            {s.clips.slice(0, 8).map(c => (
              <Button
                key={`clip-${c.name}`}
                plain
                label={`${c.name === s.current ? (s.isPlaying ? '▶ ' : '❚❚ ') : '   '}${c.name}  ${c.duration}s${c.inPlace ? ' · in place' : ''}`}
                onPress={run('play', { clip: c.name })}
              />
            ))}
            {s.speed !== 1 ? <Text dimColor>Speed {s.speed}×</Text> : null}
          </Box>
        ) : null}
        {s.fx && s.fx.layers ? <Text dimColor>Skill effect: {plural(s.fx.layers, 'layer')}{s.fx.isPlaying ? ' · playing' : ''}</Text> : null}
        {s.busy ? <Progress label={s.busy} /> : null}
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          <Button key="shot" label="Screenshot" onPress={run('screenshot')} />
          <Button key="glb" label="Export GLB" onPress={run('export', { format: 'glb' })} />
          <Button key="fbx" label="Export FBX" onPress={run('export', { format: 'fbx' })} />
          <Button key="turn" label="Turntable" onPress={run('turntable', { seconds: 6 })} />
          <Button key="fx" label="Effects" onPress={run('step', { tab: 'fx' })} />
          <Button key="tbw" label={s.toolbox === 'window' ? 'Dock toolbox' : 'Toolbox window'} onPress={run('toolbox', { mode: s.toolbox === 'window' ? 'dock' : 'window' })} />
        </Box>
        {s.setup ? <Progress label={s.setup} /> : s.engine ? <Text dimColor>Engine: {s.engine}</Text> : null}
        {askToggle}
        {s.exports.length ? (
          <Box flexDirection="column">
            <Text dimColor>Saved files</Text>
            {s.exports.map(f => (
              <Box key={`f-${f.path}`}>
                <Text dimColor>
                  {f.name} · {mb(f.size)}
                </Text>
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
    )
  })
}

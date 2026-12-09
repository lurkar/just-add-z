import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'just-add-z',
  component: 'Pane',
  requestId: 'just-add-z',
  props: {
    title: 'Just Add Z',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const CODEX = "& 'C:/game/tools/agents/codex-task.ps1' -Ticket 'C:/game/.agents/tickets/040-knight-views.md' -Images 'C:/game/art/knight.png'"
const LATER = Date.now() + 60_000

// Stands in for the engine and the studio: a game folder with two new pictures, a saved Tripo key
// (and, with free: true, the free engines set up on this PC).
function world(
  on: (event: string, hook: (...a: any[]) => unknown) => unknown,
  opts: { ticket: string; answer?: (labels: string[]) => string; names?: string[]; free?: boolean },
): { asked: string[] } {
  const seen = { asked: [] as string[] }
  const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: 'C:/game' }))
  on('process.hookEnv', () => ({ value: { USERPROFILE: 'C:/Users/t' } }))
  on('store.get', () => ({ value: null }))
  on('fs.read', () => ({ value: opts.ticket }))
  on('fs.list', (_: unknown, e: { path: string }) => {
    const path = e.path.split('\\').join('/')
    if (path.endsWith('C:/game')) return { value: [{ name: 'art', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }, { name: 'node_modules', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    if (path.endsWith('C:/game/art'))
      return {
        value: [
          { name: 'knight.png', kind: 'file', size: 90000, mtimeMs: 1000, isLink: false },
          ...(opts.names ?? ['knight-back.png', 'knight-left.png']).map(name => ({ name, kind: 'file', size: 90000, mtimeMs: LATER, isLink: false })),
          { name: 'tiny.png', kind: 'file', size: 300, mtimeMs: LATER, isLink: false },
        ],
      }
    if (path.endsWith('C:/game/node_modules')) throw new Error('should not be walked')
    return { value: [] }
  })
  on('http.fetch', (_: unknown, e: { url: string }) => {
    if (e.url.endsWith('/api/health')) return json({ ok: true, windows: 1 })
    if (e.url.endsWith('/api/engine/status'))
      return json({
        tripo: { key: true, prices: { generate: 0.3, rig: 0.25, animation: 0.1 } },
        local: opts.free ? { pixal3d: { installed: true }, skintokens: { installed: true } } : { pixal3d: { installed: false } },
      })
    return json({ state: {} })
  })
  on('tool.call', (_: unknown, e: { tool: string; questions?: { question: string; options: { label: string }[] }[] }) => {
    const q = e.tool === 'AskUserQuestion' && e.questions ? e.questions[0] : undefined
    if (q) {
      seen.asked.push(q.question)
      const labels = q.options.map(o => o.label)
      return { result: { questions: e.questions, answers: { [q.question]: opts.answer ? opts.answer(labels) : (labels[0] ?? '') } } }
    }
    return { result: 'codex exit=0 seconds=90', text: 'codex exit=0 seconds=90' }
  })
  return seen
}

test('with the studio closed, the pane offers to open it, on every surface', async $ => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const line = await ui.find({ type: 'Text', text: /Closed\./ })
    expect(line?.text).toContain('Closed.')
    await ui.unmount()
  }
})

// The 3D window draws a picture of the model and names it in its state (`thumb`): the pane fetches each
// drawing once and shows it where vector pictures are drawn, and the terminal keeps its words.
test('the pane shows a picture of the model, fetched once per drawing, and none in the terminal', async ($, on) => {
  const clock = mock.clock(on)
  const fetched: string[] = []
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><path fill="#abcdef" d="M0 0h1v1h-1z"/></svg>'
  const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('http.fetch', (_, e) => {
    const path = e.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? ''
    fetched.push(path)
    if (path === '/api/health') return json({ ok: true, windows: 1 })
    if (path === '/api/preview') return json({ id: 'p1', svg: SVG })
    return json({ state: { model: { name: 'warden v2', tris: 199976, bones: 52, textureMax: 2048 }, clips: [], thumb: 'p1' } })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const pic = await desk.find({ type: 'Svg' })
  expect(pic?.props.source).toBe(SVG)
  expect(String(pic?.props.alt)).toContain('warden v2')
  await desk.unmount()
  await clock.advance(6000)
  expect(fetched.filter(p => p === '/api/preview').length).toBe(1)
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  expect((await term.find({ type: 'Text', text: /warden v2/ }))?.text).toContain('warden v2')
  await term.unmount()
})

// A mod's web call lasts 30 s at most: a long command (a motion, a model) answers "still running" and
// the tool checks back until the studio has the result.
test('a long command answers "still running" and the tool checks back until it is done', async ($, on) => {
  const clock = mock.clock(on)
  const calls: { path: string; body: string }[] = []
  const json = (o: unknown, status = 200) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(o) } })
  let checks = 0
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', (_, e) => {
    const path = e.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? ''
    calls.push({ path, body: typeof e.init?.body === 'string' ? e.init.body : '' })
    if (path === '/api/health') return json({ ok: true, windows: 1 })
    if (path === '/api/show-window') return json({ ok: true, supported: true, shown: 1 })
    if (path === '/api/command') return json({ ok: null, pending: 'j1' }, 202)
    if (path === '/api/command-result') return ++checks < 3 ? json({ ok: null, pending: 'j1' }, 202) : json({ ok: true, result: { clip: 'patrol walk' } })
    return json({ state: {} })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'mcp__just-add-z__studio', cmd: 'motion', args: { text: 'a patrol walk' } } as never)
  expect(String(ran.result ?? ran.deny ?? '')).toContain('patrol walk')
  expect(calls.filter(c => c.path === '/api/command-result').length).toBe(3)
  expect(calls.find(c => c.path === '/api/command')?.body).toContain('"hold":20')
  await clock.settle() // the pane's look after the command
})

// A check nobody looks at proves nothing: the answer of a motion check says to read its picture.
test('a motion check answers with its picture and says to read it', async ($, on) => {
  const clock = mock.clock(on)
  const json = (o: unknown, status = 200) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', (_, e) => {
    const path = e.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? ''
    if (path === '/api/health') return json({ ok: true, windows: 1 })
    if (path === '/api/show-window') return json({ ok: true, supported: true, shown: 1 })
    if (path === '/api/command') return json({ ok: true, result: { summary: '1 of 1 to fix: Walk.', clips: [{ clip: 'Walk', verdict: 'fix', picture: 'C:/exports/work/Cubi Walk check.png' }] } })
    return json({ state: {} })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'mcp__just-add-z__studio', cmd: 'motion_check', args: {} } as never)
  const text = String(ran.result ?? ran.deny ?? '')
  expect(text).toContain('to fix: Walk')
  expect(text).toContain('Read each picture file')
  await clock.settle() // the pane's look after the command
})

// A session that loaded the mod while running may not list the mod's skill: the note names its file.
test("the note in Claude's prompt names the motion check and the skill's file", async ($, on) => {
  const clock = mock.clock(on)
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: 'C:/mods/just-add-z' } }))
  on('prompt.compose', () => ({ sections: [] }))
  // The path arrives with this computer's own separators: read it with either.
  on('fs.exists', (_, e) => ({ value: e.path.replace(/[^A-Za-z0-9.:-]+/g, '/').endsWith('C:/mods/just-add-z/skills/check-work/SKILL.md') }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['desktop'], tools: [], outputStyle: null, traits: [] })
  const note = composed.sections.find(s => s.id === 'just-add-z:guide')
  expect(note?.text).toContain('motion_check')
  expect(note?.text).toContain('read it at C:/mods/just-add-z/skills/check-work/SKILL.md')
  await clock.settle()
})

test('the studio tool refuses an unknown command', async ($, on) => {
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.run', () => ({ result: 'engine' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'mcp__just-add-z__studio', cmd: 'explode' } as never)
  expect(String(ran.deny ?? ran.text ?? '')).toContain('Unknown command')
})

test('a shell call that is not Codex passes through untouched', async ($, on) => {
  const seen = world(on as never, { ticket: 'Make 3D views' })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: "Select-String -Path x.md -Pattern 'codex-task.ps1 -Ticket'" } as never)
  expect(seen.asked.length).toBe(0)
  expect(ran.context).toBeUndefined()
})

test('a Codex job that made pictures for 3D asks, and a yes hands Claude the pictures', async ($, on) => {
  const seen = world(on as never, { ticket: 'Each goes into a 3D generator that takes four views of one figure.' })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: CODEX } as never)
  expect(seen.asked.length).toBe(1)
  expect(seen.asked[0]).toContain('2 new pictures')
  expect(seen.asked[0]).toContain('about 1 model')
  const note = (ran.context ?? []).join('\n')
  expect(note).toContain('C:/game/art/knight-back.png')
  expect(note).toContain('C:/game/art/knight-left.png')
  expect(note).toContain('C:/game/art/knight.png')
  expect(note).toContain('approved: true')
  expect(note).toContain('"animate":["idle","walk","run","slash"]')
  expect(note).not.toContain('tiny.png')
})

test('with the free engines set up, the question offers them at no cost and the note asks for no approval', async ($, on) => {
  const seen = world(on as never, { ticket: 'Four views of the knight for 3D.', free: true })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: CODEX } as never)
  expect(seen.asked.length).toBe(1)
  expect(seen.asked[0]).toContain('free on this PC')
  const note = (ran.context ?? []).join('\n')
  expect(note).toContain('engine: "pixal3d"')
  expect(note).toContain('rig_engine: "skintokens"')
  expect(note).not.toContain('approved: true')
})

test('effect sheets from Codex are offered for the Effects tab, not as models', async ($, on) => {
  const seen = world(on as never, { ticket: 'Paint a fire burst flipbook for the mage skill.', names: ['fire-burst-4x4.png'] })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: CODEX.replace('knight-views', 'fire-fx') } as never)
  expect(seen.asked.length).toBe(1)
  expect(seen.asked[0]).toContain('Effects tab')
  const note = (ran.context ?? []).join('\n')
  expect(note).toContain('C:/game/art/fire-burst-4x4.png')
  expect(note).toContain('fx_import')
  expect(note).not.toContain('pipeline')
})

test('the pane switch turns the question after Codex jobs off and back on', async ($, on) => {
  const stored: Record<string, unknown> = {}
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', (_, e) => ({ value: stored[e.key] ?? null }))
  on('store.set', (_, e) => {
    stored[e.key] = e.value
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(String((await ui.find({ key: 'codex' }))?.props.label ?? '')).toContain(': on')
  await ui.press({ key: 'codex' })
  expect(stored.codexWatch).toBe('off')
  expect(String((await ui.find({ key: 'codex' }))?.props.label ?? '')).toContain(': off')
  await ui.press({ key: 'codex' })
  expect(stored.codexWatch).toBe('on')
  await ui.unmount()
})

test('"Not now" starts nothing', async ($, on) => {
  const seen = world(on as never, { ticket: 'Four views for Tripo.', answer: labels => labels[2] ?? 'Not now' })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: CODEX } as never)
  expect(seen.asked.length).toBe(1)
  expect(ran.context).toBeUndefined()
})

test('a Codex job that is not about 3D is not offered', async ($, on) => {
  const seen = world(on as never, { ticket: 'Paint six skill icons, 256 px.', names: ['icon-fire.png', 'icon-frost.png'] })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call({ tool: 'PowerShell', command: CODEX.replace('knight-views', 'icons') } as never)
  expect(seen.asked.length).toBe(0)
  expect(ran.context).toBeUndefined()
})

test('/3d opens a closed window by waiting on the server, not on a timer', async ($, on) => {
  const seen = { opened: false, waited: 0, slept: 0 }
  const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.sleep', () => {
    seen.slept += 1
    return { value: undefined }
  })
  on('http.fetch', (_, e) => {
    if (e.url.endsWith('/api/open-window')) return json({ ok: true })
    if (e.url.includes('/api/wait-window')) {
      seen.waited += 1
      seen.opened = true
      return json({ ok: true, windows: 1 })
    }
    if (e.url.endsWith('/api/health')) return json({ ok: true, windows: seen.opened ? 1 : 0 })
    return json({ state: {} })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(String(ran.text ?? '')).toContain('Just Add Z is open')
  expect(seen.waited).toBe(1)
  expect(seen.slept).toBe(0)
})

// A studio that is not running is started with Python: python3 on a Mac or Linux, python (then the py
// launcher) on Windows. With no Python, the answer says how to get one on that system.
function closedStudio(
  on: Parameters<Parameters<typeof test>[1]>[1],
  opts: { platform: string; run: (argv: readonly string[]) => { exitCode: number; stdout: string; stderr: string } },
): { argvs: string[][] } {
  const seen = { argvs: [] as string[][], isUp: false }
  const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { platform: opts.platform } }) as never)
  on('store.get', () => ({ value: 'done' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mods/just-add-z', CLAUDE_PLUGIN_DATA: '/data/just-add-z' } }))
  on('fs.exists', () => ({ value: true }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    seen.argvs.push([...e.argv])
    const r = opts.run(e.argv)
    if (r.exitCode === 0) seen.isUp = true
    return { value: r } as never
  })
  on('http.fetch', (_: unknown, e: { url: string }) => {
    if (!seen.isUp) return { value: { status: 503, ok: false, headers: {}, text: '' } }
    if (e.url.includes('/api/wait-window')) return json({ ok: true, windows: 1 })
    if (e.url.endsWith('/api/health')) return json({ ok: true, windows: 0 })
    return json({ state: {} })
  })
  return seen
}

test('on a Mac /3d starts the studio with python3', async ($, on) => {
  const seen = closedStudio(on, { platform: 'macos', run: () => ({ exitCode: 0, stdout: 'Just Add Z started', stderr: '' }) })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.argvs.length).toBe(1)
  expect(seen.argvs[0]?.[0]).toBe('python3')
  expect(seen.argvs[0]).toContain('--detach')
  expect(seen.argvs[0]).toContain('/data/just-add-z')
  expect(String(ran.text ?? '')).toContain('Just Add Z is open')
})

test('on Windows /3d still starts the studio with python', async ($, on) => {
  const seen = closedStudio(on, { platform: 'windows', run: () => ({ exitCode: 0, stdout: 'Just Add Z started', stderr: '' }) })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.argvs.map(a => a[0])).toEqual(['python'])
})

test('a Mac without Python is told how to get it there', async ($, on) => {
  const seen = closedStudio(on, {
    platform: 'macos',
    run: argv => {
      if (argv[0] === 'python3') return { exitCode: 1, stdout: '', stderr: 'xcode-select: note: No developer tools were found, requesting install.' }
      throw new Error('spawn python ENOENT')
    },
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.argvs.map(a => a[0])).toEqual(['python3', 'python'])
  const text = String(ran.text ?? '')
  expect(text).toContain('Python could not start Just Add Z')
  expect(text).toContain('xcode-select --install')
  expect(text).toContain('No developer tools were found') // what python3 itself said, not the missing python
  expect(text).not.toContain('python.exe')
})

test('a Windows PC without Python is told about the PATH tick box', async ($, on) => {
  closedStudio(on, { platform: 'windows', run: () => ({ exitCode: 9009, stdout: '', stderr: 'Python was not found; run without arguments to install from the Microsoft Store' }) })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(String(ran.text ?? '')).toContain('"Add python.exe to PATH"')
})

// The studio already open: /3d brings its window to the front, or, when the studio is only in a
// browser tab (the server finds no window of its own), opens one.
for (const shown of [1, 0]) {
  test(`/3d with the studio already open ${shown ? 'brings its window to the front' : 'opens a window for a studio only in a tab'}`, async ($, on) => {
    const calls: string[] = []
    const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
    on('command.register', () => ({ value: { command: '3d' } }))
    on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('http.fetch', (_, e) => {
      const path = e.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? ''
      calls.push(path)
      if (path === '/api/health') return json({ ok: true, windows: 1 })
      if (path === '/api/show-window') return json({ ok: true, supported: true, shown })
      if (path === '/api/open-window') return json({ ok: true })
      return json({ state: {} })
    })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ran = await $.command.run({ command: '3d', args: '' } as never)
    expect(calls).toContain('/api/show-window')
    if (shown) {
      expect(String(ran.text ?? '')).toContain('now in front')
      expect(calls).not.toContain('/api/open-window')
    } else {
      expect(String(ran.text ?? '')).toContain('Just Add Z is open in its own window')
      expect(calls).toContain('/api/open-window')
    }
  })
}

// ---------- First run ----------
// Stands in for a new person's PC: no engines yet, no Tripo key, Codex used before, a game folder open.
function newcomer(
  on: (event: string, hook: (...a: any[]) => unknown) => unknown,
  opts: { setup?: string; dismiss?: boolean; noCard?: boolean; otherCard?: { name: string; kind: string; note: string }; amd?: boolean; connector?: boolean; answers: Record<string, (labels: string[]) => string> },
): { asked: { header: string; question: string; labels: string[] }[]; posts: { path: string; body: string }[]; stored: Record<string, unknown> } {
  const seen = { asked: [] as { header: string; question: string; labels: string[] }[], posts: [] as { path: string; body: string }[], stored: {} as Record<string, unknown> }
  const json = (o: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(o) } })
  const PARTS = {
    '3d': { title: '3D models: Pixal3D and TRELLIS.2', gb: 20.8, licence: 'MIT' },
    rig: { title: 'Auto-rig: SkinTokens', gb: 8.7, licence: 'MIT' },
    video: { title: 'Effects video: Wan 2.2 5B', gb: 18.1, licence: 'Apache-2.0' },
    pictures: { title: 'Picture maker: FLUX.2 klein 4B', gb: 16.1, licence: 'Apache-2.0' },
    motion: { title: 'Motions from words: NVIDIA Kimodo', gb: 20.5, licence: 'NVIDIA Open Model License' },
  }
  // What the server offers on an AMD card with Vulkan (studio/vulkan.py).
  const AMD_PARTS = {
    '3d': { title: '3D models: TRELLIS.2 on trellis.cpp (Vulkan)', gb: 16.4, licence: 'MIT', makes: ['trellis'] },
    pixal3d: { title: 'Pixal3D for trellis.cpp', gb: 11, licence: 'MIT', makes: ['pixal3d'] },
    pictures: { title: 'Picture maker: FLUX.2 klein 4B on stable-diffusion.cpp (Vulkan)', gb: 5.3, licence: 'Apache-2.0', makes: ['pictures'] },
  }
  const none = { installed: false }
  mock.clock(on as never)
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: 'C:/game' }))
  // Tripo's connector is connected when the session has its tools.
  on('tool.list', () => ({ value: opts.connector ? [{ name: 'mcp__tripo__tripo_text_to_model', description: 'A model from words.', mcp: true }] : [] }))
  on('process.hookEnv', () => ({ value: { USERPROFILE: 'C:/Users/t' } }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: e.path.split('\\').join('/').endsWith('C:/Users/t/.codex') }))
  on('store.get', (_: unknown, e: { key: string }) => ({ value: e.key === 'setup' ? (seen.stored.setup ?? opts.setup ?? null) : (seen.stored[e.key] ?? null) }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => {
    seen.stored[e.key] = e.value
    return { value: undefined }
  })
  on('http.fetch', (_: unknown, e: { url: string; init?: { method?: string; body?: unknown } }) => {
    const path = e.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? ''
    if (e.init?.method === 'POST') seen.posts.push({ path, body: typeof e.init.body === 'string' ? e.init.body : '' })
    if (path === '/api/health') return json({ ok: true, windows: 1 })
    if (path === '/api/show-window') return json({ ok: true, supported: true, shown: 1 })
    if (path === '/api/engine/status')
      return json({
        tripo: { key: false, prices: { generate: 0.3, rig: 0.25, animation: 0.1 } },
        local: { dir: 'C:\\3DStudio', parts: opts.amd ? AMD_PARTS : PARTS, comfy_gb: opts.amd ? 0 : 2.1, comfy: opts.amd ? null : none, vulkan: opts.amd ? { card: { name: 'AMD Radeon RX 6600', mb: 8176 }, unavailable: {} } : null, pixal3d: none, views: none, trellis: none, video: none, pictures: none, skintokens: none, kimodo: none, llama: none, setup: null, gpu: opts.noCard || opts.otherCard ? null : { name: 'Test card', mb: 24564 }, other_card: opts.otherCard ? { name: opts.otherCard.name, kind: opts.otherCard.kind } : null, gpu_note: opts.otherCard?.note ?? null },
      })
    if (path === '/api/settings') return json({ ok: true, copy_to: '' })
    if (path === '/api/engine/setup') return json({ ok: true, started: [], dir: 'C:\\3DStudio' })
    if (path === '/api/engine/trellis-dir') return json({ ok: true, trellis: true })
    return json({ state: {} })
  })
  on('tool.call', (_: unknown, e: { tool: string; questions?: { question: string; header?: string; options: { label: string }[] }[] }) => {
    const q = e.tool === 'AskUserQuestion' && e.questions ? e.questions[0] : undefined
    if (!q) return { result: '' }
    const labels = q.options.map(o => o.label)
    const header = q.header ?? ''
    seen.asked.push({ header, question: q.question, labels })
    if (opts.dismiss) return { deny: 'The person closed the question.' }
    const pick = opts.answers[header]
    return { result: { questions: e.questions, answers: { [q.question]: pick ? pick(labels) : (labels[0] ?? '') } } }
  })
  return seen
}

test('a first /3d asks the setup questions, downloads only after a yes, then opens the studio', async ($, on) => {
  const seen = newcomer(on as never, {
    answers: {
      Engines: labels => labels.filter(l => l.startsWith('Models and bones')).join(', '),
      Download: () => 'Download now',
      Tripo: () => 'No, free engines only',
      Exports: labels => labels[1] ?? '',
      Codex: () => 'No',
    },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.asked.map(a => a.header)).toEqual(['Engines', 'Download', 'Tripo', 'Exports', 'Codex'])
  expect(seen.asked[0]?.question).toContain('Welcome to Just Add Z')
  expect(seen.asked[0]?.question).toContain("run on this PC's NVIDIA graphics card (Test card, 24 GB)")
  expect(seen.asked[0]?.question).toContain('Pixal3D and TRELLIS.2 turn pictures into 3D models')
  expect(seen.asked[1]?.question).not.toContain('Welcome') // said once
  expect(seen.asked[0]?.labels).toContain('Models and bones · 29.5 GB')
  const download = seen.asked[1]?.question ?? ''
  expect(download).toContain('31.6 GB') // 20.8 + 8.7 + ComfyUI 2.1
  expect(download).toContain('GPL-3.0')
  expect(download).toContain('MIT')
  const setup = seen.posts.find(p => p.path === '/api/engine/setup')
  expect(JSON.parse(setup?.body ?? '{}').parts).toEqual(['3d', 'rig'])
  expect(JSON.parse(seen.posts.find(p => p.path === '/api/settings')?.body ?? '{}').copy_to).toBe('C:/game')
  expect(seen.stored.setup).toBe('done')
  expect(seen.stored.codexWatch).toBe('off')
  expect(String(ran.text ?? '')).toContain('Downloading 31.6 GB')
  expect(String(ran.text ?? '')).toContain('now in front')
  expect(String(ran.text ?? '')).toContain("show Cubi's animations")
})

test('"Not now" to the download starts nothing, and the Tripo key is never asked for in chat', async ($, on) => {
  const seen = newcomer(on as never, {
    answers: {
      Engines: labels => labels.join(', '),
      Download: () => 'Not now',
      Tripo: labels => labels.find(l => l.includes('API key')) ?? '',
      Exports: () => 'No copies',
      Codex: () => 'Yes, ask me',
    },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
  expect(seen.asked.find(a => a.header === 'Tripo')?.question).toContain("studio's Model tab, never into the chat")
  expect(String(ran.text ?? '')).toContain("paste your key in the studio's Model tab")
  expect(seen.stored.codexWatch).toBe('on')
})

test('once set up, /3d asks nothing, and /3d setup asks again', async ($, on) => {
  const seen = newcomer(on as never, { setup: 'done', answers: { Engines: () => 'none' } })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.asked.length).toBe(0)
  await $.command.run({ command: '3d', args: 'setup' } as never)
  expect(seen.asked[0]?.header).toBe('Engines')
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
})

test('a dismissed question skips the rest and says how to see them again', async ($, on) => {
  const seen = newcomer(on as never, { dismiss: true, answers: {} })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
  expect(String(ran.text ?? '')).toContain('/3d setup')
})

test('with no NVIDIA card found, the engines question says so before any download', async ($, on) => {
  const seen = newcomer(on as never, { noCard: true, answers: { Engines: () => 'none', Tripo: () => 'No, free engines only', Exports: () => 'No copies', Codex: () => 'No' } })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: '3d', args: '' } as never)
  const engines = seen.asked.find(a => a.header === 'Engines')?.question ?? ''
  expect(engines).toContain('none was found on this PC')
  expect(engines).toContain('Tripo')
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
})

test('on a Mac the engine downloads are not offered, and the Tripo question says why', async ($, on) => {
  const note = 'This is a Mac (Apple M2). The free engines only run on a Windows PC with an NVIDIA graphics card, so they will not run on it.'
  const seen = newcomer(on as never, { otherCard: { name: 'Apple M2', kind: 'mac', note }, answers: { Tripo: () => 'No, not now', Exports: () => 'No copies', Codex: () => 'No' } })
  await $.session.start({ cwd: '/Users/t/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.asked.map(a => a.header)).toEqual(['Tripo', 'Exports', 'Codex'])
  const tripo = seen.asked[0]
  expect(tripo?.question).toContain(note)
  expect(tripo?.question).toContain('not offering those downloads')
  expect(tripo?.question).toContain('The studio itself works here')
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
  expect(String(ran.text ?? '')).toContain('This is a Mac (Apple M2)')
  expect(seen.stored.setup).toBe('done')
})

test('on a PC with an AMD card the engine downloads are not offered, and the Tripo question says why', async ($, on) => {
  const note = 'This PC has an AMD graphics card (AMD Radeon RX 7800 XT). The free engines only run on NVIDIA cards, so they will not run on it.'
  const seen = newcomer(on as never, { otherCard: { name: 'AMD Radeon RX 7800 XT', kind: 'amd', note }, answers: { Tripo: () => 'No, not now', Exports: () => 'No copies', Codex: () => 'No' } })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(seen.asked.map(a => a.header)).toEqual(['Tripo', 'Exports', 'Codex'])
  const tripo = seen.asked[0]
  expect(tripo?.question).toContain('Welcome to Just Add Z')
  expect(tripo?.question).toContain(note)
  expect(tripo?.question).toContain('not offering those downloads')
  expect(tripo?.question).toContain('works on any graphics card')
  expect(tripo?.labels).toEqual(['No, not now', 'Yes, the connector', 'Yes, my API key'])
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
  expect(String(ran.text ?? '')).toContain('AMD graphics card (AMD Radeon RX 7800 XT)')
  expect(seen.stored.setup).toBe('done')
})

test('an NVIDIA card whose driver does not answer still gets the engines question, with what to install', async ($, on) => {
  const note = 'Windows shows an NVIDIA graphics card in this PC (NVIDIA GeForce RTX 4070), but its driver does not answer. The free engines need that driver: install it from nvidia.com/drivers and restart the PC.'
  const seen = newcomer(on as never, { otherCard: { name: 'NVIDIA GeForce RTX 4070', kind: 'driver', note }, answers: { Engines: () => 'none', Tripo: () => 'No, free engines only', Exports: () => 'No copies', Codex: () => 'No' } })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: '3d', args: '' } as never)
  const engines = seen.asked.find(a => a.header === 'Engines')?.question ?? ''
  expect(engines).toContain('nvidia.com/drivers')
  expect(seen.asked.find(a => a.header === 'Tripo')?.labels[0]).toBe('No, free engines only')
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
})

test("choosing Tripo's connector answers with the two commands from Tripo's guide, and no key is asked for", async ($, on) => {
  const seen = newcomer(on as never, {
    answers: { Engines: () => 'none', Tripo: labels => labels.find(l => l.includes('connector')) ?? '', Exports: () => 'No copies', Codex: () => 'No' },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  const tripo = seen.asked.find(a => a.header === 'Tripo')
  expect(tripo?.labels).toEqual(['No, free engines only', 'Yes, the connector', 'Yes, my API key'])
  expect(tripo?.question).toContain('Tripo Studio account')
  expect(String(ran.text ?? '')).toContain('claude mcp add --transport http --scope user tripo https://msapi.tripo3d.ai/mcp')
  expect(String(ran.text ?? '')).toContain('claude mcp login tripo')
  expect(seen.posts.some(p => p.path === '/api/command' && p.body.includes('set_engine'))).toBe(false)
})

test("with Tripo's connector already connected, the question says so and only offers a key as an extra", async ($, on) => {
  const seen = newcomer(on as never, {
    connector: true,
    answers: { Engines: () => 'none', Tripo: labels => labels[0] ?? '', Exports: () => 'No copies', Codex: () => 'No' },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  const tripo = seen.asked.find(a => a.header === 'Tripo')
  expect(tripo?.question).toContain('already connected')
  expect(tripo?.labels).toEqual(['No, the connector is enough', 'Yes, add a key too'])
  expect(String(ran.text ?? '')).toContain('I use its connector')
  expect(String(ran.text ?? '')).not.toContain('claude mcp add')
})

// Claude may use the studio before the person ever typed /3d: the first answer says the questions wait.
test("the studio tool's first answer says so when the setup questions were not answered, once", async ($, on) => {
  const clock = mock.clock(on)
  const json = (o: unknown, status = 200) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(o) } })
  on('command.register', () => ({ value: { command: '3d' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__just-add-z__studio' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('store.get', () => ({ value: null }))
  on('http.fetch', (_, e) => {
    const path = e.url.replace(/^https?:[/][/][^/]+/, '').split('?')[0] ?? ''
    if (path === '/api/health') return json({ ok: true, windows: 1 })
    if (path === '/api/command') return json({ ok: true, result: { ok: true } })
    return json({ state: {} })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const first = await $.tool.call({ tool: 'mcp__just-add-z__studio', cmd: 'pause', args: {} } as never)
  expect(String(first.result ?? first.deny ?? '')).toContain('First use on this PC')
  expect(String(first.result ?? first.deny ?? '')).toContain('/3d setup')
  const second = await $.tool.call({ tool: 'mcp__just-add-z__studio', cmd: 'resume', args: {} } as never)
  expect(String(second.result ?? second.deny ?? '')).not.toContain('First use on this PC')
  await clock.settle()
})

test('on an AMD card with Vulkan the engines question offers the Vulkan engines, and Pixal3D brings the 3D models with it', async ($, on) => {
  const seen = newcomer(on as never, {
    amd: true,
    otherCard: { name: 'AMD Radeon RX 6600', kind: 'amd', note: 'This PC has an AMD graphics card (AMD Radeon RX 6600). The free 3D model and picture engines run on it through Vulkan.' },
    answers: { Engines: labels => labels.filter(l => l.startsWith('Pixal3D')).join(', '), Download: () => 'Download now', Tripo: () => 'No, free engines only', Exports: () => 'No copies', Codex: () => 'No' },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: '3d', args: '' } as never)
  const engines = seen.asked.find(a => a.header === 'Engines')
  expect(engines?.question).toContain('AMD graphics card (AMD Radeon RX 6600, 8 GB) through Vulkan')
  expect(engines?.question).toContain('Mixamo')
  expect(engines?.labels).toEqual(['3D models · 16.4 GB', 'Pixal3D (experimental on AMD) · 11 GB', 'Pictures from words · 5.3 GB'])
  const download = seen.asked.find(a => a.header === 'Download')?.question ?? ''
  expect(download).toContain('27.4 GB') // 16.4 + 11, and no ComfyUI
  expect(download).not.toContain('ComfyUI')
  expect(JSON.parse(seen.posts.find(p => p.path === '/api/engine/setup')?.body ?? '{}').parts).toEqual(['3d', 'pixal3d'])
})

test('on an AMD card a trellis.cpp folder typed under Other is used in place, with no download', async ($, on) => {
  const seen = newcomer(on as never, {
    amd: true,
    answers: { Engines: () => 'C:\\tools\\trellis_cpp', Tripo: () => 'No, free engines only', Exports: () => 'No copies', Codex: () => 'No' },
  })
  await $.session.start({ cwd: 'C:/game', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: '3d', args: '' } as never)
  expect(JSON.parse(seen.posts.find(p => p.path === '/api/engine/trellis-dir')?.body ?? '{}').dir).toBe('C:\\tools\\trellis_cpp')
  expect(seen.posts.some(p => p.path === '/api/engine/setup')).toBe(false)
  expect(String(ran.text ?? '')).toContain('uses the trellis.cpp in C:\\tools\\trellis_cpp')
})

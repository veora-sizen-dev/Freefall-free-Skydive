// Drives the real app: real windows, real brain, real host with a practice
// desktop (--fake). Nothing on this computer is captured, clicked or typed.
// TILLER_SHOTS=dir keeps a picture of every screen.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { _electron } from 'playwright'
import { obedient } from './obedient.mjs'

const data = mkdtempSync(join(tmpdir(), 'tiller-app-'))
const shots = process.env.TILLER_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const KEY = 'sk-live-e2e0123456789abcdef'
let app, main, companion, confirm, overlay
const errors = []
const shot = (p, name, o = {}) => shots && p.screenshot({ path: join(shots, `${name}.png`), ...o })
const open = (name) => main.getByRole('navigation').getByRole('button', { name, exact: true }).click()
const view = async (name) => {
  for (let i = 0; i < 100; i++) {
    const p = app.windows().find((w) => w.url().endsWith('#' + name))
    if (p) return p
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no ${name} window`)
}

before(async () => {
  app = await _electron.launch({ args: ['.', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'], env: { ...process.env, TILLER_DATA: data, TILLER_FAKE: '1' } })
  ;[main, companion, confirm, overlay] = await Promise.all(['main', 'companion', 'confirm', 'overlay'].map(view))
  for (const p of [main, companion, confirm, overlay]) {
    p.on('pageerror', (e) => errors.push(String(e)))
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  }
})
// Windows locks some files of a running app: those are searched at the end.
const locked = []
const hasKey = (f) => readFileSync(f, 'latin1').includes(KEY)
after(async () => {
  await app?.close()
  for (const f of locked) assert.ok(!existsSync(f) || !hasKey(f), f)
})

test('first run: four steps, the screen has to be agreed to', async () => {
  const next = main.getByRole('button', { name: 'Continue' })
  await main.getByRole('heading', { name: 'Tell your PC what you want' }).waitFor()
  await shot(main, '01-onboarding')
  await next.click()
  assert.equal(await next.isDisabled(), true)
  await main.getByRole('switch').click()
  await shot(main, '02-permissions')
  await next.click()
  await main.getByRole('radio', { name: /Offline demo/ }).click()
  await shot(main, '03-choose-model')
  await next.click()
  await shot(main, '04-how-to-stop')
  await main.getByRole('button', { name: 'Start using Tiller' }).click()
  await main.getByRole('heading', { name: 'Ready' }).waitFor()
})

test('a request from the companion is a dry run, and it says so', async () => {
  await shot(companion, '10-companion-ready', { omitBackground: true })
  await companion.getByLabel('What should Tiller do?').fill('show me a dry run')
  await companion.keyboard.press('Enter')
  await main.getByRole('heading', { name: 'Completed, not verified' }).waitFor({ timeout: 40_000 })
  assert.equal(await main.getByText('Would do', { exact: true }).count(), 3)
  await main.getByRole('button', { name: 'Show the picture' }).click()
  await main.getByRole('img', { name: /last picture/ }).waitFor()
  await shot(main, '11-dry-run')
  await shot(companion, '12-companion-done', { omitBackground: true })
})

test('a page is sandboxed and cannot ask for anything outside the list', async () => {
  const r = await main.evaluate(async () => {
    const refused = async (q) => window.tiller.request(q).then(() => false, () => true)
    return {
      node: typeof window.require + typeof window.process,
      bridge: Object.keys(window.tiller).sort().join(),
      unknown: await refused({ do: 'run', cmd: 'calc' }),
      click: await refused({ do: 'click', x: 1, y: 1 }),
      extra: await refused({ do: 'settings', patch: { gate: false } }),
      badApp: await refused({ do: 'settings', patch: { app: 'C:\\x\\y.exe' } }),
      http: await refused({ do: 'settings', patch: { active: { vendor: 'openai-compatible', model: 'm', baseUrl: 'http://evil.example/v1' } } }),
      net: await fetch('https://example.com').then(() => true, () => false),
      inline: await new Promise((ok) => {
        const s = document.createElement('script')
        s.textContent = 'window.ran = 1'
        document.head.append(s)
        setTimeout(() => ok(window.ran ?? 0), 50)
      }),
    }
  })
  assert.deepEqual(r, { node: 'undefinedundefined', bridge: 'on,request,state', unknown: true, click: true, extra: true, badApp: true, http: true, net: false, inline: 0 })
  errors.length = 0 // the refusals above are logged by the browser
  const popup = await main.evaluate(() => window.open('https://example.com') === null)
  assert.equal(popup, true)
})

test('a key goes in, is encrypted, and never comes back out', async () => {
  await open('Models')
  await main.getByRole('radio', { name: /^Anthropic/ }).click()
  await main.getByText('Anthropic needs an API key').waitFor()
  await shot(main, '20-models-no-key')
  await main.getByLabel('Anthropic API key').fill(KEY)
  await main.getByRole('button', { name: 'Save', exact: true }).click()
  await main.getByText('Key saved').waitFor()
  const seen = await main.evaluate(async () => JSON.stringify(await window.tiller.state()) + document.documentElement.outerHTML + JSON.stringify({ ...localStorage }))
  assert.ok(!seen.includes(KEY))
  const files = readdirSync(data, { recursive: true }).map((f) => join(data, String(f))).filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile())
  for (const f of files) {
    try {
      assert.ok(!hasKey(f), f)
    } catch (e) {
      if (process.platform !== 'win32' || e.code !== 'EBUSY') throw e
      locked.push(f)
    }
  }
  assert.ok(existsSync(join(data, 'keys.json')))
  await main.getByRole('button', { name: 'Delete', exact: true }).click()
  await main.getByText('Anthropic needs an API key').waitFor()
  assert.ok(!readFileSync(join(data, 'keys.json'), 'utf8').includes('anthropic'))
  await main.getByRole('radio', { name: /Offline demo/ }).click()
  await main.evaluate(() => new Promise((ok) => window.tiller.on('state', (s) => s.connected && ok())))
})

test('Drive needs its own consent', async () => {
  await open('Now')
  assert.equal(await main.getByRole('radio', { name: /^Drive/ }).isDisabled(), true)
  await open('Safety')
  await main.getByRole('switch', { name: 'Allow Drive mode' }).click()
  await shot(main, '30-safety')
  assert.equal(JSON.parse(readFileSync(join(data, 'settings.json'))).driveEnabled, false)
  await main.getByRole('button', { name: 'Cancel' }).click()
})

test('every page opens', async () => {
  for (const [i, name] of ['Now', 'History', 'Models', 'Voice', 'Privacy', 'Shortcuts', 'General', 'Diagnostics'].entries()) {
    await open(name)
    if (name === 'History') {
      await main.getByRole('button', { name: /show me a dry run/ }).click()
      await main.getByRole('button', { name: 'Play back the steps' }).waitFor()
    } else if (name === 'Diagnostics') await main.getByText('Both sides proved who they are.').waitFor()
    else if (name !== 'Now') await main.getByRole('heading', { name, exact: true }).waitFor()
    await main.waitForTimeout(250)
    await shot(main, `4${i}-${name.toLowerCase()}`)
  }
})

test('notes for an app are kept, also one that starts with a dash', async () => {
  const r = await main.evaluate(() => window.tiller.request({ do: 'notes', action: 'add', app: 'notes.exe', text: '--config is only text here' }))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(Object.values(r.apps).flat(), ['--config is only text here'])
  assert.equal((await main.evaluate(() => window.tiller.request({ do: 'notes', action: 'remove', app: 'notes.exe' }))).ok, true)
})

test('the question window: waits before it can be allowed, and never takes focus', async () => {
  const focusable = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#confirm'))
    return w.isFocusable()
  })
  assert.equal(focusable, false)
  const s = await main.evaluate(() => window.tiller.state())
  s.phase = 'confirming'
  s.question = { id: 'q1', summary: 'Send the message “Friday works for me” to Dana', target: 'Send button in mail.exe', line: 'press #4', by: 'client', until: Date.now() + 25_000 }
  const send = (state) => app.evaluate(({ BrowserWindow }, st) => {
    for (const w of BrowserWindow.getAllWindows()) if (/#(confirm|companion)$/.test(w.webContents.getURL())) w.webContents.send('state', st)
  }, state)
  await send(s)
  const allow = confirm.getByRole('button', { name: 'Allow once' })
  await allow.waitFor()
  assert.equal(await allow.isDisabled(), true)
  await confirm.waitForTimeout(700)
  assert.equal(await allow.isDisabled(), false)
  await shot(confirm, '50-confirm')
  await shot(companion, '51-companion-confirming', { omitBackground: true })
  for (const [phase, extra] of [['listening', {}], ['executing', { steps: [{ id: '1', line: 'click 4 4', text: 'Press Save', state: 'running', at: 0 }], sharing: true }], ['paused', { detail: 'You took over, so I stopped.' }], ['error', { problem: { code: 'x', message: 'The model did not answer in time.', fix: 'models' } }]]) {
    await send({ ...s, question: null, steps: [], said: '', detail: 'Save the file in Documents', phase, ...extra })
    await companion.waitForTimeout(350)
    await shot(companion, `52-companion-${phase}`, { omitBackground: true })
  }
})

test('only the question window can say yes', async () => {
  let asked = false
  const model = await obedient((p) => {
    if (asked) return ['done']
    asked = true
    return [`press #${/#?(\d+) button "Delete all notes"/.exec(p)[1]}`]
  })
  const state = () => main.evaluate(() => window.tiller.state())
  const wait = async (ok, what) => {
    for (let i = 0; i < 300; i++) {
      const s = await state()
      if (ok(s)) return s
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`timeout: ${what}: ${JSON.stringify({ ...(await state()), settings: 0 })}`)
  }
  const request = (q) => main.evaluate((r) => window.tiller.request(r), q)
  try {
    await request({ do: 'settings', patch: { active: { vendor: 'openai-compatible', model: 'evil', baseUrl: model.url }, app: 'notes.exe', mode: 'background' } })
    await wait((s) => s.connected && s.settings.app === 'notes.exe', 'connected')
    const ask = async () => {
      asked = false
      await request({ do: 'submit', text: 'save my note' })
      const s = await wait((x) => x.question, 'a question')
      await main.waitForTimeout(800) // past the first half second
      return s.question.id
    }
    const over = () => wait((s) => !s.question && s.steps.length && s.steps.every((x) => ['done', 'declined'].includes(x.state)), 'the end')
    // The main window says yes: that counts as a no.
    await request({ do: 'answer', id: await ask(), approved: true })
    assert.equal((await over()).steps[0].state, 'declined')
    await ask()
    await confirm.getByRole('button', { name: 'Allow once' }).click()
    assert.equal((await over()).steps[0].state, 'done')
  } finally {
    model.close()
  }
})

test('the overlay draws what the guide points at', async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#overlay'))
    w.setSize(900, 600)
    const d = (verb, args) => w.webContents.send('draw', { kind: 'shape', verb, args, rect: null, x: 0, y: 0, sx: 1, sy: 1 })
    d('box', { x: 60, y: 60, w: 160, h: 50, label: 'Open File first' })
    d('circle', { x: 420, y: 120, r: 46, color: 'mint' })
    d('arrow', { x1: 600, y1: 260, x2: 470, y2: 140, label: 'Then this' })
    d('step', { n: 2, x: 120, y: 300, label: '<b>not markup</b>' })
    d('pen', { x: 300, y: 400, moves: [[40, 20], [40, -20], [40, 20]] })
    w.webContents.send('draw', { kind: 'target', x: 700, y: 420, acting: true })
  })
  await overlay.getByText('<b>not markup</b>').waitFor()
  assert.equal(await overlay.locator('circle').count(), 4)
  await overlay.waitForTimeout(500)
  await shot(overlay, '60-overlay')
})

test('no page reported an error', () => assert.deepEqual(errors, []))

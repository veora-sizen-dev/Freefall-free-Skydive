// The whole chain with nothing faked but the desktop and the model: engine,
// native host (--fake), real Python brain, real WebSocket and proofs.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Engine } from '../src/main/engine'
import { History, Log, SettingsStore, Vault } from '../src/main/store'
import type { State } from '../src/shared/types'

const root = resolve(__dirname, '../..')
const exe = process.platform === 'win32' ? '.exe' : ''
const python = process.env.FREEFALL_PYTHON ?? join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
const host = join(root, `clients/target/debug/freefall-windows${exe}`)
const data = mkdtempSync(join(tmpdir(), 'tiller-engine-'))
const KEY = 'sk-live-0123456789abcdefghij'
let e: Engine

const until = (ok: (s: State) => boolean, what: string) =>
  new Promise<State>((yes, no) => {
    const t = setTimeout(() => no(new Error(`timeout: ${what}; state ${JSON.stringify({ ...e.state, settings: 0 })}`)), 40_000)
    const look = () => {
      if (!ok(e.state)) return
      clearTimeout(t)
      e.off('state', look)
      yes(e.state)
    }
    e.on('state', look)
    look()
  })

beforeAll(async () => {
  expect(existsSync(python)).toBe(true)
  const cipher = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s).map((b) => b ^ 1) as Buffer, decryptString: (b: Buffer) => Buffer.from(b.map((x) => x ^ 1)).toString() }
  e = new Engine(
    { python, pythonArgs: ['-m', 'freefall.cli'], host, hostArgs: ['--host', '--fake'], data },
    new SettingsStore(join(data, 'settings.json')),
    new Vault(join(data, 'keys.json'), cipher),
    new History(join(data, 'history.json')),
    new Log(join(data, 'logs')),
    'test',
  )
  await e.start()
  await until((s) => s.connected, 'connected')
})
afterAll(() => e.shutdown())

it('runs the demo as a dry run: every step planned, nothing sent, saved in history', async () => {
  e.submit('show me a dry run')
  const s = await until((x) => x.phase === 'completed', 'completed')
  const acts = s.steps.filter((x) => /^(move|click|type)/.test(x.line))
  expect(acts.map((x) => x.state)).toEqual(['planned', 'planned', 'planned'])
  expect(s.said).toContain('dry run')
  expect(s.verified).toBe(false)
  expect(s.frame?.private).toBe(false)
  const h = e.history.items[0]!
  expect(h).toMatchObject({ title: 'show me a dry run', state: 'done', mode: 'dry-run' })
  expect(JSON.stringify(h)).not.toContain('hello from')
  expect((await e.lastFrame())!.startsWith('/9j/')).toBe(true)
})

it('stop ends the session, nothing resumes, and the next request works', async () => {
  e.submit('show me a dry run')
  await until((s) => s.steps.length > 0, 'a step')
  e.stop()
  await until((s) => s.phase === 'paused', 'paused')
  await until((s) => s.connected, 'ready again')
  expect(e.state.tasks).toHaveLength(0)
  expect(e.history.items[0]!.state).toBe('stopped')
  e.submit('show me a dry run')
  await until((s) => s.phase === 'completed', 'completed after a stop')
})

it('one app only: the frame says private', async () => {
  await e.refreshApps()
  expect(e.state.apps.length).toBeGreaterThan(0)
  await e.change({ app: 'notes.exe' })
  await until((s) => s.connected && !s.sharing, 'connected')
  e.submit('show me a dry run')
  const s = await until((x) => x.frame?.private === true, 'private frame')
  expect(s.settings.app).toBe('notes.exe')
  await until((x) => x.phase === 'completed', 'completed')
  await e.change({ app: null })
})

it('a model without a key says so and points to the fix; the key never shows up anywhere', async () => {
  await e.change({ active: { vendor: 'openai', model: 'gpt-6-luna', baseUrl: '' } })
  expect(e.state.problem).toMatchObject({ code: 'missing_key', fix: 'models' })
  await e.setKey('openai', KEY)
  await until((s) => s.connected, 'connected with a key')
  expect(e.state.keys.openai).toBe(true)
  expect(JSON.stringify(e.state)).not.toContain(KEY)
  await e.setKey('openai', null)
  expect(e.state.keys.openai).toBe(false)
  await e.change({ active: { vendor: 'demo', model: 'demo', baseUrl: '' } })
  await until((s) => s.connected, 'demo again')
  for (const f of ['settings.json', 'keys.json', 'history.json', 'logs/tiller.log']) {
    expect(readFileSync(join(data, f), 'utf8'), f).not.toContain(KEY)
  }
})

it('a stranger without the proof is turned away by the brain', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${e.brain.port}/v1/session`)
  const closed = new Promise<string[]>((ok) => {
    const got: string[] = []
    ws.onmessage = (m) => got.push(String(m.data))
    ws.onclose = () => ok(got)
    ws.onerror = () => ok(got)
    ws.onopen = () => ws.send(JSON.stringify({ type: 'session.create', data: { mode: 'dry-run', modes: ['dry-run'] } }))
  })
  expect((await closed).join()).not.toContain('session.created')
})

it('a killed engine comes back by itself without resuming', async () => {
  const before = e.brain.port
  ;(e.brain as unknown as { child: { kill(): void } }).child.kill()
  await until((s) => s.phase === 'offline' || s.phase === 'starting', 'noticed')
  await until((s) => s.connected && e.brain.port !== before, 'back')
  expect(e.state.tasks).toHaveLength(0)
})

it('a host that cannot start is reported, not waited for', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiller-nohost-'))
  const cipher = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() }
  const x = new Engine({ python, pythonArgs: ['-m', 'freefall.cli'], host: __filename, hostArgs: [], data: dir }, new SettingsStore(join(dir, 's.json')), new Vault(join(dir, 'k.json'), cipher), new History(join(dir, 'h.json')), new Log(join(dir, 'logs')), 'test')
  await x.start()
  expect(x.state).toMatchObject({ phase: 'offline', connected: false, problem: { code: 'host', fix: 'restart' } })
  await x.shutdown()
})

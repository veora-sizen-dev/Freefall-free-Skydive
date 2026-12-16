import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { virtualKeys } from '../src/main/engine'
import { baseEnv, brainConfig, checkUrl } from '../src/main/procs'
import { maskTyped, redact, remember } from '../src/main/redact'
import { History, Log, SettingsStore, Vault, type Cipher } from '../src/main/store'
import { explain } from '../src/shared/explain'
import { Request, Settings } from '../src/shared/types'

const dir = () => mkdtempSync(join(tmpdir(), 'tiller-'))
const KEY = 'sk-test-THIS-IS-THE-KEY-123456'
const flip: Cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s).map((b) => b ^ 0x5a) as Buffer,
  decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString(),
}

describe('keys', () => {
  it('are stored encrypted, replaced and deleted', () => {
    const f = join(dir(), 'keys.json')
    const v = new Vault(f, flip)
    v.set('openai', KEY)
    expect(readFileSync(f, 'utf8')).not.toContain(KEY)
    expect(new Vault(f, flip).get('openai')).toBe(KEY)
    v.set('openai', KEY + '2')
    expect(v.get('openai')).toBe(KEY + '2')
    v.delete('openai')
    expect(new Vault(f, flip).has('openai')).toBe(false)
  })
  it('are refused, never saved as plain text, when encryption is missing', () => {
    const f = join(dir(), 'keys.json')
    const v = new Vault(f, { ...flip, isEncryptionAvailable: () => false })
    expect(() => v.set('openai', KEY)).toThrow()
    expect(() => readFileSync(f)).toThrow()
  })
  it('never reach a log', () => {
    const l = new Log(dir())
    remember('plainlookingsecretvalue')
    l.write('x', { a: `Authorization: Bearer ${KEY}`, b: 'plainlookingsecretvalue', c: 'https://u:passw0rd@host/?key=abcdef12345' })
    const text = readFileSync(l.file, 'utf8')
    for (const s of [KEY, 'plainlookingsecretvalue', 'passw0rd', 'abcdef12345']) expect(text).not.toContain(s)
    expect(redact('AIzaSyA1234567890abcdef')).toBe('[key]')
  })
  it('go to the brain only when its settings use them', () => {
    const s = Settings.parse({ active: { vendor: 'anthropic', model: 'm', baseUrl: '' } })
    const { env, args } = brainConfig(s, (v) => `key-for-${v}`, { data: 'd', config: 'c' })
    expect(env.ANTHROPIC_API_KEY).toBe('key-for-anthropic')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(args.join(' ')).not.toContain('key-for')
    expect(env.FREEFALL_MCP_CONTROL).toBe('0')
    expect(env.FREEFALL_CONFIRMATIONS).toBe('true')
    expect(baseEnv({ OPENAI_API_KEY: 'x', PATH: 'p' })).toEqual({ PATH: 'p' })
  })
})

describe('settings', () => {
  it('start safe, and fall back to safe when the file is damaged', () => {
    const f = join(dir(), 's.json')
    expect(new SettingsStore(f).value).toMatchObject({ mode: 'dry-run', driveEnabled: false, mcp: false, live: 'off' })
    writeFileSync(f, '{"mode":"drive","driveEnabled":"yes"}')
    expect(new SettingsStore(f).value.mode).toBe('dry-run')
  })
  it('refuse Drive until it is turned on, and any acting with the demo script', () => {
    const s = new SettingsStore(join(dir(), 's.json'))
    s.patch({ active: { vendor: 'openai', model: 'm', baseUrl: '' } })
    expect(s.patch({ mode: 'drive' }).mode).toBe('dry-run')
    expect(s.patch({ driveEnabled: true, mode: 'drive' }).mode).toBe('drive')
    expect(s.patch({ driveEnabled: false }).mode).toBe('dry-run')
    s.patch({ driveEnabled: true, mode: 'background' })
    expect(s.patch({ active: { vendor: 'demo', model: 'demo', baseUrl: '' } }).mode).toBe('dry-run')
  })
})

it('addresses: https or this PC, and voice only on this PC', () => {
  expect(checkUrl('https://api.example.com/v1')).toBeNull()
  expect(checkUrl('http://127.0.0.1:8000/v1')).toBeNull()
  expect(checkUrl('http://192.168.1.5:8000')).toBeTruthy()
  expect(checkUrl('https://user:pw@example.com')).toBeTruthy()
  expect(checkUrl('http://127.0.0.1.evil.com/v1')).toBeTruthy()
  expect(checkUrl('https://example.com', true)).toBeTruthy()
  const s = Settings.parse({ stt: { kind: 'local-server', model: '', language: '', url: 'http://10.0.0.2:8178/v1' } })
  expect(() => brainConfig(s, () => undefined, { data: 'd', config: 'c' })).toThrow(/this PC/)
})

it('the UI cannot ask for input, a shell or unknown settings', () => {
  for (const r of [
    { do: 'command', line: 'click 1 1' },
    { do: 'exec', cmd: 'calc' },
    { do: 'settings', patch: { confirmations: false } },
    { do: 'settings', patch: { app: '..\\..\\evil.exe' } },
    { do: 'getKey', vendor: 'openai' },
    { do: 'openPanel', panel: 'https://evil.test' },
  ]) expect(Request.safeParse(r).success, JSON.stringify(r)).toBe(false)
  expect(Request.safeParse({ do: 'submit', text: 'hi' }).success).toBe(true)
})

it('history keeps what was done, not what was typed', () => {
  expect(maskTyped('type "my secret pw"')).toBe('type (12 characters)')
  expect(maskTyped('type #4 "hello"')).toBe('type #4 (5 characters)')
  expect(maskTyped('click 10 20')).toBe('click 10 20')
  const f = join(dir(), 'h.json')
  const h = new History(f)
  const item = { id: '1', title: 't', origin: 'user', mode: 'dry-run', app: null, model: 'm', started: 0, steps: [], said: '', state: 'done' } as const
  h.add({ ...item, steps: [], ended: Date.now() }, 30)
  h.add({ ...item, steps: [], ended: Date.now() - 40 * 86_400_000 }, 30)
  expect(new History(f).items).toHaveLength(1)
  h.add({ ...item, steps: [], ended: Date.now() }, 0)
  expect(h.items).toHaveLength(1)
  h.clear()
  expect(new History(f).items).toHaveLength(0)
})

it('lines in plain words, and the keys of a shortcut', () => {
  expect(explain('click 640 360')).toBe('Click at 640, 360'.replace('at ', ''))
  expect(explain('press ctrl+shift+t')).toBe('Press Ctrl + Shift + T')
  expect(explain('type (5 characters)')).toBe('Type text (5 characters)')
  expect(explain('open "Notepad"')).toBe('Open Notepad')
  expect(virtualKeys('Control+Space')).toEqual([17, 32])
  expect(virtualKeys('Alt+F9')).toEqual([18, 120])
})

it('changing one setting leaves every other one alone', () => {
  expect(Request.parse({ do: 'settings', patch: { speak: true } })).toEqual({ do: 'settings', patch: { speak: true } })
  expect(Request.safeParse({ do: 'settings', patch: { gate: false } }).success).toBe(false)
  expect(Request.safeParse({ do: 'settings', patch: { mode: 'root' } }).success).toBe(false)
})

// The two child processes: the Python brain (sees the keys, plans) and the
// native host (captures and acts, never sees a key).
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, connect as dial } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { STT, VENDORS, vendor, LIVE } from '../shared/catalog'
import type { Settings } from '../shared/types'
import { redact } from './redact'

export interface Paths { python: string; pythonArgs: string[]; host: string; hostArgs: string[]; data: string }

/** Only what a program needs to run on Windows. The user's own API keys in
 * the environment are left out: the app uses the keys saved in it. */
const PASS = [
  'SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'Path', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'HOME', 'LANG', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]
export function baseEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of PASS) if (from[k]) out[k] = from[k]!
  return out
}

const isLoopback = (h: string): boolean => h === 'localhost' || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h)

/** An address the app may send a key and screens to: https, or this PC. */
export function checkUrl(url: string, localOnly = false): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return 'That is not a web address.'
  }
  if (u.username || u.password) return 'Put the key in the key field, not in the address.'
  const local = isLoopback(u.hostname)
  if (localOnly && !local) return 'This must be an address on this PC (127.0.0.1).'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return 'Use https, or http for this PC only.'
  return null
}

export function providerSpec(s: Settings): string {
  const { vendor: v, model } = s.active
  return v === 'demo' ? 'fake:demo' : `${v}:${model.trim()}`
}

export function sttSpec(s: Settings): string {
  const { kind, model } = s.stt
  if (kind === 'local-server') return 'whisper-local'
  if (kind === 'off') return 'fake:off'
  const m = model || STT.find((x) => x.id === kind)!.models[0]!
  return kind === 'on-device' ? m : `${kind}:${m}`
}

/** Command line and environment of the brain for these settings. */
export function brainConfig(s: Settings, key: (v: string) => string | undefined, dirs: { data: string; config: string }) {
  const spec = providerSpec(s)
  const demo = s.active.vendor === 'demo'
  // "Is it risky?" and "is it done?" go to a real model unless there is none.
  const decider = demo ? 'local' : `structured:${s.checker.trim() || spec}`
  const env: Record<string, string> = {
    FREEFALL_DATA_DIR: dirs.data,
    FREEFALL_MODELS_DIR: join(dirs.data, 'models'),
    FREEFALL_EXIT_WITH_APP: '1',
    FREEFALL_MCP_CONTROL: s.mcp ? '1' : '0',
    FREEFALL_STT_LANGUAGE: s.stt.language,
    FREEFALL_CONFIRMATIONS: 'true',
    FREEFALL_LOG_SESSIONS: 'false',
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
  }
  const live = LIVE.find((l) => l.id === s.live)
  if (live) env.FREEFALL_LIVE_PROVIDER = live.spec
  // Only the keys these choices use.
  const need = new Set<string>([s.active.vendor, s.checker.split(':')[0] ?? ''])
  const voice = STT.find((x) => x.id === s.stt.kind)?.keyOf
  if (voice) need.add(voice)
  if (live) need.add(live.keyOf)
  const supplied: string[] = []
  for (const v of VENDORS) {
    const k = v.keyEnv && need.has(v.id) ? key(v.id) : undefined
    if (v.keyEnv && k) {
      env[v.keyEnv] = k
      supplied.push(v.keyEnv)
    }
  }
  env.FREEFALL_APP_KEYS = supplied.join(',')
  const url = s.active.baseUrl.trim() || vendor(s.active.vendor).baseUrl
  if (url && vendor(s.active.vendor).baseUrl) {
    const bad = checkUrl(url)
    if (bad) throw new Error(bad)
    env[`FREEFALL_${s.active.vendor.toUpperCase().replaceAll('-', '_')}_BASE_URL`] = url
  }
  if (s.stt.kind === 'local-server') {
    const bad = checkUrl(s.stt.url, true)
    if (bad) throw new Error(bad)
    env.FREEFALL_WHISPER_LOCAL_BASE_URL = s.stt.url.replace('localhost', '127.0.0.1')
  }
  return { args: ['--config', dirs.config, '--provider', spec, '--decider', decider, '--stt', sttSpec(s)], env, spec, decider }
}

const freePort = (): Promise<number> =>
  new Promise((ok, no) => {
    const s = createServer()
    s.once('error', no)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => ok(port))
    })
  })

const listening = (port: number): Promise<boolean> =>
  new Promise((ok) => {
    const s = dial({ port, host: '127.0.0.1' })
    const end = (v: boolean) => (s.destroy(), ok(v))
    s.once('connect', () => end(true)).once('error', () => end(false))
    s.setTimeout(500, () => end(false))
  })

/** End a child by closing its stdin (both exit on that), then by force. */
function end(p: ChildProcess | null): Promise<void> {
  if (!p || p.exitCode !== null || p.signalCode !== null) return Promise.resolve()
  return new Promise((ok) => {
    const t = setTimeout(() => p.kill(), 2500)
    p.once('exit', () => (clearTimeout(t), ok()))
    p.stdin?.end()
  })
}

export class Brain {
  private child: ChildProcess | null = null
  private token = ''
  port = 0
  constructor(private paths: Paths, private log: (event: string, d?: Record<string, unknown>) => void, private died: () => void) {}

  private dirs() {
    const data = join(this.paths.data, 'brain')
    mkdirSync(data, { recursive: true })
    // Our own empty config file: no other config on this PC is read.
    const config = join(data, 'config.toml')
    writeFileSync(config, '')
    return { data, config }
  }

  async start(s: Settings, key: (v: string) => string | undefined): Promise<void> {
    await this.stop()
    const dirs = this.dirs()
    const c = brainConfig(s, key, dirs)
    // MCP callers look on the default port; otherwise a random one.
    this.port = s.mcp ? 8765 : await freePort()
    this.token = randomBytes(32).toString('hex')
    const child = spawn(this.paths.python, [...this.paths.pythonArgs, 'serve', '--port', String(this.port), ...c.args], {
      cwd: dirs.data,
      env: { ...baseEnv(), ...c.env, FREEFALL_OWNER_TOKEN: this.token },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    let last = ''
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on('line', (l) => {
        last = redact(l)
        this.log('brain', { line: last })
      })
    }
    let gone = false
    child.once('error', (e) => ((gone = true), (last = e.message)))
    child.once('exit', (code) => {
      gone = true
      this.log('brain exited', { code })
      if (this.child === child) {
        this.child = null
        this.died()
      }
    })
    for (let i = 0; i < 300; i++) {
      if (gone) throw new Error(`The assistant’s engine did not start. ${last}`)
      if (await listening(this.port)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    await this.stop()
    throw new Error('The assistant’s engine did not start within 30 seconds.')
  }

  /** Fresh single-use proofs for one session; the token stays here. */
  proofs(): { owner_nonce: string; owner_proof: string; expect_proof: string } {
    const nonce = randomBytes(24).toString('hex')
    const mac = (role: string) => createHmac('sha256', this.token).update(`freefall owner ${role}\n${nonce}`).digest('hex')
    return { owner_nonce: nonce, owner_proof: mac('app'), expect_proof: mac('brain') }
  }

  async stop(): Promise<void> {
    const c = this.child
    this.child = null
    await end(c)
  }
  get running(): boolean {
    return this.child !== null
  }

  /** One short command of the brain's CLI (ping, speech-model, notes). */
  run(args: string[], s: Settings, key: (v: string) => string | undefined, onLine?: (l: string) => void, keep?: (p: ChildProcess) => void): Promise<{ code: number | null; out: string }> {
    const dirs = this.dirs()
    const { env } = brainConfig(s, key, dirs)
    return new Promise((ok) => {
      const p = spawn(this.paths.python, [...this.paths.pythonArgs, ...args], { cwd: dirs.data, env: { ...baseEnv(), ...env }, windowsHide: true })
      keep?.(p)
      let out = ''
      for (const stream of [p.stdout, p.stderr]) {
        createInterface({ input: stream }).on('line', (l) => {
          out += redact(l) + '\n'
          onLine?.(redact(l))
        })
      }
      p.once('error', (e) => ok({ code: -1, out: e.message }))
      p.once('close', (code) => ok({ code, out }))
    })
  }
}

export type HostEvent = { ev: string } & Record<string, any>

export class Host {
  private child: ChildProcess | null = null
  constructor(private paths: Paths, private on: (e: HostEvent) => void, private log: (event: string, d?: Record<string, unknown>) => void) {}

  start(): void {
    if (this.child) return
    let child: ChildProcess
    try {
      child = spawn(this.paths.host, this.paths.hostArgs, { env: baseEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (e) {
      // Blocked or damaged file: spawn throws at once instead of an event.
      this.log('host did not start', { why: (e as Error).message })
      this.on({ ev: 'host_gone', message: (e as Error).message })
      return
    }
    this.child = child
    createInterface({ input: child.stdout! }).on('line', (l) => {
      try {
        this.on(JSON.parse(l) as HostEvent)
      } catch {
        this.log('host sent an unreadable line')
      }
    })
    createInterface({ input: child.stderr! }).on('line', (line) => this.log('host', { line }))
    child.stdin!.on('error', () => {}) // reported by exit
    const gone = (why: string) => {
      if (this.child !== child) return
      this.child = null
      this.log('host exited', { why })
      this.on({ ev: 'host_gone', message: why })
    }
    child.once('error', (e) => gone(e.message))
    child.once('exit', (code) => gone(`code ${code}`))
  }
  send(op: Record<string, unknown>): void {
    this.child?.stdin?.write(JSON.stringify(op) + '\n')
  }
  get running(): boolean {
    return this.child !== null
  }
  async stop(): Promise<void> {
    const c = this.child
    this.child = null
    await end(c)
  }
}

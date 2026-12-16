// Settings, keys, history and the log: all local files in the app's folder.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Settings, type HistoryItem } from '../shared/types'
import { vendor } from '../shared/catalog'
import { checkUrl } from './procs'
import { redact, remember } from './redact'

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** Write to a temporary file first, so a crash never leaves half a file. */
function writeJson(file: string, value: unknown): void {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 1), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export class SettingsStore {
  value: Settings
  constructor(private file: string) {
    const raw = readJson(file)
    const parsed = Settings.safeParse(raw ?? {})
    if (!parsed.success && existsSync(file)) renameSync(file, file + '.bad') // kept, not lost
    // Unreadable settings fall back to the safest ones: dry run, Drive off.
    this.value = parsed.success ? parsed.data : Settings.parse({})
  }
  patch(p: Partial<Settings>): Settings {
    const next = Settings.parse({ ...this.value, ...p })
    // Refused before it is saved: a key or a voice never goes to a bad address.
    const bad = (p.active && vendor(next.active.vendor).baseUrl && next.active.baseUrl && checkUrl(next.active.baseUrl)) ||
      (p.stt && next.stt.kind === 'local-server' && checkUrl(next.stt.url, true))
    if (bad) throw new Error(bad)
    if (next.mode === 'drive' && !next.driveEnabled) next.mode = 'dry-run'
    if (next.active.vendor === 'demo' && next.mode !== 'guide') next.mode = 'dry-run' // a script may never act
    this.value = next
    writeJson(this.file, next)
    return next
  }
}

/** Electron's safeStorage: DPAPI on Windows, tied to the Windows account. */
export interface Cipher {
  isEncryptionAvailable(): boolean
  encryptString(s: string): Buffer
  decryptString(b: Buffer): string
}

export class Vault {
  private items: Record<string, string>
  constructor(private file: string, private cipher: Cipher) {
    const raw = readJson(file)
    this.items = raw && typeof raw === 'object' ? (raw as Record<string, string>) : {}
    for (const v of Object.keys(this.items)) this.get(v) // so every saved key is redacted from now on
  }
  get ok(): boolean {
    return this.cipher.isEncryptionAvailable()
  }
  has(vendor: string): boolean {
    return vendor in this.items
  }
  set(vendor: string, key: string): void {
    // Never fall back to plain text.
    if (!this.ok) throw new Error('Windows could not encrypt the key, so it was not saved.')
    remember(key)
    this.items[vendor] = this.cipher.encryptString(key).toString('base64')
    writeJson(this.file, this.items)
  }
  delete(vendor: string): void {
    delete this.items[vendor]
    writeJson(this.file, this.items)
  }
  /** Main process only: for the environment of the brain it starts. */
  get(vendor: string): string | undefined {
    const v = this.items[vendor]
    if (!v) return undefined
    try {
      const key = this.cipher.decryptString(Buffer.from(v, 'base64'))
      remember(key)
      return key
    } catch {
      return undefined // another Windows account's file: the user enters it again
    }
  }
}

export class History {
  items: HistoryItem[]
  constructor(private file: string) {
    const raw = readJson(file)
    this.items = Array.isArray(raw) ? (raw as HistoryItem[]) : []
  }
  add(item: HistoryItem, keepDays: number): void {
    if (keepDays === 0) return
    this.items.unshift(item)
    this.prune(keepDays)
  }
  prune(keepDays: number): void {
    const since = Date.now() - keepDays * 86_400_000
    this.items = this.items.filter((i) => i.ended >= since).slice(0, 500)
    writeJson(this.file, this.items)
  }
  clear(): void {
    this.items = []
    rmSync(this.file, { force: true })
  }
}

const MAX_LOG = 2_000_000
export class Log {
  readonly file: string
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'tiller.log')
  }
  write(event: string, detail: Record<string, unknown> = {}): void {
    try {
      if (existsSync(this.file) && statSync(this.file).size > MAX_LOG) renameSync(this.file, this.file + '.1')
      appendFileSync(this.file, redact(JSON.stringify({ t: new Date().toISOString(), event, ...detail })) + '\n', { mode: 0o600 })
    } catch {
      // a full disk must not stop the app
    }
  }
  prune(keepDays: number): void {
    for (const f of [this.file, this.file + '.1']) {
      if (existsSync(f) && Date.now() - statSync(f).mtimeMs > Math.max(1, keepDays) * 86_400_000) rmSync(f, { force: true })
    }
  }
  clear(): void {
    for (const f of [this.file, this.file + '.1']) rmSync(f, { force: true })
  }
  tail(lines = 200): string {
    return existsSync(this.file) ? readFileSync(this.file, 'utf8').split('\n').slice(-lines).join('\n') : ''
  }
}

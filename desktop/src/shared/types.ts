import { z } from 'zod'

export const MODES = ['dry-run', 'background', 'drive', 'guide'] as const
export type Mode = (typeof MODES)[number]

const text = (max: number) => z.string().max(max)
const exe = z.string().min(1).max(120).regex(/^[^\\/:*?"<>|]+$/)

export const ModelChoice = z.object({
  vendor: z.enum(['openai', 'anthropic', 'gemini', 'openrouter', 'ollama', 'lmstudio', 'vllm', 'openai-compatible', 'demo']),
  model: text(200),
  baseUrl: text(300).default(''),
})
export type ModelChoice = z.infer<typeof ModelChoice>

/** Everything that is saved. No key is ever part of it. */
export const Settings = z.object({
  onboarded: z.boolean().default(false),
  active: ModelChoice.default({ vendor: 'demo', model: 'demo', baseUrl: '' }),
  /** Model that checks risk and whether a step is done. Empty: the main model. */
  checker: text(240).default(''),
  saved: z.array(ModelChoice.extend({ name: text(60) })).max(20).default([]),
  mode: z.enum(MODES).default('dry-run'),
  driveEnabled: z.boolean().default(false),
  /** Share one program only (Private). Null: the whole display. */
  app: exe.nullable().default(null),
  display: z.number().int().min(1).max(16).default(1),
  excluded: z.array(exe).max(50).default(['1Password.exe', 'Bitwarden.exe', 'KeePass.exe', 'KeePassXC.exe']),
  stt: z.object({
    kind: z.enum(['on-device', 'openai', 'gemini', 'local-server', 'off']),
    model: text(100),
    language: text(10),
    url: text(200),
  }).default({ kind: 'off', model: '', language: '', url: 'http://127.0.0.1:8178/v1' }),
  speak: z.boolean().default(false),
  talkStyle: z.enum(['hold', 'toggle']).default('hold'),
  shortcuts: z.object({ talk: text(60), show: text(60), stop: text(60) })
    .default({ talk: 'Control+Space', show: 'Control+Shift+Space', stop: 'Control+Shift+F11' }),
  live: z.enum(['off', 'gemini', 'openai']).default('off'),
  mcp: z.boolean().default(false),
  openAtLogin: z.boolean().default(false),
  keepDays: z.number().int().min(0).max(365).default(30),
  memory: text(2000).default(''),
})
export type Settings = z.infer<typeof Settings>
/** Only what was given. Not `Settings.partial()`: that fills in the defaults,
 * so changing one setting would reset every other one. */
export const SettingsPatch = z.strictObject(
  Object.fromEntries(Object.entries(Settings.shape).map(([k, v]) => [k, v.unwrap().optional()])),
) as unknown as z.ZodType<Partial<Settings>>

export type Phase =
  | 'starting' | 'ready' | 'listening' | 'transcribing' | 'thinking' | 'planning'
  | 'executing' | 'confirming' | 'paused' | 'completed' | 'error' | 'offline'

export interface Step {
  id: string
  line: string
  /** Plain words for the user. */
  text: string
  state: 'checking' | 'running' | 'planned' | 'done' | 'failed' | 'declined'
  error?: string
  at: number
  ms?: number
}

export interface Task {
  id: number
  title: string
  state: 'active' | 'queued' | 'done' | 'stopped'
  origin: 'user' | 'model'
}

export interface Question {
  id: string
  summary: string
  target: string | null
  line: string | null
  by: 'brain' | 'client'
  until: number
}

export interface Problem { code: string; message: string; fix?: 'models' | 'voice' | 'privacy' | 'safety' | 'restart' }

export interface AppInfo { name: string; title: string }
export interface DisplayInfo { id: number; width: number; height: number }

export interface State {
  phase: Phase
  detail: string
  settings: Settings
  keys: Record<string, boolean>
  vaultOk: boolean
  connected: boolean
  /** False when only the offline checker runs: "done" is then not verified. */
  verified: boolean
  voiceLocal: boolean
  sharing: boolean
  frame: { width: number; height: number; bytes: number; private: boolean; at: number } | null
  tasks: Task[]
  steps: Step[]
  said: string
  question: Question | null
  problem: Problem | null
  live: { on: boolean; provider: string | null }
  transcript: { role: 'user' | 'agent'; text: string }[]
  apps: AppInfo[]
  displays: DisplayInfo[]
  shortcutsFailed: string[]
  mic: string
  speech: { status: Record<string, string>; progress: number | null; error: string | null }
  platform: string
  version: string
}

export interface HistoryItem {
  id: string
  title: string
  origin: 'user' | 'model'
  mode: Mode
  app: string | null
  model: string
  started: number
  ended: number
  state: 'done' | 'stopped' | 'failed'
  steps: Step[]
  said: string
}

export interface Check { name: string; ok: boolean | null; detail: string }

/** What a renderer may ask for. Nothing here can send input to the desktop. */
export const Request = z.discriminatedUnion('do', [
  z.object({ do: z.literal('submit'), text: z.string().trim().min(1).max(4000) }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('answer'), id: text(100), approved: z.boolean() }),
  z.object({ do: z.literal('settings'), patch: SettingsPatch }),
  z.object({ do: z.literal('setKey'), vendor: text(40), key: z.string().trim().min(8).max(500).regex(/^[\x21-\x7e]+$/) }),
  z.object({ do: z.literal('deleteKey'), vendor: text(40) }),
  z.object({ do: z.literal('testModel') }),
  z.object({ do: z.literal('reconnect') }),
  z.object({ do: z.literal('dismissProblem') }),
  z.object({ do: z.literal('refreshApps') }),
  z.object({ do: z.literal('lastFrame') }),
  z.object({ do: z.literal('task'), action: z.enum(['activate', 'dismiss', 'finish']), id: z.number().int().min(0) }),
  z.object({ do: z.literal('talk'), on: z.boolean() }),
  z.object({ do: z.literal('audio'), pcm: z.string().max(200_000).regex(/^[A-Za-z0-9+/=]*$/) }),
  z.object({ do: z.literal('audioDone') }),
  z.object({ do: z.literal('micFailed'), message: text(300) }),
  z.object({ do: z.literal('live'), on: z.boolean() }),
  z.object({ do: z.literal('history') }),
  z.object({ do: z.literal('clearHistory') }),
  z.object({ do: z.literal('checks') }),
  z.object({ do: z.literal('exportDiagnostics') }),
  z.object({ do: z.literal('speechModel'), action: z.enum(['status', 'install', 'remove', 'cancel']), model: text(40).optional() }),
  z.object({ do: z.literal('notes'), action: z.enum(['list', 'add', 'remove']), app: text(120).optional(), text: text(300).optional() }),
  z.object({ do: z.literal('openPanel'), panel: z.enum(['microphone', 'logs', 'freefall']) }),
  z.object({ do: z.literal('size'), height: z.number().min(40).max(520) }),
  z.object({ do: z.literal('window'), action: z.enum(['main', 'hideCompanion']), page: text(20).optional() }),
])
export type Request = z.infer<typeof Request>

export const CHANNELS = ['state', 'talk', 'voice', 'say', 'draw', 'page'] as const
export interface Bridge {
  request(r: Request): Promise<unknown>
  state(): Promise<State>
  on(channel: (typeof CHANNELS)[number], fn: (v: any) => void): () => void
}

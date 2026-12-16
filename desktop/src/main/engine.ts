// Turns what the host and the brain report into one state for the UI, and
// the UI's requests into host operations. No Electron in here, so the whole
// flow runs in tests against the real brain and the fake host.
import { EventEmitter } from 'node:events'
import { STT, vendor } from '../shared/catalog'
import { askText, explain } from '../shared/explain'
import type { HistoryItem, Problem, Settings, State, Step, Task } from '../shared/types'
import { Brain, Host, type HostEvent, type Paths } from './procs'
import { maskTyped, redact } from './redact'
import { History, Log, SettingsStore, Vault } from './store'

const RESTART_KEYS: (keyof Settings)[] = ['active', 'checker', 'stt', 'live', 'mcp']
const RECONNECT_KEYS: (keyof Settings)[] = ['mode', 'driveEnabled', 'app', 'display', 'excluded']

/** Virtual-key codes of an Electron accelerator, for "let go" of push to talk. */
export function virtualKeys(accelerator: string): number[] {
  const named: Record<string, number> = {
    control: 17, ctrl: 17, commandorcontrol: 17, shift: 16, alt: 18, option: 18, super: 91, meta: 91, space: 32, tab: 9,
    insert: 45, home: 36, end: 35, pageup: 33, pagedown: 34, capslock: 20, '`': 192, '\\': 220, '/': 191, ';': 186,
  }
  return accelerator.split('+').flatMap((part) => {
    const k = part.trim().toLowerCase()
    if (named[k]) return [named[k]!]
    const f = /^f(\d{1,2})$/.exec(k)
    if (f) return [111 + Number(f[1])]
    return /^[a-z0-9]$/.test(k) ? [k.toUpperCase().charCodeAt(0)] : []
  })
}

export class Engine extends EventEmitter {
  state: State
  readonly brain: Brain
  readonly host: Host
  private frames = new Map<number, { region: number[]; width: number; height: number }>()
  private run: { started: number; title: string; origin: 'user' | 'model'; id: number | null } | null = null
  private closing = false
  private connection = 0
  private restarting = false
  private crashes: number[] = []
  private busy: Promise<void> = Promise.resolve()
  private waiting = new Map<string, (e: HostEvent) => void>()

  constructor(
    paths: Paths,
    readonly settings: SettingsStore,
    readonly vault: Vault,
    readonly history: History,
    readonly log: Log,
    version: string,
  ) {
    super()
    this.brain = new Brain(paths, (e, d) => log.write(e, d), () => this.brainDied())
    this.host = new Host(paths, (e) => this.onHost(e), (e, d) => log.write(e, d))
    this.state = {
      phase: 'starting', detail: '', settings: settings.value, keys: {}, vaultOk: vault.ok, connected: false, verified: false,
      voiceLocal: false, sharing: false, frame: null, tasks: [], steps: [], said: '', question: null, problem: null,
      live: { on: false, provider: null }, transcript: [], apps: [], displays: [], shortcutsFailed: [], mic: 'unknown',
      speech: { status: {}, progress: null, error: null }, platform: process.platform, version,
    }
    this.syncKeys()
  }

  private set(p: Partial<State>): void {
    this.state = { ...this.state, ...p }
    this.emit('state', this.state)
  }
  patchState(p: Partial<State>): void {
    this.set(p)
  }
  private syncKeys(): void {
    this.state.keys = Object.fromEntries(['openai', 'anthropic', 'gemini', 'openrouter', 'openai-compatible'].map((v) => [v, this.vault.has(v)]))
  }
  private problem(p: Problem | null): void {
    if (p) this.log.write('problem', { ...p })
    this.set({ problem: p && { ...p, message: redact(p.message) } })
  }

  /** One at a time: a fast second click never starts two brains. */
  private queue(fn: () => Promise<void>): Promise<void> {
    this.busy = this.busy.then(fn, fn)
    return this.busy
  }

  start(): Promise<void> {
    this.history.prune(this.settings.value.keepDays)
    this.log.prune(this.settings.value.keepDays)
    this.host.start()
    return this.restart()
  }

  restart(): Promise<void> {
    return this.queue(async () => {
      if (this.closing) return
      this.endRun('stopped')
      this.host.start()
      this.restarting = true
      this.connection++
      this.set({ phase: 'starting', detail: 'Starting the engine', connected: false, question: null, live: { on: false, provider: null } })
      const s = this.settings.value
      const v = vendor(s.active.vendor)
      if (v.keyRequired && !this.vault.has(v.id)) {
        this.problem({ code: 'missing_key', message: `${v.name} needs an API key before it can work.`, fix: 'models' })
      } else if (this.state.problem?.code !== 'stopped') this.problem(null)
      try {
        // The session ends before its brain does, so closing it is not an error.
        if (this.host.running) await this.ask('disconnect', 'disconnected')
        await this.brain.start(s, (id) => this.vault.get(id))
        this.restarting = false
        if (this.host.running) this.connect()
        else this.noHost()
      } catch (e) {
        this.restarting = false
        this.set({ phase: 'offline', detail: '' })
        this.problem({ code: 'engine', message: (e as Error).message, fix: 'restart' })
      }
    })
  }

  private noHost(): void {
    this.set({ connected: false, phase: 'offline', sharing: false, question: null })
    if (!this.closing) this.problem({ code: 'host', message: 'The part that sees and acts on the screen is not running. If it does not start again, your antivirus may have blocked freefall-windows.exe.', fix: 'restart' })
  }

  private connect(): void {
    if (this.restarting) return // restart() connects when the new brain is up
    const s = this.settings.value
    this.frames.clear()
    this.host.send({
      op: 'connect', n: ++this.connection, brain: `ws://127.0.0.1:${this.brain.port}/v1/session`, mode: s.mode, app: s.app, display: s.display,
      drive_consent: s.mode === 'drive' && s.driveEnabled, excluded: s.excluded, ...this.brain.proofs(),
    })
  }

  private brainDied(): void {
    if (this.closing) return
    this.endRun('failed')
    this.set({ connected: false, phase: 'offline', question: null, sharing: false })
    const now = Date.now()
    this.crashes = [...this.crashes.filter((t) => now - t < 60_000), now]
    if (this.crashes.length > 3) {
      this.problem({ code: 'engine', message: 'The engine stopped several times in a minute. Check Diagnostics, then start it again.', fix: 'restart' })
      return
    }
    this.problem({ code: 'engine', message: 'The engine stopped, so it was started again. Nothing that was running will continue by itself.' })
    void this.restart()
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.endRun('stopped')
    this.host.send({ op: 'stop' })
    await Promise.all([this.host.stop(), this.brain.stop()])
  }

  // ---- what the user asks for

  submit(text: string): void {
    if (!this.state.connected) {
      this.problem({ code: 'offline', message: 'The engine is not ready yet. Try again in a moment.', fix: 'restart' })
      return
    }
    this.begin(text)
    this.host.send({ op: 'text', text })
  }

  private begin(title: string): void {
    this.endRun('stopped')
    this.run = { started: Date.now(), title, origin: 'user', id: null }
    this.emit('say', null) // a new request cuts off the last reply
    this.set({ phase: 'thinking', detail: title, steps: [], said: '', problem: null })
  }

  /** Stop everything now. Nothing resumes by itself afterwards. */
  stop(): void {
    this.emit('say', null)
    this.endTalk(false)
    this.host.send({ op: 'stop' })
  }

  answer(id: string, approved: boolean): void {
    if (this.state.question?.id !== id) return
    this.log.write('answer', { id, approved })
    this.host.send({ op: 'confirm', id, approved })
  }

  async change(patch: Partial<Settings>): Promise<void> {
    const before = this.settings.value
    const after = this.settings.patch(patch)
    this.set({ settings: after })
    const differs = (keys: (keyof Settings)[]) => keys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    if (differs(['keepDays'])) this.history.prune(after.keepDays)
    if (differs(RESTART_KEYS)) await this.restart()
    else if (differs(RECONNECT_KEYS) && this.brain.running) this.connect()
    else if (differs(['memory']) && this.state.connected) this.host.send({ op: 'memory', text: after.memory })
  }

  async setKey(v: string, key: string | null): Promise<void> {
    if (!vendor(v).keyEnv || vendor(v).id !== v) throw new Error('unknown provider')
    if (key === null) this.vault.delete(v)
    else this.vault.set(v, key)
    this.syncKeys()
    this.set({})
    const s = this.settings.value
    const uses = [s.active.vendor, s.checker.split(':')[0], STT.find((x) => x.id === s.stt.kind)?.keyOf, s.live]
    if (uses.includes(v)) await this.restart()
  }

  task(action: 'activate' | 'dismiss' | 'finish', id: number): void {
    const t = this.state.tasks.find((x) => x.id === id)
    if (action === 'activate' && t) this.begin(t.title)
    this.host.send({ op: `task_${action}`, id })
  }

  // ---- voice

  startTalk(): void {
    const s = this.settings.value
    if (!this.state.connected || this.state.phase === 'listening') return
    if (s.stt.kind === 'off') {
      this.problem({ code: 'voice_off', message: 'Voice is off. Choose how speech is turned into text first.', fix: 'voice' })
      return
    }
    this.emit('say', null) // you speak, it stops speaking
    this.set({ phase: 'listening', detail: '', problem: null })
    this.emit('talk', true)
    if (s.talkStyle === 'hold' && process.platform === 'win32') this.host.send({ op: 'watch_keys', vks: virtualKeys(s.shortcuts.talk) })
  }
  /** Ask the microphone to finish; it answers with `audioDone`. */
  endTalk(send = true): void {
    if (this.state.phase !== 'listening') return
    if (!send) this.set({ phase: 'ready' })
    this.emit('talk', false)
  }
  audio(pcm: string): void {
    if (this.state.phase === 'listening' || this.state.live.on) this.host.send({ op: 'audio', pcm })
  }
  audioDone(): void {
    if (this.state.phase !== 'listening') return
    this.begin('')
    this.set({ phase: 'transcribing' })
    this.host.send({ op: 'audio_end' })
  }
  live(on: boolean): void {
    this.set({ transcript: on ? [] : this.state.transcript })
    this.host.send(on ? { op: 'live_start', speak: this.settings.value.speak } : { op: 'live_stop' })
  }

  // ---- questions with one answer

  private ask(op: string, ev: string): Promise<HostEvent | null> {
    return new Promise((ok) => {
      const t = setTimeout(() => (this.waiting.delete(ev), ok(null)), 3000)
      this.waiting.set(ev, (e) => (clearTimeout(t), this.waiting.delete(ev), ok(e)))
      this.host.send({ op })
    })
  }
  async refreshApps(): Promise<void> {
    await this.ask('apps', 'apps')
  }
  async lastFrame(): Promise<string | null> {
    return ((await this.ask('last_frame', 'last_frame'))?.jpeg as string) || null
  }
  async testModel(): Promise<{ ok: boolean; message: string }> {
    const s = this.settings.value
    const { out } = await this.brain.run(['ping', '--provider', s.active.vendor === 'demo' ? 'fake:demo' : `${s.active.vendor}:${s.active.model}`], s, (v) => this.vault.get(v))
    try {
      return JSON.parse(out.trim().split('\n').at(-1)!) as { ok: boolean; message: string }
    } catch {
      return { ok: false, message: out.slice(-300) || 'No answer.' }
    }
  }

  // ---- what the host reports

  private onHost(e: HostEvent): void {
    // An answer about an earlier connection says nothing about this one.
    if ((e.ev === 'connected' || e.ev === 'connect_failed') && e.n !== this.connection) return
    this.waiting.get(e.ev)?.(e)
    switch (e.ev) {
      case 'connected':
        this.set({
          connected: true, tasks: [],
          ...(this.state.phase === 'paused' ? {} : { phase: 'ready' as const, detail: '' }),
          verified: e.decider !== 'local', voiceLocal: e.voice_local === true, sharing: false, question: null,
        })
        if (this.settings.value.memory) this.host.send({ op: 'memory', text: this.settings.value.memory })
        break
      case 'connect_failed':
        this.set({ connected: false, phase: 'offline' })
        this.problem({ code: 'connect', message: e.message, fix: 'privacy' })
        break
      case 'host_gone':
        this.endRun('failed')
        this.noHost()
        break
      case 'stopped':
        this.endRun(e.by === 'user' ? 'stopped' : 'failed')
        this.set({ connected: false, sharing: false, question: null, phase: 'paused', detail: e.by === 'user' ? 'Stopped. Nothing will continue by itself.' : 'The connection to the engine was lost.' })
        this.emit('draw', null)
        if (this.brain.running && !this.closing) this.connect() // ready for the next request, with nothing queued
        break
      case 'sharing':
        this.set({ sharing: e.on === true })
        if (!e.on) this.emit('draw', null)
        break
      case 'frame':
        this.frames.set(e.seq, { region: e.region, width: e.width, height: e.height })
        if (this.frames.size > 32) this.frames.delete(this.frames.keys().next().value!)
        this.set({ frame: { width: e.width, height: e.height, bytes: e.bytes, private: e.private, at: Date.now() } })
        break
      case 'apps':
        this.set({ apps: e.apps, displays: e.displays })
        break
      case 'keys_up':
        this.endTalk()
        break
      case 'confirm':
        this.set({
          phase: 'confirming',
          question: { id: e.id, summary: askText(redact(e.summary)), target: e.target ?? null, line: e.line ?? this.state.steps.at(-1)?.line ?? null, by: e.by, until: Date.now() + e.seconds * 1000 },
        })
        {
          // The step that waits says what it is about, also when it never runs.
          const s = this.state.steps.at(-1)
          if (s?.state === 'checking') this.step({ ...s, text: askText(redact(e.summary)) })
        }
        this.log.write('asked', { id: e.id, by: e.by, summary: maskTyped(e.summary) })
        break
      case 'confirm_closed':
        if (this.state.question?.id === e.id) this.set({ question: null, phase: this.run ? 'executing' : 'ready' })
        break
      case 'interrupted':
        this.emit('draw', null)
        if (e.by === 'user') this.set({ phase: 'paused', detail: 'You took over, so I stopped.' })
        break
      case 'result':
        this.finishStep(e)
        break
      case 'draw':
        this.emit('draw', { kind: 'shape', ...e })
        break
      case 'voice':
        this.emit('voice', e.pcm)
        break
      case 'error':
        // Stop with nothing connected has nothing to stop.
        if (e.code === 'offline' && !this.state.connected) break
        this.problem({ code: e.code, message: e.message, fix: e.code === 'capture' ? 'privacy' : undefined })
        break
      case 'log':
        this.log.write('session', { text: maskTyped(String(e.text)) })
        break
      case 'brain':
        this.onBrain(e.type, e.data ?? {})
    }
  }

  private onBrain(type: string, d: Record<string, any>): void {
    switch (type) {
      case 'computer.label.updated':
        if (d.label === 'Thinking') this.set({ phase: this.state.steps.length ? 'planning' : 'thinking' })
        else if (d.label === 'Paused') this.set({ phase: 'paused' })
        else if (d.label === 'Listening') {
          // The task is over (or never began): settle on a final phase.
          if (this.run && this.state.phase !== 'transcribing') this.endRun(this.state.problem ? 'failed' : 'stopped')
          if (!['completed', 'paused', 'error', 'listening', 'transcribing'].includes(this.state.phase)) this.set({ phase: this.state.problem ? 'error' : 'ready' })
        }
        break
      case 'computer.safety.started':
        if (this.state.steps.some((s) => s.id === d.cmd_id)) break
        this.step({ id: d.cmd_id, line: '', text: 'Checking the next step', state: 'checking', at: Date.now() })
        this.point(d)
        break
      case 'computer.safety.finished':
        // A control the rules know needs a question goes straight to it.
        if (d.outcome === 'confirm' && !this.state.steps.some((s) => s.id === d.cmd_id)) this.step({ id: d.cmd_id, line: '', text: String(d.reason ?? ''), state: 'checking', at: Date.now() })
        if (d.outcome === 'block') this.finishStep({ ev: '', cmd_id: d.cmd_id, ok: false, error: d.reason ?? 'blocked by the safety check' })
        if (d.withdrawn) {
          this.emit('draw', null)
          if (this.state.steps.some((s) => s.id === d.cmd_id && s.state === 'checking')) this.finishStep({ ev: '', cmd_id: d.cmd_id, ok: false, error: 'not confirmed' })
        }
        break
      case 'computer.commands':
        for (const c of d.cmds ?? []) {
          const seen = this.state.steps.find((s) => s.id === c.cmd_id)
          this.step({ id: c.cmd_id, line: c.line, text: explain(c.line), state: 'running', at: seen?.at ?? Date.now() })
          this.point(c)
        }
        if (this.state.phase !== 'confirming') this.set({ phase: 'executing' })
        break
      case 'say':
        this.set({ said: String(d.text ?? '') })
        if (this.settings.value.speak) this.emit('say', String(d.text ?? ''))
        break
      case 'task.updated':
        this.onTask({ id: Number(d.task_id), title: String(d.title), state: d.state, origin: d.origin === 'model' ? 'model' : 'user' })
        break
      case 'live.state':
        this.set({ live: { on: d.on === true, provider: d.provider ?? null } })
        this.emit('talk', d.on === true ? 'live' : false)
        if (d.error) this.problem({ code: 'live', message: String(d.error), fix: 'voice' })
        break
      case 'live.transcript': {
        const t = [...this.state.transcript]
        const last = t.at(-1)
        const text = String(d.text ?? '')
        if (last && last.role === d.role && !d.final && text.startsWith(last.text)) last.text = text
        else t.push({ role: d.role, text })
        this.set({ transcript: t.slice(-40) })
        break
      }
      case 'live.activity':
        if (d.interrupted) this.emit('voice', null)
        break
      case 'error':
        this.problem({ code: String(d.code), message: String(d.message), fix: d.code === 'missing_key' ? 'models' : String(d.code).startsWith('audio') ? 'voice' : undefined })
        if (this.state.phase === 'transcribing') {
          this.run = null
          this.set({ phase: 'error' })
        }
    }
  }

  private onTask(t: Task): void {
    const tasks = this.state.tasks.filter((x) => x.id !== t.id)
    tasks.push(t)
    tasks.sort((a, b) => a.id - b.id)
    this.set({ tasks })
    if (t.state === 'active') {
      if (!this.run) this.run = { started: Date.now(), title: t.title, origin: t.origin, id: t.id }
      this.run.id = t.id
      this.run.title = t.title // a spoken request gets its words here
      this.run.origin = t.origin
      if (this.state.phase === 'transcribing') this.set({ phase: 'thinking' })
      this.set({ detail: t.title })
    } else if (this.run?.id === t.id && t.state === 'done') {
      this.endRun('done')
      this.set({ phase: 'completed' })
    } else if (this.run?.id === t.id && t.state === 'stopped') {
      this.endRun(this.state.problem ? 'failed' : 'stopped')
    }
  }

  private step(s: Step): void {
    this.set({ steps: [...this.state.steps.filter((x) => x.id !== s.id), s].slice(-60) })
  }
  private finishStep(e: HostEvent): void {
    const s = this.state.steps.find((x) => x.id === e.cmd_id)
    if (!s) return
    const error: string | undefined = e.error?.replace(/^bad_command: /, '')
    const state = e.ok ? (e.observed?.via === 'dry-run' ? 'planned' : 'done') : /declined|not confirmed/.test(error ?? '') ? 'declined' : 'failed'
    this.step({ ...s, state, error, ms: Date.now() - s.at })
  }

  /** Where the next action will land, for the overlay. */
  private point(d: Record<string, any>): void {
    const f = this.frames.get(d.frame_seq)
    if (!d.target || !f) return
    this.emit('draw', {
      kind: 'target',
      x: f.region[0]! + (d.target.x * f.region[2]!) / f.width,
      y: f.region[1]! + (d.target.y * f.region[3]!) / f.height,
      acting: this.settings.value.mode === 'drive' || this.settings.value.mode === 'background',
    })
  }

  private endRun(state: HistoryItem['state']): void {
    const r = this.run
    this.run = null
    if (!r || (!r.title && !this.state.steps.length)) return
    const s = this.settings.value
    this.history.add(
      {
        id: `${r.started}`, title: redact(r.title), origin: r.origin, mode: s.mode, app: s.app,
        model: `${s.active.vendor}:${s.active.model}`, started: r.started, ended: Date.now(), state,
        // What was typed is never kept, only how long it was.
        steps: this.state.steps.map((x) => ({ ...x, line: maskTyped(x.line), text: x.line ? explain(maskTyped(x.line)) : x.text })),
        said: redact(this.state.said),
      },
      s.keepDays,
    )
  }
}

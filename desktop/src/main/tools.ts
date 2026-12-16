// Diagnostics, speech models and app notes: short runs of the brain's own CLI.
import type { ChildProcess } from 'node:child_process'
import { release } from 'node:os'
import type { Check } from '../shared/types'
import type { Engine } from './engine'

export function checks(e: Engine): Check[] {
  const s = e.state
  const win = process.platform === 'win32'
  const build = win ? Number(release().split('.')[2]) : 0
  return [
    { name: 'Windows version', ok: win ? build >= 19041 : null, detail: win ? (build >= 19041 ? `Build ${build}.` : `Build ${build} is too old. Windows 10 version 2004 or newer is needed.`) : `This is ${process.platform}. Only a practice screen is available here.` },
    { name: 'Screen and input', ok: e.host.running, detail: e.host.running ? 'The part that sees and acts is running.' : 'The part that sees and acts is not running.' },
    { name: 'Assistant engine', ok: e.brain.running, detail: e.brain.running ? `Running on this PC only, port ${e.brain.port}.` : 'Not running.' },
    { name: 'Connection', ok: s.connected, detail: s.connected ? 'Both sides proved who they are.' : 'Not connected.' },
    { name: 'Key storage', ok: s.vaultOk, detail: s.vaultOk ? 'Keys are encrypted for your account.' : 'Encryption is not available, so keys cannot be saved.' },
    { name: 'Safety checker', ok: s.verified ? true : null, detail: s.verified ? 'A model checks risk and results, on top of the built-in rules.' : 'Only the built-in rules run. “Completed” is then not verified.' },
    { name: 'Microphone', ok: s.mic === 'granted' ? true : s.mic === 'denied' || s.mic === 'restricted' ? false : null, detail: { granted: 'Allowed.', denied: 'Windows blocks the microphone for desktop apps.' }[s.mic] ?? 'Not asked yet.' },
    { name: 'Shortcuts', ok: s.shortcutsFailed.length === 0, detail: s.shortcutsFailed.length ? `Another program already uses ${s.shortcutsFailed.join(', ')}.` : 'All registered.' },
  ]
}

const cli = (e: Engine, args: string[], onLine?: (l: string) => void, keep?: (p: ChildProcess) => void) =>
  e.brain.run(args, e.settings.value, () => undefined, onLine, keep) // these need no key

let installing: ChildProcess | null = null
export async function speechModel(e: Engine, action: 'status' | 'install' | 'remove' | 'cancel', model?: string): Promise<void> {
  if (action === 'cancel') {
    installing?.kill()
    return
  }
  if (action === 'install') {
    if (installing) return
    e.patchState({ speech: { ...e.state.speech, progress: 0, error: null } })
    let error: string | null = null
    const { code } = await cli(e, ['speech-model', 'install', '--', model!], (l) => {
      const p = /^progress ([\d.]+)/.exec(l)
      if (p) e.patchState({ speech: { ...e.state.speech, progress: Number(p[1]) } })
      if (l.startsWith('error ')) error = l.slice(6)
    }, (p) => (installing = p))
    const cancelled = (installing as ChildProcess | null)?.killed
    installing = null
    if (code !== 0 && !cancelled) error ??= 'The download did not finish.'
    e.patchState({ speech: { ...e.state.speech, progress: null, error } })
  }
  if (action === 'remove') await cli(e, ['speech-model', 'remove', '--', model!])
  const { out } = await cli(e, ['speech-model', 'status'])
  const status: Record<string, string> = {}
  for (const l of out.split('\n')) {
    const m = /^(\S+) (ready|missing)$/.exec(l.trim())
    if (m) status[m[1]!] = m[2]!
    if (l.startsWith('needs-runtime') || l.startsWith('unavailable')) status.runtime = 'missing'
  }
  e.patchState({ speech: { ...e.state.speech, status } })
}

export async function notes(e: Engine, action: 'list' | 'add' | 'remove', app?: string, text?: string): Promise<unknown> {
  // "--" so a note that starts with a dash is never read as an option.
  const args = ['notes', '--json', action, ...(action === 'list' ? [] : ['--', app ?? '']), ...(action === 'add' ? [text ?? ''] : [])]
  const { out } = await cli(e, args)
  try {
    return JSON.parse(out.trim().split('\n').at(-1)!)
  } catch {
    return { ok: false, error: 'The notes could not be read.', apps: {} }
  }
}

import { useEffect, useState } from 'react'
import type { Bridge, Phase, Request, State } from '../shared/types'

declare global {
  interface Window { tiller: Bridge }
}

/** Ask the main process. A refusal comes back as its plain message. */
export async function ask<T = unknown>(r: Request): Promise<T> {
  try {
    return (await window.tiller.request(r)) as T
  } catch (e) {
    throw new Error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
  }
}
/** For buttons whose failure the main process already shows. */
export const tell = (r: Request): void => void ask(r).catch((e) => console.error(e))
export const set = (patch: Extract<Request, { do: 'settings' }>['patch']): void => tell({ do: 'settings', patch })

export function useApp(): State | null {
  const [s, put] = useState<State | null>(null)
  useEffect(() => {
    const off = window.tiller.on('state', put)
    void window.tiller.state().then((v) => put((now) => now ?? v))
    return off
  }, [])
  return s
}

export const PHASE: Record<Phase, string> = {
  starting: 'Starting', ready: 'Ready', listening: 'Listening', transcribing: 'Writing down what you said', thinking: 'Thinking', planning: 'Planning',
  executing: 'Executing', confirming: 'Waiting for confirmation', paused: 'Paused', completed: 'Completed', error: 'Error', offline: 'Not connected',
}
export const phaseName = (s: State): string => (s.phase === 'completed' && !s.verified ? 'Completed, not verified' : PHASE[s.phase])
export const busy = (s: State): boolean => s.live.on || ['listening', 'transcribing', 'thinking', 'planning', 'executing', 'confirming'].includes(s.phase)

export const MODE: Record<State['settings']['mode'], { name: string; note: string }> = {
  'dry-run': { name: 'Dry run', note: 'Plans and shows every step. Touches nothing.' },
  background: { name: 'Background', note: 'Works through app controls. Your mouse stays yours.' },
  drive: { name: 'Drive', note: 'Uses the real mouse and keyboard. Move yours to take over.' },
  guide: { name: 'Guide', note: 'Points and explains. You do the clicking.' },
}
export const nextStep = (s: State) => s.steps.findLast((x) => x.state === 'checking' || x.state === 'running')
export const keyName = (k: string): string => k.replace('Control', 'Ctrl').split('+').join(' + ')

import { useEffect, useState } from 'react'
import { MODES, type State, type Step } from '../shared/types'
import { Glyph } from './glyph'
import { ask, busy, MODE, nextStep, phaseName, set, tell } from './lib'

const MARK: Record<Step['state'], [string, string]> = {
  checking: ['Checking', 'text-mist'], running: ['Doing', 'text-brass'], planned: ['Would do', 'text-sea'], done: ['Done', 'text-sea'], failed: ['Failed', 'text-coral'], declined: ['Not allowed', 'text-coral'],
}

export function Steps({ steps, at }: { steps: Step[]; at?: number }) {
  return (
    <ol className="relative ml-3 border-l border-rule">
      {steps.map((x, i) => (
        <li key={x.id} className={`relative py-1.5 pl-7 transition-opacity ${at !== undefined && i > at ? 'opacity-35' : ''}`}>
          <span className="absolute top-2 -left-3 grid size-6 place-items-center rounded-full border border-rule bg-deep text-[11px] text-mist tabular-nums">{i + 1}</span>
          <div className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 break-words">{x.text}</span>
            {x.ms !== undefined && <span className="text-[12px] text-mist tabular-nums">{x.ms < 1000 ? `${x.ms} ms` : `${(x.ms / 1000).toFixed(1)} s`}</span>}
            <span className={`w-20 text-right text-[12.5px] ${MARK[x.state][1]}`}>{MARK[x.state][0]}</span>
          </div>
          {x.error && <p className="text-[13px] text-coral">{x.error}</p>}
        </li>
      ))}
    </ol>
  )
}

/** What the model was shown last, with the planned points on it. */
function Shown({ s }: { s: State }) {
  const [jpeg, setJpeg] = useState<string | null>(null)
  useEffect(() => setJpeg(null), [s.settings.app, s.settings.mode])
  const marks = s.steps.flatMap((x, i) => {
    const m = /^(?:move|click|double|rightclick|drag|scroll)\s+(\d+)[\s,]+(\d+)/.exec(x.line)
    return m && s.frame ? [{ n: i + 1, x: Number(m[1]), y: Number(m[2]) }] : []
  })
  if (!s.frame) return <p className="text-[13px] text-mist">Nothing has been shared yet. Tiller looks only after you ask for something.</p>
  return (
    <div>
      <p className="text-[13px] text-mist">
        {s.frame.private ? `Only ${s.settings.app}` : `Display ${s.settings.display}`}, {s.frame.width} × {s.frame.height}, {Math.round(s.frame.bytes / 1024)} KB, at {new Date(s.frame.at).toLocaleTimeString()}
      </p>
      {jpeg && (
        <svg viewBox={`0 0 ${s.frame.width} ${s.frame.height}`} className="mt-2 w-full rounded-lg border border-rule" role="img" aria-label="The last picture that was shared, with planned points">
          <image href={`data:image/jpeg;base64,${jpeg}`} width={s.frame.width} height={s.frame.height} />
          {marks.map((m) => (
            <g key={m.n} transform={`translate(${m.x} ${m.y}) scale(${s.frame!.width / 300})`}>
              <circle r="7" fill="#e4b453" stroke="#0c1a1d" /><text y="3" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#0c1a1d">{m.n}</text>
            </g>
          ))}
        </svg>
      )}
      <button className="btn mt-2" onClick={() => void ask<string | null>({ do: 'lastFrame' }).then(setJpeg)}>{jpeg ? 'Refresh picture' : 'Show the picture'}</button>
    </div>
  )
}

export function Now({ s, go, draft, setDraft }: { s: State; go(p: string): void; draft: string; setDraft(v: string): void }) {
  const working = busy(s)
  const next = nextStep(s)
  const queued = s.tasks.filter((t) => t.state === 'queued')
  const dry = s.settings.mode === 'dry-run'
  const asked = s.tasks.find((t) => t.state === 'done')?.title ?? s.detail
  const demo = s.settings.active.vendor === 'demo'
  return (
    <div className="flex h-full flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_270px]">
        <div className="overflow-y-auto px-8 py-7">
          <div className="flex items-center gap-4">
            <Glyph phase={s.phase} size={54} />
            <div className="min-w-0 flex-1" role="status">
              <h1 className="font-display text-[24px] leading-tight font-semibold">{phaseName(s)}</h1>
              <p className="truncate text-mist">{s.detail || (s.phase === 'ready' ? 'Ask for something below, or hold your talk shortcut.' : '')}</p>
            </div>
            {working && <button className="btn btn-stop px-5 py-2" onClick={() => tell({ do: 'stop' })}>Stop</button>}
          </div>
          {next && <p className="mt-5 rounded-xl border border-brass/50 px-4 py-3 text-[15px]"><span className="mr-2 text-brass">Next</span>{next.text}</p>}
          {s.said && <p className="mt-5 max-w-[65ch] text-[16px] leading-relaxed whitespace-pre-wrap select-text">{s.said}</p>}
          {s.transcript.length > 0 && (
            <div className="mt-5 space-y-1">{s.transcript.map((t, i) => <p key={i}><span className="mr-2 text-mist">{t.role === 'user' ? 'You' : 'Tiller'}</span>{t.text}</p>)}</div>
          )}
          {s.steps.length > 0 && (
            <section className="mt-6">
              <h2 className="mb-2 text-[15px] font-semibold">{dry ? 'What it would do' : 'What it did'}</h2>
              <Steps steps={s.steps} />
              {dry && s.phase === 'completed' && !demo && (
                <button className="btn mt-4" onClick={() => (setDraft(asked), set({ mode: 'background' }))}>Switch to Background and ask again</button>
              )}
            </section>
          )}
          {queued.length > 0 && (
            <section className="mt-6">
              <h2 className="mb-2 text-[15px] font-semibold">Waiting</h2>
              {queued.map((t) => (
                <div key={t.id} className="flex items-center gap-2 border-t border-rule py-2">
                  <span className="min-w-0 flex-1 truncate">{t.title}{t.origin === 'model' && <span className="ml-2 text-[12px] text-mist">suggested</span>}</span>
                  <button className="btn" onClick={() => tell({ do: 'task', action: 'activate', id: t.id })}>Start</button>
                  <button className="btn btn-quiet" onClick={() => tell({ do: 'task', action: 'dismiss', id: t.id })}>Remove</button>
                </div>
              ))}
            </section>
          )}
        </div>
        <aside className="space-y-6 overflow-y-auto border-l border-rule px-5 py-7">
          <fieldset>
            <legend className="mb-2 font-semibold">How it works</legend>
            {MODES.map((m) => {
              const off = (m === 'drive' && !s.settings.driveEnabled) || (demo && (m === 'background' || m === 'drive'))
              return (
                <label key={m} className={`-mx-2 flex items-start gap-2.5 rounded-lg px-2 py-1.5 ${off ? 'opacity-60' : 'cursor-pointer hover:bg-deck'}`}>
                  <input type="radio" name="mode" className="mt-1 accent-sea" checked={s.settings.mode === m} disabled={off || working} onChange={() => set({ mode: m })} />
                  <span><span className="font-medium">{MODE[m].name}</span><span className="block text-[12.5px] leading-snug text-mist">{MODE[m].note}</span></span>
                </label>
              )
            })}
            {!s.settings.driveEnabled && <button className="btn btn-quiet mt-1 -ml-2 px-2" onClick={() => go('safety')}>Turn on Drive</button>}
          </fieldset>
          <section>
            <h2 className="mb-1 font-semibold">What it saw</h2>
            <Shown s={s} />
          </section>
        </aside>
      </div>
      <form className="flex gap-2.5 border-t border-rule px-8 py-4" onSubmit={(e) => {
        e.preventDefault()
        if (draft.trim()) void ask({ do: 'submit', text: draft }).then(() => setDraft(''))
      }}>
        <input className="field text-[15px]" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={4000} placeholder={demo ? 'The demo answers everything with the same short plan' : 'Open my downloads and find the newest PDF'} aria-label="What should Tiller do?" />
        {s.settings.stt.kind !== 'off' && (
          <button type="button" className={`btn ${s.phase === 'listening' ? 'btn-go' : ''}`} disabled={!s.connected} aria-pressed={s.phase === 'listening'} onClick={() => tell({ do: 'talk', on: s.phase !== 'listening' })}>{s.phase === 'listening' ? 'Send' : 'Talk'}</button>
        )}
        {s.settings.live !== 'off' && <button type="button" className="btn" disabled={!s.connected} aria-pressed={s.live.on} onClick={() => tell({ do: 'live', on: !s.live.on })}>{s.live.on ? 'End live' : 'Go live'}</button>}
        <button className="btn btn-go px-5" disabled={!s.connected || !draft.trim()}>Start</button>
      </form>
    </div>
  )
}

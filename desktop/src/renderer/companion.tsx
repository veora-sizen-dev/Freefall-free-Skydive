import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { Glyph } from './glyph'
import { ask, busy, MODE, nextStep, phaseName, tell, useApp } from './lib'
import { startVoice } from './voice'

/** The small bar at the bottom of the screen. */
export function Companion() {
  const s = useApp()
  const box = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  useEffect(startVoice, [])
  const ready = s !== null
  useEffect(() => {
    if (!box.current) return
    const o = new ResizeObserver(([e]) => tell({ do: 'size', height: Math.min(520, Math.ceil(e!.target.getBoundingClientRect().height) + 28) }))
    o.observe(box.current)
    return () => o.disconnect()
  }, [ready])
  if (!s) return null

  const working = busy(s)
  const next = nextStep(s)
  const voice = s.settings.stt.kind !== 'off'
  const listening = s.phase === 'listening'
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    void ask({ do: 'submit', text }).then(() => setText(''))
  }
  const line = s.problem?.message ?? (next ? `Next: ${next.text}` : s.said || (s.phase === 'paused' ? s.detail : ''))
  return (
    <div className="flex h-full items-end p-3.5">
      <div ref={box} className="glass w-full overflow-hidden rounded-[22px]">
        <AnimatePresence initial={false}>
          {line && (
            <motion.div key="line" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18 }}>
              <div className="flex items-start gap-3 px-4 pt-3 pb-1">
                <p className={`line-clamp-4 min-w-0 flex-1 break-words ${s.problem ? 'text-coral' : ''}`} aria-live="polite">{line}</p>
                {s.problem && (
                  <button className="btn btn-quiet -my-1 px-2" onClick={() => (s.problem!.fix ? tell({ do: 'window', action: 'main', page: s.problem!.fix }) : tell({ do: 'dismissProblem' }))}>
                    {s.problem.fix ? 'Fix it' : 'Dismiss'}
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex items-center gap-2.5 p-2.5">
          <button className="drag shrink-0 rounded-full" aria-label="Open Tiller" title="Drag to move" onDoubleClick={() => tell({ do: 'window', action: 'main' })}>
            <Glyph phase={s.phase} size={38} />
          </button>
          {working ? (
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold" role="status">{s.live.on ? 'Live conversation' : phaseName(s)}</div>
              <div className="truncate text-[12.5px] text-mist">{s.detail || MODE[s.settings.mode].name}</div>
            </div>
          ) : (
            <form onSubmit={submit} className="min-w-0 flex-1">
              <input
                className="w-full rounded-md bg-transparent px-1.5 py-1 text-[15px] placeholder:text-mist"
                value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} aria-label="What should Tiller do?"
                placeholder={s.connected ? 'What should I do?' : phaseName(s)} disabled={!s.connected}
              />
            </form>
          )}
          {s.sharing && (
            <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-brass" title={s.frame?.private ? 'Only the chosen app is shared' : 'Your screen is shared'}>
              <span className="size-2 rounded-full bg-brass" />{s.frame?.private ? 'One app' : 'Screen'}
            </span>
          )}
          {working && !listening ? (
            <button className="btn btn-stop shrink-0" onClick={() => tell({ do: 'stop' })} title="Or press Esc twice">Stop</button>
          ) : voice ? (
            <button className={`btn shrink-0 ${listening ? 'btn-go' : ''}`} disabled={!s.connected} aria-pressed={listening} onClick={() => tell({ do: 'talk', on: !listening })}>
              {listening ? 'Send' : 'Talk'}
            </button>
          ) : (
            <button className="btn btn-quiet shrink-0 px-2" onClick={() => tell({ do: 'window', action: 'main' })}>Open</button>
          )}
        </div>
      </div>
    </div>
  )
}

import { MotionConfig } from 'framer-motion'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Companion } from './companion'
import { Confirm } from './confirm'
import { tell, useApp } from './lib'
import { Now } from './now'
import { Onboarding } from './onboarding'
import { Overlay } from './overlay'
import { Diagnostics, General, History, Models, Privacy, Safety, Shortcuts, Voice } from './settings'

const PAGES = { now: 'Now', history: 'History', models: 'Models', voice: 'Voice', privacy: 'Privacy', safety: 'Safety', shortcuts: 'Shortcuts', general: 'General', diagnostics: 'Diagnostics' }
type Name = keyof typeof PAGES

function Main() {
  const s = useApp()
  const [page, setPage] = useState<Name>('now')
  const [draft, setDraft] = useState('')
  const go = (p: string) => (p in PAGES ? setPage(p as Name) : p === 'restart' && setPage('diagnostics'))
  useEffect(() => window.tiller.on('page', go), [])
  if (!s) return null
  if (!s.settings.onboarded) return <Onboarding s={s} />
  return (
    <div className="grid h-full grid-cols-[184px_minmax(0,1fr)]">
      <nav className="flex flex-col gap-0.5 bg-hull p-3" aria-label="Pages">
        <div className="px-3 pt-2 pb-4 font-display text-[18px] font-semibold">Tiller</div>
        {Object.entries(PAGES).map(([id, name]) => (
          <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id as Name)} className={`rounded-lg px-3 py-1.5 text-left ${page === id ? 'bg-deck font-semibold' : 'text-mist hover:text-foam'} ${id === 'models' || id === 'general' ? 'mt-3' : ''}`}>{name}</button>
        ))}
        <div className="mt-auto flex items-center gap-2 px-3 py-2 text-[12.5px] text-mist"><span className={`size-2 rounded-full ${s.sharing ? 'bg-brass' : 'border border-mist'}`} />{s.sharing ? 'Looking at the screen' : 'Not looking'}</div>
      </nav>
      <main className="flex min-h-0 flex-col">
        {s.problem && (
          <div role="alert" className="flex items-center gap-3 border-b border-coral/50 bg-coral/10 px-8 py-2.5">
            <p className="min-w-0 flex-1 break-words">{s.problem.message}</p>
            {s.problem.fix === 'restart' ? <button className="btn" onClick={() => tell({ do: 'reconnect' })}>Restart the engine</button> : s.problem.fix && s.problem.fix !== page && <button className="btn" onClick={() => go(s.problem!.fix!)}>Fix it</button>}
            <button className="btn btn-quiet px-2" aria-label="Dismiss" onClick={() => tell({ do: 'dismissProblem' })}>×</button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {page === 'now' && <Now s={s} go={go} draft={draft} setDraft={setDraft} />}
          {page === 'history' && <History s={s} again={(t) => (setDraft(t), setPage('now'))} />}
          {page === 'models' && <Models s={s} />}
          {page === 'voice' && <Voice s={s} />}
          {page === 'privacy' && <Privacy s={s} />}
          {page === 'safety' && <Safety s={s} />}
          {page === 'shortcuts' && <Shortcuts s={s} />}
          {page === 'general' && <General s={s} />}
          {page === 'diagnostics' && <Diagnostics s={s} />}
        </div>
      </main>
    </div>
  )
}

const view = location.hash.slice(1)
const View = { companion: Companion, overlay: Overlay, confirm: Confirm }[view] ?? Main
if (View === Main) document.body.classList.add('main-bg')
createRoot(document.getElementById('root')!).render(<MotionConfig reducedMotion="user"><View /></MotionConfig>)

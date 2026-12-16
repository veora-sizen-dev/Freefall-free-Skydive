import { useEffect, useState } from 'react'
import { explain } from '../shared/explain'
import { Glyph } from './glyph'
import { tell, useApp } from './lib'

/** One question about one action. Doing nothing means no. */
export function Confirm() {
  const q = useApp()?.question
  const [armed, arm] = useState(false)
  const [left, setLeft] = useState(0)
  useEffect(() => {
    arm(false)
    if (!q) return
    const t = setTimeout(() => arm(true), 600)
    const tick = () => setLeft(Math.max(0, Math.ceil((q.until - Date.now()) / 1000)))
    tick()
    const i = setInterval(tick, 500)
    return () => (clearTimeout(t), clearInterval(i))
  }, [q?.id])
  if (!q) return null
  return (
    <div className="flex h-full items-start p-4">
      <section className="glass w-full rounded-2xl border-brass/60 p-5" role="alertdialog" aria-labelledby="ask" aria-describedby="what">
        <div className="flex items-center gap-3">
          <Glyph phase="confirming" size={34} />
          <h1 id="ask" className="font-display text-[19px] font-semibold">Allow this?</h1>
          <span className="ml-auto text-mist tabular-nums">{left} s</span>
        </div>
        <p id="what" className="mt-3 max-h-28 overflow-y-auto text-[15px] break-words select-text">{q.summary}</p>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          {q.target && (<><dt className="text-mist">Where</dt><dd className="truncate">{q.target}</dd></>)}
          {q.line && (<><dt className="text-mist">Action</dt><dd className="truncate">{explain(q.line)}</dd></>)}
        </dl>
        <div className="mt-5 flex gap-2.5">
          <button className="btn flex-1 py-2" onClick={() => tell({ do: 'answer', id: q.id, approved: false })}>Don’t allow</button>
          <button className="btn btn-act flex-1 py-2" disabled={!armed} onClick={() => tell({ do: 'answer', id: q.id, approved: true })}>Allow once</button>
        </div>
        <p className="mt-3 text-center text-[12px] text-mist">Ctrl + Shift + N refuses, Ctrl + Shift + Y allows. No answer means no.</p>
      </section>
    </div>
  )
}

import { useState } from 'react'
import type { State } from '../shared/types'
import { vendor } from '../shared/catalog'
import { Glyph } from './glyph'
import { keyName, set, tell } from './lib'
import { ModelPicker } from './settings'
import { Toggle } from './ui'

export function Onboarding({ s }: { s: State }) {
  const [step, go] = useState(0)
  const [seen, agree] = useState(false)
  const v = vendor(s.settings.active.vendor)
  const missing = v.keyRequired && !s.keys[v.id]
  const pages = [
    {
      title: 'Tell your PC what you want', ok: true,
      body: <div className="space-y-4 text-[16px] leading-relaxed"><p>Type or say a request. Tiller looks at the screen, plans the steps and shows each one before it happens.</p><p>It starts in Dry run, where it plans and touches nothing. You decide when that changes.</p></div>,
    },
    {
      title: 'What it needs to see and hear', ok: seen,
      body: (
        <div className="space-y-5">
          <div><h2 className="font-semibold">Your screen</h2><p className="text-mist">While it works on a request, pictures of the screen go to the model you choose next. Between requests it looks at nothing. You can limit it to one app under Privacy.</p></div>
          <div><h2 className="font-semibold">Your microphone</h2><p className="text-mist">Off until you turn voice on. Then it is open only while you hold {keyName(s.settings.shortcuts.talk)} or press Talk.</p><button className="btn mt-2" onClick={() => tell({ do: 'openPanel', panel: 'microphone' })}>Windows microphone settings</button></div>
          <div><h2 className="font-semibold">Controls in other apps</h2><p className="text-mist">Windows gives every desktop app this, so there is no switch. Tiller cannot control apps that run as administrator.</p></div>
          <Toggle label="I understand that the screen is shared while Tiller works" on={seen} set={agree} />
        </div>
      ),
    },
    { title: 'Choose a model', ok: !missing, body: <div className="space-y-4"><p className="text-mist">Start with the offline demo if you only want to look around.</p><ModelPicker s={s} /></div> },
    {
      title: 'How to stop it', ok: true,
      body: <div className="space-y-4 text-[16px] leading-relaxed"><p><kbd className="rounded-md border border-mist/60 px-2 py-0.5 font-mono text-[14px]">Esc</kbd> <kbd className="rounded-md border border-mist/60 px-2 py-0.5 font-mono text-[14px]">Esc</kbd> within one second stops everything, in any program.</p><p>Before it sends, deletes, buys, installs or signs in to anything, it asks you. No answer means no.</p></div>,
    },
  ]
  const p = pages[step]!
  return (
    <div className="grid h-full grid-cols-[300px_1fr]">
      <div className="flex flex-col items-center justify-center gap-6 bg-hull">
        <Glyph phase={(['ready', 'listening', 'planning', 'paused'] as const)[step]!} size={168} />
        <span className="font-display text-[22px] font-semibold">Tiller</span>
      </div>
      <div className="flex min-h-0 flex-col px-12 py-10">
        <h1 className="font-display text-[30px] leading-tight font-semibold">{p.title}</h1>
        <div className="mt-6 -mr-4 min-h-0 max-w-[600px] flex-1 overflow-y-auto pr-4 pb-2 pl-0.5">{p.body}</div>
        <div className="flex items-center gap-2.5 pt-5">
          <span className="flex-1 text-mist">{step + 1} of {pages.length}</span>
          {step > 0 && <button className="btn btn-quiet" onClick={() => go(step - 1)}>Back</button>}
          <button className="btn btn-go px-6 py-2" disabled={!p.ok} onClick={() => (step < pages.length - 1 ? go(step + 1) : set({ onboarded: true }))}>{step < pages.length - 1 ? 'Continue' : 'Start using Tiller'}</button>
        </div>
      </div>
    </div>
  )
}

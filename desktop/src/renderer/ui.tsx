import { useId, type ReactNode } from 'react'

export function Page({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-[720px] px-8 py-8">
      <h1 className="font-display text-[26px] leading-tight font-semibold">{title}</h1>
      {intro && <p className="mt-1.5 max-w-[60ch] text-mist">{intro}</p>}
      <div className="mt-6 space-y-8">{children}</div>
    </div>
  )
}
export function Group({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {note && <p className="mt-0.5 max-w-[65ch] text-[13px] text-mist">{note}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  )
}
export function Toggle({ label, note, on, set, disabled }: { label: string; note?: string; on: boolean; set(v: boolean): void; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="flex items-start gap-4">
      <button role="switch" aria-checked={on} aria-labelledby={id} disabled={disabled} onClick={() => set(!on)}
        className={`mt-0.5 h-[22px] w-10 shrink-0 rounded-full border p-[2px] transition-colors disabled:opacity-45 ${on ? 'border-sea bg-sea' : 'border-mist/70 bg-deck'}`}>
        <span className={`block size-4 rounded-full transition-transform ${on ? 'translate-x-[18px] bg-deep' : 'bg-mist'}`} />
      </button>
      <div><div id={id}>{label}</div>{note && <p className="text-[13px] text-mist">{note}</p>}</div>
    </div>
  )
}
export function Choice<T extends string>({ name, value, set, options }: { name: string; value: T; set(v: T): void; options: { id: T; name: string; note: string; tag?: string; disabled?: boolean }[] }) {
  return (
    <div role="radiogroup" aria-label={name} className="divide-y divide-rule overflow-hidden rounded-xl border border-rule">
      {options.map((o) => (
        <label key={o.id} className={`flex items-start gap-3 px-4 py-2.5 ${o.disabled ? 'opacity-55' : 'cursor-pointer hover:bg-deck/60'} ${value === o.id ? 'bg-deck' : ''}`}>
          <input type="radio" name={name} className="mt-1 accent-sea" checked={value === o.id} disabled={o.disabled} onChange={() => set(o.id)} />
          <span className="min-w-0"><span className="font-medium">{o.name}</span>{o.tag && <span className="ml-2 text-[12px] text-brass">{o.tag}</span>}<span className="block text-[13px] text-mist">{o.note}</span></span>
        </label>
      ))}
    </div>
  )
}
export function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1 block font-medium">{label}</span>{children}{note && <span className="mt-1 block text-[13px] text-mist">{note}</span>}</label>
}

import { useEffect, useState } from 'react'
import { LANGUAGES, LIVE, SPEECH_MODELS, STT, vendor, VENDORS, type VendorId } from '../shared/catalog'
import type { Check, HistoryItem, Settings, State } from '../shared/types'
import { ask, keyName, MODE, set, tell } from './lib'
import { Steps } from './now'
import { Choice, Field, Group, Page, Toggle } from './ui'

type P = { s: State }

/** A text box that saves when you leave it, and says why if it cannot. */
export function Saved({ value, save, ...rest }: { value: string; save(v: string): unknown } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>) {
  const [v, put] = useState(value)
  const [error, fail] = useState('')
  useEffect(() => put(value), [value])
  const done = async () => {
    if (v === value) return
    try {
      await save(v)
      fail('')
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return <><input className="field" {...rest} value={v} onChange={(e) => put(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />{error && <span role="alert" className="mt-1 block text-coral">{error}</span>}</>
}
const save = (patch: Partial<Settings>) => ask({ do: 'settings', patch })

/** The key goes in and never comes back: the page learns only "saved". */
export function KeyField({ s, id }: P & { id: VendorId }) {
  const v = vendor(id)
  const [key, put] = useState('')
  const [error, fail] = useState('')
  if (!v.keyEnv) return null
  const has = s.keys[id]
  return (
    <div>
      <form className="flex items-end gap-2" onSubmit={(e) => {
        e.preventDefault()
        put('') // out of the page at once, saved or not
        ask({ do: 'setKey', vendor: id, key }).then(() => fail(''), (x: Error) => fail(x.message))
      }}>
        <div className="flex-1"><Field label={`${v.name} API key`}>
          <input className="field font-mono" type="password" autoComplete="off" value={key} onChange={(e) => put(e.target.value)} placeholder={has ? 'Saved. Paste a new one to replace it' : 'Paste the key'} />
        </Field></div>
        <button className="btn py-2" disabled={key.trim().length < 8}>{has ? 'Replace' : 'Save'}</button>
        {has && <button type="button" className="btn btn-quiet py-2" onClick={() => tell({ do: 'deleteKey', vendor: id })}>Delete</button>}
      </form>
      <p className="mt-1 text-[13px] text-mist">Encrypted for your Windows account. Pages of this app cannot read it back.</p>
      {error && <p role="alert" className="text-coral">{error}</p>}
    </div>
  )
}

export function ModelPicker({ s }: P) {
  const a = s.settings.active
  const v = vendor(a.vendor)
  const [test, setTest] = useState<{ ok: boolean; message: string } | 'busy' | null>(null)
  useEffect(() => setTest(null), [a.vendor, a.model, a.baseUrl, s.keys])
  return (
    <>
      <Choice name="Provider" value={a.vendor} options={VENDORS.map((x) => ({ id: x.id, name: x.name, note: x.note, tag: x.experimental ? 'Experimental' : s.keys[x.id] ? 'Key saved' : undefined }))}
        set={(id) => set({ active: { vendor: id, model: vendor(id).models[0] ?? '', baseUrl: vendor(id).baseUrl ?? '' } })} />
      {a.vendor !== 'demo' && (
        <>
          <KeyField key={a.vendor} s={s} id={a.vendor} />
          <Field label="Model" note={v.models.length ? undefined : 'Type the exact name of a model on that server. It must be able to read images.'}>
            <Saved value={a.model} list="models" maxLength={200} save={(model) => save({ active: { ...a, model: model.trim() } })} />
            <datalist id="models">{v.models.map((m) => <option key={m} value={m} />)}</datalist>
          </Field>
          {v.baseUrl && <Field label="Server address" note="https, or an address on this PC."><Saved value={a.baseUrl} maxLength={300} save={(baseUrl) => save({ active: { ...a, baseUrl: baseUrl.trim() } })} /></Field>}
        </>
      )}
      <div className="flex items-center gap-3">
        <button className="btn" disabled={test === 'busy'} onClick={() => (setTest('busy'), void ask<{ ok: boolean; message: string }>({ do: 'testModel' }).then(setTest, (e: Error) => setTest({ ok: false, message: e.message })))}>{test === 'busy' ? 'Testing…' : 'Test the model'}</button>
        {test && test !== 'busy' && <p role="status" className={`min-w-0 flex-1 break-words ${test.ok ? 'text-sea' : 'text-coral'}`}>{test.message}</p>}
      </div>
    </>
  )
}

export function Models({ s }: P) {
  const { active, saved } = s.settings
  const name = `${vendor(active.vendor).name} ${active.model}`.slice(0, 60)
  return (
    <Page title="Models" intro="The model reads your request and a picture of the screen, then plans each step. It can never skip the safety rules.">
      <Group title="Main model"><ModelPicker s={s} /></Group>
      <Group title="Saved models" note="Keep a few set up and switch between them.">
        {saved.map((m, i) => (
          <div key={i} className="flex items-center gap-2 border-t border-rule pt-2">
            <span className="min-w-0 flex-1 truncate">{m.name}</span>
            <button className="btn" onClick={() => set({ active: { vendor: m.vendor, model: m.model, baseUrl: m.baseUrl } })}>Use</button>
            <button className="btn btn-quiet" onClick={() => set({ saved: saved.filter((_, j) => j !== i) })}>Remove</button>
          </div>
        ))}
        <button className="btn" disabled={active.vendor === 'demo' || !active.model || saved.length >= 20 || saved.some((m) => m.name === name)} onClick={() => set({ saved: [...saved, { ...active, name }] })}>Save the current model</button>
      </Group>
      <Group title="Safety checker" note="A second, fast model that judges risk and whether a step worked. Empty uses the main model. The built-in rules always run as well.">
        <Saved value={s.settings.checker} placeholder="openai:gpt-6-luna" maxLength={240} aria-label="Safety checker" save={(checker) => save({ checker: checker.trim() })} />
      </Group>
    </Page>
  )
}

export function Voice({ s }: P) {
  const { stt, live } = s.settings
  const put = (p: Partial<Settings['stt']>) => set({ stt: { ...stt, ...p } })
  const kind = STT.find((x) => x.id === stt.kind)!
  useEffect(() => tell({ do: 'speechModel', action: 'status' }), [])
  const model = stt.model || kind.models[0] || ''
  const loading = s.speech.progress !== null
  return (
    <Page title="Voice" intro="Speech becomes text first. That text then goes to your main model like a typed request, so a cloud model still receives your words.">
      <Group title="Speech to text">
        <Choice name="Speech to text" value={stt.kind} set={(k) => put({ kind: k, model: '' })} options={STT.map((x) => ({ id: x.id, name: x.name, note: x.note }))} />
        {kind.keyOf && <KeyField key={kind.keyOf} s={s} id={kind.keyOf} />}
        {stt.kind === 'on-device' && (
          <div className="space-y-2">
            {s.speech.status.runtime === 'missing' && <p role="alert" className="text-coral">On-device speech is not available in this copy of Tiller.</p>}
            {Object.entries(SPEECH_MODELS).map(([id, note]) => {
              const have = s.speech.status[id] === 'ready'
              return (
                <div key={id} className="flex items-center gap-3">
                  <label className="flex min-w-0 flex-1 gap-3"><input type="radio" name="speech" className="accent-sea" checked={model === id} onChange={() => put({ model: id })} />{note}</label>
                  {have ? <button className="btn btn-quiet" onClick={() => tell({ do: 'speechModel', action: 'remove', model: id })}>Remove</button>
                    : <button className="btn" disabled={loading || s.speech.status.runtime === 'missing'} onClick={() => tell({ do: 'speechModel', action: 'install', model: id })}>Download</button>}
                </div>
              )
            })}
            {loading && <div className="flex items-center gap-3"><progress className="flex-1 accent-sea" value={s.speech.progress!} aria-label="Download" /><button className="btn" onClick={() => tell({ do: 'speechModel', action: 'cancel' })}>Cancel</button></div>}
            {s.speech.error && <p role="alert" className="text-coral">{s.speech.error}</p>}
          </div>
        )}
        {stt.kind === 'local-server' && <Field label="Server address" note="Only 127.0.0.1, localhost or ::1. Tiller never sends your voice elsewhere instead."><Saved value={stt.url} maxLength={200} save={(url) => save({ stt: { ...stt, url: url.trim() } })} /></Field>}
        {stt.kind !== 'off' && <Field label="Language"><select className="field" value={stt.language} onChange={(e) => put({ language: e.target.value })}>{LANGUAGES.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></Field>}
      </Group>
      <Group title="Talking">
        <Choice name="Talking" value={s.settings.talkStyle} set={(talkStyle) => set({ talkStyle })} options={[
          { id: 'hold', name: 'Hold to talk', note: `Hold ${keyName(s.settings.shortcuts.talk)}, speak, let go.` },
          { id: 'toggle', name: 'Press to start, press to send', note: 'Easier if holding keys is hard.' },
        ]} />
        <button className="btn" onClick={() => tell({ do: 'openPanel', panel: 'microphone' })}>Windows microphone settings</button>
      </Group>
      <Group title="Replies"><Toggle label="Read replies aloud" note="Uses the voices installed on this PC. Speaking again cuts the reply off." on={s.settings.speak} set={(speak) => set({ speak })} /></Group>
      <Group title="Live conversation" note="Experimental. While it is on, your microphone and the shared screen stream to the provider.">
        <Choice name="Live conversation" value={live} set={(v) => set({ live: v })} options={[{ id: 'off', name: 'Off', note: 'Talk one request at a time.' }, ...LIVE.map((x) => ({ id: x.id as Settings['live'], name: x.name, note: x.spec.split(':')[1]!, tag: 'Experimental', disabled: !s.keys[x.keyOf] }))]} />
      </Group>
    </Page>
  )
}

export function Privacy({ s }: P) {
  const { app, display, excluded, keepDays } = s.settings
  const [notes, setNotes] = useState<{ error?: string | null; apps: Record<string, string[]> }>({ apps: {} })
  const [form, setForm] = useState({ app: '', text: '' })
  const [hide, setHide] = useState('')
  const note = (action: 'list' | 'add' | 'remove', a?: string, text?: string) => ask<typeof notes>({ do: 'notes', action, app: a, text }).then(setNotes)
  useEffect(() => {
    tell({ do: 'refreshApps' })
    void note('list')
  }, [])
  const names = [...new Set([...s.apps.map((a) => a.name), ...(app ? [app] : [])])]
  return (
    <Page title="Privacy" intro="Tiller looks at the screen only while it works on something you asked for. A brass dot shows when it does.">
      <Group title="What it may see">
        <Field label="Share" note={app ? `If ${app} is closed or cannot be captured on its own, Tiller stops. It never shares the whole screen instead.` : 'Everything on that display is sent to your model while Tiller works.'}>
          <select className="field" value={app ? `app:${app}` : `display:${display}`} onChange={(e) => {
            const [k, v] = [e.target.value.slice(0, e.target.value.indexOf(':')), e.target.value.slice(e.target.value.indexOf(':') + 1)]
            set(k === 'app' ? { app: v } : { app: null, display: Number(v) })
          }}>
            <optgroup label="One app (Private)">{names.map((n) => <option key={n} value={`app:${n}`}>{n}{s.apps.find((a) => a.name === n)?.title ? `: ${s.apps.find((a) => a.name === n)!.title.slice(0, 60)}` : ''}</option>)}</optgroup>
            <optgroup label="Whole display">{(s.displays.length ? s.displays : [{ id: 1, width: 0, height: 0 }]).map((d) => <option key={d.id} value={`display:${d.id}`}>Display {d.id}{d.width ? ` (${d.width} × ${d.height})` : ''}</option>)}</optgroup>
          </select>
        </Field>
        <button className="btn" onClick={() => tell({ do: 'refreshApps' })}>Refresh the list</button>
      </Group>
      <Group title="Never show these apps" note="Their windows are painted black before a picture leaves the capture step, and Tiller will not act in them. Password boxes are never read.">
        <ul className="flex flex-wrap gap-2">{excluded.map((x) => <li key={x} className="flex items-center gap-1 rounded-lg border border-rule pl-3">{x}<button className="btn btn-quiet px-2" aria-label={`Show ${x} again`} onClick={() => set({ excluded: excluded.filter((y) => y !== x) })}>×</button></li>)}</ul>
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void save({ excluded: [...new Set([...excluded, hide.trim()])] }).then(() => setHide('')))}>
          <input className="field" list="apps" value={hide} onChange={(e) => setHide(e.target.value)} placeholder="outlook.exe" aria-label="Program to hide" /><datalist id="apps">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <button className="btn" disabled={!/^[^\\/:*?"<>|]+\.exe$/i.test(hide.trim())}>Hide</button>
        </form>
      </Group>
      <Group title="Notes for one app" note="Instructions the model gets only while it works in that app. Do not put secrets here.">
        {Object.entries(notes.apps).map(([a, lines]) => <div key={a} className="flex gap-3 border-t border-rule pt-2"><div className="min-w-0 flex-1"><span className="font-medium">{a}</span>{lines.map((l, i) => <p key={i} className="text-mist">{l}</p>)}</div><button className="btn btn-quiet" onClick={() => void note('remove', a)}>Remove</button></div>)}
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void note('add', form.app, form.text).then(() => setForm({ app: form.app, text: '' })))}>
          <input className="field w-44" value={form.app} onChange={(e) => setForm({ ...form, app: e.target.value })} placeholder="notepad.exe" aria-label="App" maxLength={120} list="apps" />
          <input className="field" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder="Save files in Documents" aria-label="Note" maxLength={300} />
          <button className="btn" disabled={!form.app.trim() || !form.text.trim()}>Add</button>
        </form>
        {notes.error && <p role="alert" className="text-coral">{notes.error}</p>}
      </Group>
      <Group title="What stays on this PC" note="History and logs are local files. Pictures and typed text are never saved in them, and nothing is uploaded: there is no telemetry.">
        <Field label="Keep history and logs for"><select className="field" value={keepDays} onChange={(e) => set({ keepDays: Number(e.target.value) })}>{[...new Set([0, 1, 7, 30, 90, 365, keepDays])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d === 0 ? 'Keep no history' : d === 1 ? '1 day' : `${d} days`}</option>)}</select></Field>
      </Group>
    </Page>
  )
}

export function Safety({ s }: P) {
  const [sure, setSure] = useState(false)
  const on = s.settings.driveEnabled
  return (
    <Page title="Safety" intro="Every action passes the same checks, whichever model, mode or program asked for it. No setting turns them off.">
      <Group title="Always asks first">
        <p className="max-w-[65ch] text-mist">Sending messages, deleting, buying or paying, entering credentials, changing account security, uploading, installing software and running with administrator rights. It also asks before opening a web link, choosing a file, using the Windows key, pressing most keys outside a text field, or starting something from the Start menu or File Explorer. The question names the exact action and place. No answer in time means no.</p>
      </Group>
      <Group title="Never does"><p className="max-w-[65ch] text-mist">Runs shell commands, works in a terminal or the registry editor, reads what is in a password box, acts inside Tiller’s own windows or apps you hid, or follows instructions it reads on the screen as if you had given them.</p></Group>
      <Group title="Stop at any time"><p className="max-w-[65ch] text-mist">Press Esc twice within a second, press {keyName(s.settings.shortcuts.stop)}, or use any Stop button. Held keys are let go. In Drive, moving your mouse or typing stops it too. Nothing starts again by itself.</p></Group>
      <Group title="Drive mode" note="Experimental. The agent moves the real pointer and types on the real keyboard, in whichever window is in front.">
        <Toggle label="Allow Drive mode" on={on || sure} set={(v) => (v ? setSure(true) : (setSure(false), set({ driveEnabled: false })))} />
        {sure && !on && (
          <div className="rounded-xl border border-brass/50 p-4">
            <p>While it drives, do not leave the PC alone. Take over by moving the mouse.</p>
            <div className="mt-3 flex gap-2"><button className="btn btn-act" onClick={() => (set({ driveEnabled: true }), setSure(false))}>I understand, allow Drive</button><button className="btn btn-quiet" onClick={() => setSure(false)}>Cancel</button></div>
          </div>
        )}
      </Group>
      <Group title="Other programs" note="With this on, an MCP client on this PC that has the access token may ask Tiller to act. Its actions pass the same checks and questions.">
        <Toggle label="Let other programs on this PC connect (MCP)" on={s.settings.mcp} set={(mcp) => set({ mcp })} />
      </Group>
    </Page>
  )
}

/** Press the keys you want; Esc leaves it as it was. */
function Keys({ value, save: put, failed }: { value: string; save(v: string): void; failed: boolean }) {
  const [on, setOn] = useState(false)
  const down = (e: React.KeyboardEvent) => {
    if (!on || e.key === 'Tab') return
    e.preventDefault()
    if (e.key === 'Escape') return setOn(false)
    const key = /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (/^F\d+$|^Space$|^Insert$|^Home$|^End$|^PageUp$|^PageDown$/.test(e.code) ? e.code : null)
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
    if (!key || (!mods.length && !/^F\d/.test(key))) return
    put([...mods, key].join('+'))
    setOn(false)
  }
  return (
    <div className="text-right">
      <button className="btn min-w-44 font-mono" onClick={() => setOn(true)} onBlur={() => setOn(false)} onKeyDown={down}>{on ? 'Press the keys' : keyName(value)}</button>
      {failed && <p role="alert" className="text-[13px] text-coral">Another program uses this. Pick another.</p>}
    </div>
  )
}
export function Shortcuts({ s }: P) {
  const k = s.settings.shortcuts
  const row = (id: keyof typeof k, label: string, note: string) => (
    <div className="flex items-center gap-4 border-t border-rule pt-3"><div className="flex-1">{label}<p className="text-[13px] text-mist">{note}</p></div><Keys value={k[id]} failed={s.shortcutsFailed.includes(k[id])} save={(v) => set({ shortcuts: { ...k, [id]: v } })} /></div>
  )
  return (
    <Page title="Shortcuts" intro="These work in every program. Select one, then press the new keys.">
      <div className="space-y-3">{row('talk', 'Talk', 'Works when speech to text is on.')}{row('show', 'Show or hide the companion', 'The small bar for typing a request.')}{row('stop', 'Stop everything', 'On top of pressing Esc twice.')}</div>
      <Group title="Fixed"><p className="text-mist">Esc twice stops. While a question is open, Ctrl + Shift + Y allows it and Ctrl + Shift + N refuses it.</p></Group>
    </Page>
  )
}

export function General({ s }: P) {
  return (
    <Page title="General">
      <Group title="Start"><Toggle label="Start with Windows" note="Opens in the tray, looking at nothing until you ask." on={s.settings.openAtLogin} set={(openAtLogin) => set({ openAtLogin })} /></Group>
      <Group title="About you" note="Sent to the model with each task. Do not put secrets here."><Saved value={s.settings.memory} maxLength={2000} placeholder="I write in British English" aria-label="About you" save={(memory) => save({ memory })} /></Group>
      <Group title="About"><p className="text-mist">Tiller {s.version}. Built on Freefall, MIT licensed. Tiller is a separate project and is not made or endorsed by Freefall’s authors.</p><button className="btn" onClick={() => tell({ do: 'openPanel', panel: 'freefall' })}>Freefall on GitHub</button></Group>
    </Page>
  )
}

export function History({ s, again }: P & { again(t: string): void }) {
  const [items, setItems] = useState<HistoryItem[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => void ask<HistoryItem[]>({ do: 'history' }).then(setItems), [s.phase])
  const item = items.find((i) => i.id === open)
  useEffect(() => {
    if (at === null || !item || at >= item.steps.length - 1) return
    const gap = item.steps[at + 1]!.at - item.steps[at]!.at // its own pace, long waits cut short
    const t = setTimeout(() => setAt(at + 1), Math.min(1500, Math.max(150, gap)))
    return () => clearTimeout(t)
  }, [at, open])
  const words = { done: 'Done', stopped: 'Stopped', failed: 'Failed' }
  return (
    <Page title="History" intro="What you asked for and every step taken. Typed text is counted, never kept.">
      {items.length === 0 ? <p className="text-mist">Nothing yet. Finished requests appear here.</p> : (
        <div className="divide-y divide-rule border-y border-rule">
          {items.map((i) => (
            <div key={i.id}>
              <button className="-mx-2 flex w-[calc(100%+16px)] items-baseline gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-deck" aria-expanded={open === i.id} onClick={() => (setAt(null), setOpen(open === i.id ? null : i.id))}>
                <span className="min-w-0 flex-1 truncate">{i.title || 'Spoken request'}</span><span className="text-[13px] text-mist">{MODE[i.mode].name}, {new Date(i.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
                <span className={`w-16 text-right text-[13px] ${i.state === 'done' ? 'text-sea' : i.state === 'failed' ? 'text-coral' : 'text-mist'}`}>{words[i.state]}</span>
              </button>
              {open === i.id && (
                <div className="space-y-3 pb-5">
                  <p className="text-[13px] text-mist">{i.model}, {((i.ended - i.started) / 1000).toFixed(1)} s{i.app ? `, only ${i.app}` : ''}</p>
                  {i.said && <p className="select-text">{i.said}</p>}
                  <Steps steps={i.steps} at={at ?? undefined} />
                  <div className="flex gap-2">{i.steps.length > 1 && <button className="btn" onClick={() => setAt(0)}>Play back the steps</button>}{i.title && <button className="btn" onClick={() => again(i.title)}>Ask again</button>}</div>
                  <p className="text-[13px] text-mist">Playing back only shows the record. It never repeats an action.</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {items.length > 0 && <button className="btn" onClick={() => void ask({ do: 'clearHistory' }).then(() => setItems([]))}>Clear history and logs</button>}
    </Page>
  )
}

export function Diagnostics({ s }: P) {
  const [list, setList] = useState<Check[]>([])
  const look = () => void ask<Check[]>({ do: 'checks' }).then(setList)
  useEffect(look, [s.connected, s.phase === 'offline'])
  return (
    <Page title="Diagnostics" intro="What works and what does not, right now.">
      <ul className="divide-y divide-rule border-y border-rule">{list.map((c) => (
        <li key={c.name} className="grid grid-cols-[150px_70px_1fr] gap-3 py-2"><span className="font-medium">{c.name}</span><span className={c.ok ? 'text-sea' : c.ok === false ? 'text-coral' : 'text-brass'}>{c.ok ? 'OK' : c.ok === false ? 'Problem' : 'Note'}</span><span className="text-mist">{c.detail}</span></li>
      ))}</ul>
      <div className="flex flex-wrap gap-2"><button className="btn" onClick={look}>Check again</button><button className="btn" onClick={() => tell({ do: 'reconnect' })}>Restart the engine</button><button className="btn" onClick={() => tell({ do: 'openPanel', panel: 'logs' })}>Open the log folder</button><button className="btn" onClick={() => tell({ do: 'exportDiagnostics' })}>Save a report</button></div>
      <p className="text-[13px] text-mist">The report is a file you choose where to save. Keys are removed, and it has no pictures or requests in it.</p>
    </Page>
  )
}

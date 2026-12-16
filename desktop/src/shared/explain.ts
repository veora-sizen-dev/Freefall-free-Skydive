/** The brain's question, `press #2 (button "Delete")`, as `Press button "Delete"`. */
export const askText = (summary: string): string =>
  summary.replace(/^(\w)(\w*) #\d+ \((.+)\)$/s, (_, a: string, b: string, what: string) => `${a.toUpperCase()}${b} ${what}`)

/** A command line in plain words, for people. */
export function explain(line: string): string {
  const s = line.trim()
  const m = /^([a-z_]+)\s*(.*)$/is.exec(s)
  if (!m) return s
  const verb = m[1]!.toLowerCase()
  const rest = m[2]!.trim()
  const el = /^#(\d+)/.exec(rest)
  const xy = /^(-?\d+)[\s,]+(-?\d+)/.exec(rest)
  const quoted = /["'](.*)["']\s*$/s.exec(rest)?.[1]
  const at = el ? `control ${el[1]}` : xy ? `${xy[1]}, ${xy[2]}` : ''
  const short = (t: string) => (t.length > 60 ? t.slice(0, 57) + '…' : t)
  switch (verb) {
    case 'click': return `${/\bright\b/.test(rest) ? 'Right-click' : /\bx2\b/.test(rest) ? 'Double-click' : el ? 'Press' : 'Click'} ${at}`
    case 'rightclick': case 'right_click': return `Right-click ${at}`
    case 'double': case 'doubleclick': case 'double_click': case 'dblclick': return `Double-click ${at}`
    case 'move': case 'hover': case 'mouse_move': return `Move to ${at}`
    case 'drag': {
      const n = rest.match(/-?\d+/g) ?? []
      return `Drag from ${n[0]}, ${n[1]} to ${n[2]}, ${n[3]}`
    }
    case 'scroll': {
      const n = (rest.match(/-?\d+/g) ?? []).map(Number)
      return (n[3] ?? 0) !== 0 ? `Scroll ${n[3]! > 0 ? 'down' : 'up'}` : `Scroll ${(n[2] ?? 0) > 0 ? 'right' : 'left'}`
    }
    case 'type': case 'write': return /\(\d+ characters\)/.test(rest) ? `Type text ${rest.replace(/^#\d+\s*/, '')}` : `Type “${short(quoted ?? rest)}”`
    case 'press': case 'key': case 'hotkey': case 'keypress': return el ? `Press ${at}` : `Press ${rest.split('+').map((k) => k.trim()).map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' + ')}`
    case 'hold': return `Hold ${rest}`
    case 'release': return rest === 'all' ? 'Let go of all keys' : `Let go of ${rest}`
    case 'focus': return `Focus ${at}`
    case 'wait': case 'sleep': return `Wait ${rest} ms`
    case 'open': return `Open ${quoted ?? rest}`
    case 'say': return 'Reply'
    case 'done': case 'finish': return 'Finish'
    case 'inspect': return 'Look closer'
    case 'note': return 'Make a note'
    case 'task': return 'Update the task list'
    case 'clear': case 'erase': return 'Clear drawings'
    case 'answer': case 'card': return 'Show an answer'
    default: return `Point out ${quoted ?? 'something on screen'}`
  }
}

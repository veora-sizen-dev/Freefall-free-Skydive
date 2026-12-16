import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useState } from 'react'

type Args = Record<string, any>
interface Shape { kind: 'shape'; verb: string; args: Args; rect: number[] | null; x: number; y: number; sx: number; sy: number }
interface Target { kind: 'target'; x: number; y: number; acting: boolean }
const COLORS: Record<string, string> = { mint: '#72d6b6', red: '#ff6b5e', yellow: '#ffd84d', blue: '#5aa9ff', purple: '#b58cff', green: '#5fd07a', orange: '#ff9f43' }

let n = 0
/** What Tiller draws over the screen. It takes no clicks and is not captured. */
export function Overlay() {
  const [shapes, setShapes] = useState<(Shape & { key: number })[]>([])
  const [target, setTarget] = useState<Target | null>(null)
  useEffect(() => window.tiller.on('draw', (d: Shape | Target | null) => {
    if (!d) return setShapes([]), setTarget(null)
    if (d.kind === 'target') return setTarget(d)
    if (d.verb === 'clear') return setShapes([])
    if (d.verb === 'erase') return setShapes((s) => (d.args.id ? s.filter((x) => x.args.id !== d.args.id) : []))
    setShapes((s) => [...s.filter((x) => !d.args.id || x.args.id !== d.args.id), { ...d, key: n++ }].slice(-40))
  }), [])
  return (
    <svg className="h-full w-full" aria-hidden="true">
      <AnimatePresence>
        {shapes.map((s) => (
          <motion.g key={s.key} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}><Draw s={s} /></motion.g>
        ))}
        {target && (
          <motion.g key="target" initial={{ opacity: 0, x: target.x, y: target.y }} animate={{ opacity: 1, x: target.x, y: target.y }} exit={{ opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 26 }}>
            <circle r="15" fill="none" stroke={target.acting ? '#e4b453' : '#72d6b6'} strokeWidth="3" />
            <circle r="3.5" fill={target.acting ? '#e4b453' : '#72d6b6'} />
          </motion.g>
        )}
      </AnimatePresence>
    </svg>
  )
}

function Draw({ s }: { s: Shape }) {
  const a = s.args
  const X = (v: number) => s.x + v * s.sx
  const Y = (v: number) => s.y + v * s.sy
  const color = COLORS[a.color] ?? a.color ?? '#e4b453'
  const line = { fill: 'none', stroke: color, strokeWidth: a.width ?? 3, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  const verb = s.verb.replace(/^el_/, '')
  // A shape on a control takes the control's own box.
  const r = s.rect ? { x: s.rect[0]!, y: s.rect[1]!, w: s.rect[2]!, h: s.rect[3]! } : { x: a.x ?? 0, y: a.y ?? 0, w: a.w ?? 0, h: a.h ?? 0 }
  const [x, y, w, h] = [X(r.x), Y(r.y), r.w * s.sx, r.h * s.sy]
  const words: string | undefined = a.text ?? a.label
  const tag = (tx: number, ty: number) => words && <Tag x={tx} y={ty} text={words} />
  switch (verb) {
    case 'box': return <><rect x={x - 3} y={y - 3} width={w + 6} height={h + 6} rx="7" {...line} />{tag(x, y + h + 10)}</>
    case 'highlight': return <><rect x={x} y={y} width={w} height={h} rx="5" fill={color} fillOpacity="0.28" />{tag(x, y + h + 10)}</>
    case 'ellipse': return <><ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2 + 6} ry={h / 2 + 6} {...line} />{tag(x, y + h + 12)}</>
    case 'circle': {
      const [cx, cy, rr] = s.rect ? [x + w / 2, y + h / 2, Math.max(w, h) / 2 + 6] : [X(a.x), Y(a.y), a.r * s.sx]
      return <><circle cx={cx} cy={cy} r={rr} {...line} />{tag(cx - rr, cy + rr + 8)}</>
    }
    case 'line': return <path d={`M${X(a.x1)} ${Y(a.y1)} L${X(a.x2)} ${Y(a.y2)}`} {...line} />
    case 'arrow': {
      const [x2, y2] = s.rect ? [x - 6, y + h / 2] : [X(a.x2), Y(a.y2)]
      const [x1, y1] = s.rect ? [x2 - 70, y2 - 46] : [X(a.x1), Y(a.y1)]
      const t = Math.atan2(y2 - y1, x2 - x1)
      const head = [t - 0.5, t + 0.5].map((q) => `M${x2} ${y2} L${x2 - 15 * Math.cos(q)} ${y2 - 15 * Math.sin(q)}`).join(' ')
      return <><path d={`M${x1} ${y1} L${x2} ${y2} ${head}`} {...line} />{tag(x1 - 10, y1 - 34)}</>
    }
    case 'stroke': return <path d={'M' + (a.pts as number[][]).map((p) => `${X(p[0]!)} ${Y(p[1]!)}`).join(' L')} {...line} />
    case 'pen': case 'marker': return (
      <path d={`M${x} ${y} ` + (a.moves as number[][]).map((m) => `l${m[0]! * s.sx} ${m[1]! * s.sy}`).join(' ')} {...line} {...(verb === 'marker' ? { strokeWidth: a.width ?? 14, strokeOpacity: 0.4 } : {})} />
    )
    case 'step': return (
      <><circle cx={x} cy={y} r="14" fill={color} /><text x={x} y={y + 5} textAnchor="middle" fontSize="15" fontWeight="700" fill="#0c1a1d">{a.n}</text>{tag(x + 20, y - 13)}</>
    )
    default: return tag(s.rect ? x : a.x === undefined ? 40 : x, s.rect ? y + h + 10 : a.y === undefined ? 40 : y) ?? null
  }
}

/** Text is always text, never markup. */
function Tag({ x, y, text }: { x: number; y: number; text: string }) {
  const width = Math.min(380, 24 + Math.max(...text.split('\n').map((l) => l.length)) * 7.6)
  return (
    <foreignObject x={Math.max(6, Math.min(x, innerWidth - width - 6))} y={Math.max(6, Math.min(y, innerHeight - 60))} width={width} height="420">
      <div className="glass w-fit max-w-full rounded-lg shadow-none! px-2.5 py-1 text-[13px] break-words whitespace-pre-wrap">{text}</div>
    </foreignObject>
  )
}

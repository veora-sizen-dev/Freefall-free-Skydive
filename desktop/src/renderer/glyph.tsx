import { motion, useReducedMotion } from 'framer-motion'
import type { Phase } from '../shared/types'

const ANGLE: Record<Phase, number> = {
  starting: 0, ready: 0, offline: 0, listening: -32, transcribing: -32, thinking: 16, planning: 16, executing: 34, confirming: 0, paused: 90, completed: 0, error: 90,
}
const COLOR: Record<Phase, string> = {
  starting: '#9db4b1', ready: '#9db4b1', offline: '#9db4b1', listening: '#72d6b6', transcribing: '#72d6b6', thinking: '#e8f0ee', planning: '#e8f0ee',
  executing: '#e4b453', confirming: '#e4b453', paused: '#9db4b1', completed: '#72d6b6', error: '#ff8371',
}

/** A tiller seen from above: the arm turns with what the agent is doing. It
 * moves only while something happens, so an idle app draws nothing. */
export function Glyph({ phase, size = 36 }: { phase: Phase; size?: number }) {
  const still = useReducedMotion()
  const a = ANGLE[phase]
  const sway = !still && (phase === 'thinking' || phase === 'planning' || phase === 'transcribing')
  const c = COLOR[phase]
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="17.5" fill="none" stroke={c} strokeOpacity="0.35" strokeWidth="1.5" />
      {phase === 'confirming' && <circle cx="20" cy="20" r="17.5" fill="none" stroke={c} strokeWidth="2.5" strokeDasharray="4 5" />}
      <motion.g
        initial={false}
        animate={{ rotate: sway ? [-a, a, -a] : a }}
        transition={sway ? { duration: 1.8, repeat: Infinity, ease: 'easeInOut' } : { type: 'spring', stiffness: 220, damping: 18 }}
        style={{ originX: '20px', originY: '20px', transformBox: 'view-box' }}
      >
        <path d="M20 27 L20 11" stroke={c} strokeWidth="3.4" strokeLinecap="round" />
        <path d="M16.5 27 h7 l-1.4 7 h-4.2 z" fill={c} />
        <circle cx="20" cy="9.5" r="3.4" fill={c} />
      </motion.g>
    </svg>
  )
}

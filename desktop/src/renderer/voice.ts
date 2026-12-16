// Microphone in, voices out. Runs in the companion window only. The
// microphone is open only between "talk" and "done", or while Live is on.
import { tell } from './lib'

const RATE = 24_000
let mic: { stream: MediaStream; ctx: AudioContext; node: AudioWorkletNode } | null = null
let wanted: boolean | 'live' = false

const base64 = (a: Int16Array): string => {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  let s = ''
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!)
  return btoa(s)
}

async function listen(): Promise<void> {
  if (mic) return
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const ctx = new AudioContext({ sampleRate: RATE })
    await ctx.audioWorklet.addModule('./pcm.js')
    const node = new AudioWorkletNode(ctx, 'pcm', { numberOfOutputs: 0 })
    mic = { stream, ctx, node }
    node.port.onmessage = (e: MessageEvent<Int16Array | null>) => {
      if (e.data) tell({ do: 'audio', pcm: base64(e.data) })
      else close()
    }
    ctx.createMediaStreamSource(stream).connect(node)
    if (!wanted) finish() // let go before the microphone was ready
  } catch (e) {
    close()
    const name = (e as Error).name
    tell({
      do: 'micFailed',
      message: name === 'NotAllowedError' ? 'Windows does not let Tiller use the microphone. Allow desktop apps in the microphone privacy settings.'
        : name === 'NotFoundError' ? 'No microphone was found. Connect one, or type your request.' : `The microphone did not start. ${(e as Error).message}`.slice(0, 300),
    })
  }
}
function close(): void {
  const m = mic
  mic = null
  m?.stream.getTracks().forEach((t) => t.stop())
  void m?.ctx.close()
  tell({ do: 'audioDone' })
}
const finish = () => mic?.node.port.postMessage('flush')

// ---- the Live model's own voice
let out: AudioContext | null = null
let at = 0
const playing = new Set<AudioBufferSourceNode>()
function hush(): void {
  playing.forEach((n) => n.stop())
  playing.clear()
  at = 0
}
function play(pcm: string | null): void {
  if (pcm === null) return hush()
  out ??= new AudioContext({ sampleRate: RATE })
  const raw = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0))
  const samples = new Int16Array(raw.buffer, 0, raw.length >> 1)
  if (!samples.length) return
  const buf = out.createBuffer(1, samples.length, RATE)
  buf.getChannelData(0).set(Float32Array.from(samples, (v) => v / 32768))
  const n = out.createBufferSource()
  n.buffer = buf
  n.connect(out.destination)
  at = Math.max(at, out.currentTime + 0.05)
  n.start(at)
  at += buf.duration
  playing.add(n)
  n.onended = () => playing.delete(n)
}

/** Spoken replies use voices installed on this PC only: an online voice would
 * send the text away. */
function say(text: string | null): void {
  speechSynthesis.cancel()
  if (!text) return
  const local = speechSynthesis.getVoices().filter((v) => v.localService)
  const voice = local.find((v) => v.lang.startsWith(navigator.language.slice(0, 2))) ?? local[0]
  if (!voice) return
  const u = new SpeechSynthesisUtterance(text)
  u.voice = voice
  speechSynthesis.speak(u)
}

export function startVoice(): () => void {
  speechSynthesis.getVoices() // the first call only starts loading them
  const offs = [
    window.tiller.on('talk', (v: boolean | 'live') => {
      wanted = v
      if (v) void listen()
      else {
        hush()
        if (mic) finish()
        else tell({ do: 'audioDone' })
      }
    }),
    window.tiller.on('voice', play),
    window.tiller.on('say', say),
  ]
  return () => offs.forEach((f) => f())
}

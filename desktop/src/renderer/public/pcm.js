// Microphone to 24 kHz PCM16 in chunks of 100 ms.
class Pcm extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Int16Array(2400)
    this.n = 0
    this.port.onmessage = () => {
      this.flush()
      this.port.postMessage(null) // everything before this is sent
    }
  }
  flush() {
    if (this.n) this.port.postMessage(this.buf.slice(0, this.n))
    this.n = 0
  }
  process([input]) {
    for (const v of input[0] ?? []) {
      this.buf[this.n++] = Math.max(-1, Math.min(1, v)) * 32767
      if (this.n === this.buf.length) this.flush()
    }
    return true
  }
}
registerProcessor('pcm', Pcm)

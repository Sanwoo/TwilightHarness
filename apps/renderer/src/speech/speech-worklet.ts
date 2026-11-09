// This module runs in AudioWorkletGlobalScope, not the renderer window.
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare const registerProcessor: (name: string, processor: typeof SpeechProcessor) => void

class SpeechProcessor extends AudioWorkletProcessor {
  private chunk = new Float32Array(4096)
  private used = 0
  private count = 0
  private stopped = false
  private readonly maximum: number

  constructor(options: { processorOptions: { seconds: number } }) {
    super()
    this.maximum = Math.floor(sampleRate * options.processorOptions.seconds)
    this.port.onmessage = (event: MessageEvent<unknown>): void => {
      if (event.data !== 'finish') return
      this.stopped = true
      this.flush()
      this.port.postMessage({ type: 'finished' })
    }
  }

  private flush = (): void => {
    if (!this.used) return
    const samples = this.chunk.slice(0, this.used)
    this.port.postMessage({ type: 'samples', samples }, [samples.buffer])
    this.used = 0
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false
    const input = inputs[0]?.[0]
    if (!input) return true
    const available = Math.min(input.length, this.maximum - this.count)
    for (let offset = 0; offset < available;) {
      const length = Math.min(available - offset, this.chunk.length - this.used)
      this.chunk.set(input.subarray(offset, offset + length), this.used)
      offset += length
      this.used += length
      this.count += length
      if (this.used === this.chunk.length) this.flush()
    }
    return true
  }
}
registerProcessor('twilight-speech', SpeechProcessor)
export {}

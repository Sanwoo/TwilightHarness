import workletUrl from './speech-worklet.ts?worker&url'
import { speechLimits } from '@workspace/contracts'

/** One microphone capture owns its tracks and audio graph, including a late permission reply. */
export class SpeechRecording {
  private stream?: MediaStream
  private context?: AudioContext
  private processor?: AudioWorkletNode
  private finishing?: { resolve: () => void; reject: (error: Error) => void }
  private failure?: Error
  private source?: MediaStreamAudioSourceNode
  private gain?: GainNode
  private chunks: Float32Array[] = []
  private count = 0
  private disposed = false
  private closing?: Promise<void>
  private limit?: ReturnType<typeof setTimeout>

  start = async (onLimit: () => void): Promise<void> => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, sampleRate: 16000 }, video: false })
    if (this.disposed) {
      stream.getTracks().forEach((track) => track.stop())
      throw new Error('录音已取消。')
    }
    this.stream = stream
    const context = new AudioContext({ sampleRate: 16000 })
    this.context = context
    await context.audioWorklet.addModule(workletUrl)
    if (this.disposed) throw new Error('录音已取消。')
    const source = context.createMediaStreamSource(stream)
    const processor = new AudioWorkletNode(context, 'twilight-speech', { processorOptions: { seconds: speechLimits.seconds }, outputChannelCount: [1] })
    const gain = context.createGain()
    gain.gain.value = 0
    this.source = source
    this.processor = processor
    this.gain = gain
    processor.port.onmessage = (event: MessageEvent<{ type: 'samples'; samples: Float32Array } | { type: 'finished' }>): void => {
      if (this.disposed) return
      if (event.data.type === 'finished') {
        const finishing = this.finishing
        this.finishing = undefined
        finishing?.resolve()
        return
      }
      const available = Math.max(0, Math.floor(context.sampleRate * speechLimits.seconds) - this.count)
      const chunk = event.data.samples.subarray(0, available)
      this.chunks.push(chunk)
      this.count += chunk.length
    }
    processor.onprocessorerror = (): void => {
      this.failure = new Error('录音处理失败，请重新录音。')
      this.finishing?.reject(this.failure)
      this.finishing = undefined
      void this.dispose()
    }
    source.connect(processor)
    processor.connect(gain)
    gain.connect(context.destination)
    await context.resume()
    if (this.disposed) throw new Error('录音已取消。')
    this.limit = setTimeout(onLimit, speechLimits.seconds * 1000)
  }

  finish = async (): Promise<string> => {
    if (this.failure) throw this.failure
    if (this.disposed || !this.processor) throw new Error('录音已取消。')
    clearTimeout(this.limit)
    await new Promise<void>((resolve, reject) => {
      this.finishing = { resolve, reject }
      this.processor!.port.postMessage('finish')
    })
    const rate = this.context?.sampleRate ?? 16000
    const samples = new Float32Array(this.count)
    let offset = 0
    this.chunks.forEach((chunk): void => {
      samples.set(chunk, offset)
      offset += chunk.length
    })
    await this.dispose()
    if (samples.length / rate < 0.25 || !samples.some((sample) => Math.abs(sample) > 0.0001)) throw new Error('空音频：没有录到有效声音，请检查麦克风后重试。')
    const count = Math.min(Math.floor((samples.length * 16000) / rate), speechLimits.seconds * 16000)
    const bytes = new Uint8Array(44 + count * 2)
    const view = new DataView(bytes.buffer)
    const tag = (offset: number, value: string): void => {
      Array.from(value).forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0)))
    }
    tag(0, 'RIFF')
    tag(8, 'WAVE')
    tag(12, 'fmt ')
    tag(36, 'data')
    view.setUint32(4, bytes.length - 8, true)
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, 16000, true)
    view.setUint32(28, 32000, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    view.setUint32(40, count * 2, true)
    for (let i = 0; i < count; i++) {
      const position = (i * rate) / 16000
      const left = Math.floor(position)
      const fraction = position - left
      const sample = Math.max(-1, Math.min(1, samples[left]! * (1 - fraction) + (samples[Math.min(left + 1, samples.length - 1)] ?? 0) * fraction))
      view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
    }
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(binary)
  }

  dispose = (): Promise<void> => {
    this.disposed = true
    clearTimeout(this.limit)
    this.stream?.getTracks().forEach((track) => track.stop())
    this.finishing?.reject(new Error('录音已取消。'))
    this.finishing = undefined
    if (this.processor) {
      this.processor.port.onmessage = null
      this.processor.port.close()
      this.processor.onprocessorerror = null
    }
    this.source?.disconnect()
    this.processor?.disconnect()
    this.gain?.disconnect()
    this.chunks = []
    return (this.closing ??= this.context && this.context.state !== 'closed' ? this.context.close() : Promise.resolve())
  }
}

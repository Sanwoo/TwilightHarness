import type { JsonValue, SpeechTranscript } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { speechFormat, validateSpeechWav } from '@workspace/shared/capabilities'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { readJsonLines } from '../../platform/process/json-lines.ts'
import { SpeechWorkerConfigSchema, SpeechWorkerRequestSchema } from './speech-protocol.ts'

interface Stream {
  acceptWaveform: (audio: { samples: Float32Array; sampleRate: number }) => void
}
interface Recognizer {
  createStream: () => Stream
  setConfig: (config: object) => void
  decode: (stream: Stream) => void
  getResult: (stream: Stream) => { text: string }
}
interface Detector {
  acceptWaveform: (samples: Float32Array) => void
  isEmpty: () => boolean
  front: (external: false) => { start: number; samples: Float32Array }
  pop: () => void
  reset: () => void
  flush: () => void
}
interface Sherpa {
  OfflineRecognizer: new (config: object) => Recognizer
  Vad: new (config: object, seconds: number) => Detector
}

/** Private control pipe: recordings stay in memory and native work never blocks Electron. */
const run = async (): Promise<void> => {
  const config = parseDto(SpeechWorkerConfigSchema, JSON.parse(process.argv[2]!))
  const channel = new Socket({ fd: 7, readable: true, writable: true })
  let sequence = 0
  let pending: { id: number; resolve: (value: unknown) => void } | undefined
  const rpc = (name: string, args: JsonValue): Promise<unknown> =>
    new Promise((resolve) => {
      const id = ++sequence
      pending = { id, resolve }
      channel.write(`${JSON.stringify({ type: 'tool', id, name, args })}\n`)
    })
  readJsonLines(
    channel,
    4194304,
    (line): void => {
      const frame = JSON.parse(line) as { type: string; id: number; result: unknown }
      if (frame.type !== 'result' || frame.id !== pending?.id) process.exit(72)
      const wait = pending
      pending = undefined
      wait.resolve(frame.result)
    },
    (): never => process.exit(72),
  )
  channel.on('error', (): never => process.exit(72))
  channel.on('close', (): never => process.exit(0))
  const sherpa = createRequire(import.meta.url)(config.library) as Sherpa
  // DSH f3803c9 CPU/VAD settings and first-segment onset padding (MIT, sandbox/LICENSE-DSH).
  const nativeConfig = {
    featConfig: { sampleRate: speechFormat.sampleRate, featureDim: 80 },
    modelConfig: { senseVoice: { model: config.model, language: 'auto', useInverseTextNormalization: 1 }, tokens: config.tokens, numThreads: 2, provider: 'cpu', debug: 0 },
  }
  const recognizer = new sherpa.OfflineRecognizer(nativeConfig)
  const detector = new sherpa.Vad(
    {
      sileroVad: { model: config.vad, threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 30, windowSize: 512 },
      sampleRate: speechFormat.sampleRate,
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
    31.5,
  )
  await rpc('speech_ready', null)
  for (;;) {
    const raw = await rpc('speech_next', null)
    if (raw === null) return
    const request = parseDto(SpeechWorkerRequestSchema, raw)
    const audio = Buffer.from(request.audio, 'base64')
    const audioSeconds = validateSpeechWav(audio)
    const samples = Float32Array.from(
      { length: (audio.length - speechFormat.headerBytes) / speechFormat.blockAlign },
      (_, i) => audio.readInt16LE(speechFormat.headerBytes + i * speechFormat.blockAlign) / speechFormat.sampleScale,
    )
    nativeConfig.modelConfig.senseVoice.language = request.language
    recognizer.setConfig(nativeConfig)
    detector.reset()
    let first = true
    const texts: string[] = []
    const drain = (): void => {
      while (!detector.isEmpty()) {
        const segment = detector.front(false)
        const from = first ? Math.max(0, segment.start - 4800) : segment.start
        first = false
        const speech = new Float32Array(segment.start - from + segment.samples.length)
        speech.set(samples.subarray(from, segment.start))
        speech.set(segment.samples, segment.start - from)
        const stream = recognizer.createStream()
        stream.acceptWaveform({ sampleRate: speechFormat.sampleRate, samples: speech })
        recognizer.decode(stream)
        texts.push(recognizer.getResult(stream).text.trim())
        detector.pop()
      }
    }
    for (let offset = 0; offset < samples.length; offset += 512) {
      const frame = new Float32Array(512)
      frame.set(samples.subarray(offset, offset + 512))
      detector.acceptWaveform(frame)
      drain()
    }
    detector.flush()
    drain()
    const result: SpeechTranscript = { text: texts.filter(Boolean).join(' ').trim(), audioSeconds }
    await rpc('speech_result', { id: request.id, ...result })
  }
}
void run().then(
  (): never => process.exit(0),
  (error: unknown): void => {
    process.stderr.write(`${error instanceof Error ? error.message : '本地语音模型故障'}\n`, () => process.exit(1))
  },
)

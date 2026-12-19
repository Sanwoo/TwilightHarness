/** Deterministic dependency-free timing helper shared by benchmarks and script tests. */
import { performance } from 'node:perf_hooks'

/** Measure one deterministic scenario with warmup and median sampling. */
export const measure = (run, { samples = 5, warmup = 2 } = {}) => {
  for (let index = 0; index < warmup; index++) run()
  const times = []
  for (let index = 0; index < samples; index++) {
    const started = performance.now()
    run()
    times.push(performance.now() - started)
  }
  times.sort((left, right) => left - right)
  const median = times[Math.floor(times.length / 2)] ?? 0
  return { medianMs: Number(median.toFixed(3)), minMs: Number((times[0] ?? 0).toFixed(3)), maxMs: Number((times.at(-1) ?? 0).toFixed(3)), samples }
}

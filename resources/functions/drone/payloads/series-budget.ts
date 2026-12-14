import { int, record } from '../agriculture/patrol-input'
import { surveyCaptureLimit } from '../mapping/capture-limits'

/** Logical file budgets, independent of filesystem overhead or available physical space. */
export function seriesCapacity(input: unknown) {
  const raw = record(input, 'profile perSeriesMiB maxCycleMs')
  if (raw.profile !== 'imx500-series-v1') throw new TypeError('Unknown series profile')
  const perSeriesMiB = int(raw.perSeriesMiB, 9, 2048), maxCycleMs = int(raw.maxCycleMs, 100, 60000)
  const indexBytes = 1024 * 1024, frameBytes = 4 * indexBytes
  const photoLimit = Math.min(surveyCaptureLimit, Math.floor((perSeriesMiB * indexBytes - indexBytes) / frameBytes))
  return { profile: raw.profile, perSeriesMiB, maxCycleMs, indexBytes, frameBytes, photoLimit }
}

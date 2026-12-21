import type { scoreHerdBoxes } from './herd-boxes'
import { int } from './patrol-input'

function invalid(): never { throw new TypeError('Invalid cattle evaluation') }
export function digest(value?: string) {
  if (!value || !/^[a-f0-9]{64}$/.test(value)) invalid()
  return value
}
export function numberField(value: string | undefined, max: number, min = 0) {
  if (!value || !/^(0|[1-9][0-9]*)$/.test(value)) invalid()
  return int(Number(value), min, max)
}

export function trialMethod(fields: string[]) {
  return Object.freeze({
    modelSha256: digest(fields[0]), preprocessingSha256: digest(fields[1]),
    mergeSha256: digest(fields[2]), thresholdMillionths: numberField(fields[3], 1000000),
  })
}

// The full file is hashed. Only the fixed first line enters the report.
export function readHerdCriteria(protocol: Buffer) {
  const end = protocol.indexOf(10)
  if (end < 0 || end > 512) invalid()
  const line = protocol.subarray(0, end).toString('utf8').replace(/\r$/, '')
  const fields = line.split(',')
  if (fields.length !== 10 || fields[0] !== 'cattle-trial-v1') invalid()
  const minZeroLabelFrames = numberField(fields[6], 255, 1)
  return Object.freeze({
    method: trialMethod(fields.slice(1, 5)),
    minLabels: numberField(fields[5], (256 - minZeroLabelFrames) * 128, 1),
    minZeroLabelFrames,
    maxCentreMissMillionths: numberField(fields[7], 1000000),
    maxIou50MissMillionths: numberField(fields[8], 1000000),
    maxSuggestionsPerZeroLabelFrameMillionths: numberField(fields[9], 128000000),
  })
}

export function checkTrialMethod({ method }: ReturnType<typeof readHerdCriteria>, actual: ReturnType<typeof trialMethod> | null) {
  if (!actual || method.modelSha256 !== actual.modelSha256 || method.preprocessingSha256 !== actual.preprocessingSha256
    || method.mergeSha256 !== actual.mergeSha256 || method.thresholdMillionths !== actual.thresholdMillionths) invalid()
}

export function assessHerdTrial(criteria: ReturnType<typeof readHerdCriteria>, comparison: ReturnType<typeof scoreHerdBoxes>) {
  checkTrialMethod(criteria, comparison.method)
  const farms = comparison.farms.map(row => {
    const concerns = []
    if (row.labels < criteria.minLabels) concerns.push('too-few-labels')
    if (row.zeroLabelFrames < criteria.minZeroLabelFrames) concerns.push('too-few-zero-label-frames')
    // Compare integer products before rounding. Both sides are below 2^53.
    if (row.centre.missed * 1000000 > row.labels * criteria.maxCentreMissMillionths) concerns.push('centre-misses')
    if (row.iou50.missed * 1000000 > row.labels * criteria.maxIou50MissMillionths) concerns.push('iou50-misses')
    if (row.suggestionsOnZeroLabelFrames * 1000000 > row.zeroLabelFrames * criteria.maxSuggestionsPerZeroLabelFrameMillionths)
      concerns.push('suggestions-on-zero-label-frames')
    return { farm: row.farm, concerns, centreMissRate: row.labels ? row.centre.missed / row.labels : null,
      iou50MissRate: row.labels ? row.iou50.missed / row.labels : null,
      suggestionsPerZeroLabelFrame: row.zeroLabelFrames ? row.suggestionsOnZeroLabelFrames / row.zeroLabelFrames : null }
  })
  return { farms, withinLimits: farms.every(farm => !farm.concerns.length), fieldAcceptanceVerified: false }
}

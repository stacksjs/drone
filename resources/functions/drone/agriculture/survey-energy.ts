export interface SurveyEnergyLayout {
  longestSeconds: number
  hoverW: number
  packs: number
  photos: number
}

export interface SurveyEnergyPackModel {
  availableWh: number
  reservePercent: number
}

const defaultSurveyLayouts: Record<7 | 12, SurveyEnergyLayout> = {
  7: { longestSeconds: 713, hoverW: 259, packs: 28, photos: 560 },
  12: { longestSeconds: 697, hoverW: 259, packs: 24, photos: 480 },
}

const defaultSurveyPack: SurveyEnergyPackModel = {
  availableWh: 74,
  reservePercent: 30,
}

interface Sample { offsetUs: number, watts: number }

// Move both ends together between consecutive changes of slope. The
// derivative of window energy is incoming power minus outgoing power.
// It is linear on each piece, so an interior peak can lie between samples.
export function peakEnergyWindow(samples: readonly Sample[], durationUs: number) {
  if (!Number.isSafeInteger(durationUs) || durationUs < 1 || samples[0]?.offsetUs !== 0)
    throw new TypeError('Invalid window')
  let previous = -1
  for (const { offsetUs, watts } of samples) {
    if (!Number.isSafeInteger(offsetUs) || offsetUs <= previous || !Number.isFinite(watts) || watts < 0)
      throw new TypeError('Invalid power series')
    previous = offsetUs
  }
  if (previous < durationUs) return null
  function power(i: number, at: number) {
    const a = samples[i]!, b = samples[i + 1]!
    if (at === b.offsetUs) return b.watts
    return a.watts + (b.watts - a.watts) * ((at - a.offsetUs) / (b.offsetUs - a.offsetUs))
  }
  let energy = 0, correction = 0
  function accumulate(delta: number) {
    const adjusted = delta - correction
    const next = energy + adjusted
    correction = (next - energy) - adjusted
    energy = next
  }
  let left = 0, right = 0, start = 0
  while (samples[right]!.offsetUs < durationUs) {
    const a = samples[right]!, end = Math.min(durationUs, samples[right + 1]!.offsetUs)
    accumulate((a.watts + power(right, end)) * (end - a.offsetUs) / 2)
    if (end < samples[right + 1]!.offsetUs) break
    right++
  }
  let best = energy, bestStart = 0
  while (start < previous - durationUs) {
    const end = start + durationUs
    const dt = Math.min(samples[left + 1]!.offsetUs - start, samples[right + 1]!.offsetUs - end)
    const incoming = power(right, end) - power(left, start)
    const outgoing = power(right, end + dt) - power(left, start + dt)
    if (incoming > 0 && outgoing < 0) {
      const crossing = dt * incoming / (incoming - outgoing)
      const peak = energy + crossing * incoming / 2
      if (peak > best) { best = peak; bestStart = start + crossing }
    }
    accumulate(dt * (incoming + outgoing) / 2)
    start += dt
    if (energy > best) { best = energy; bestStart = start }
    if (start === samples[left + 1]!.offsetUs) left++
    if (start + durationUs === samples[right + 1]!.offsetUs) right++
  }
  if (!Number.isFinite(best)) throw new RangeError('Energy overflow')
  return { startOffsetUs: bestStart, endOffsetUs: bestStart + durationUs, energyWh: best / 3.6e9, meanWatts: best / durationUs }
}

export function compareSurveyEnergy(
  scope: string,
  samples: readonly Sample[],
  completeSpan: boolean,
  sites: 7 | 12 = 7,
  capacityWh?: number,
  options?: { layout?: SurveyEnergyLayout, pack?: SurveyEnergyPackModel },
) {
  if (scope !== 'whole-pack' && scope !== 'branch' && scope !== 'unknown') throw new TypeError('Invalid measurement scope')
  if (sites !== 7 && sites !== 12) throw new TypeError('Invalid survey layout')
  const plan = options?.layout ?? defaultSurveyLayouts[sites]
  const { longestSeconds, hoverW, packs, photos } = plan
  if (!Number.isSafeInteger(longestSeconds) || longestSeconds < 1 || longestSeconds > 86400
    || !Number.isFinite(hoverW) || hoverW <= 0 || hoverW > 100000
    || !Number.isSafeInteger(packs) || packs < 1 || packs > 10000
    || !Number.isSafeInteger(photos) || photos < 0 || photos > 1000000)
    throw new RangeError('Invalid survey energy layout')
  const { availableWh: nominalWh, reservePercent } = options?.pack ?? defaultSurveyPack
  if (!Number.isFinite(nominalWh) || nominalWh <= 0 || nominalWh > 100000
    || !Number.isFinite(reservePercent) || reservePercent < 0 || reservePercent >= 100)
    throw new RangeError('Invalid survey energy pack model')
  // Stress the existing pack model without changing the pack mass or reserve.
  const availableWh = capacityWh === undefined ? nominalWh : capacityWh
  if (!Number.isFinite(availableWh) || availableWh <= 0 || availableWh > nominalWh)
    throw new RangeError('Invalid available energy for the modeled pack')
  const fraction = (100 - reservePercent) / 100
  const budgetWh = availableWh * fraction
  const model = { sites, packs, photos, longestSeconds, hoverW, nominalWh, availableWh, reservePercent, budgetWh,
    capacitySource: capacityWh === undefined ? 'model' : 'declared', atBudgetMeanWatts: budgetWh * 3600 / longestSeconds }
  const window = scope === 'whole-pack' && completeSpan ? peakEnergyWindow(samples, longestSeconds * 1e6) : null
  const marginWh = window ? budgetWh - window.energyWh : null
  const result = scope !== 'whole-pack' ? 'scope-unverified' : !completeSpan ? 'incomplete-trace'
    : marginWh === null ? 'insufficient-duration' : Math.abs(marginWh) < 1e-6 ? 'at-budget'
      : marginWh < 0 ? 'above-budget' : 'below-budget'
  const atBudgetCapacityWh = window ? window.energyWh / fraction : null
  return { model, declaredScope: scope, window, marginWh, result, atBudgetCapacityWh,
    capacityVerified: false, missionEquivalenceVerified: false, physicalFlightEnabled: false }
}

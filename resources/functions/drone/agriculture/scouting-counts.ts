import type { CountUnit, pestCount } from './scouting-input'

type Prediction = 'flagged' | 'clear' | 'unknown'
type Reference = 'present' | 'absent' | 'unchecked'

export function countScouting(observations: Map<string, Prediction>, truth: Map<string, Reference>) {
  if (truth.size !== observations.size) throw new TypeError('Invalid scouting comparison')
  const counts = {
    flagged: { present: 0, absent: 0, unchecked: 0 },
    clear: { present: 0, absent: 0, unchecked: 0 },
    unknown: { present: 0, absent: 0, unchecked: 0 },
  }
  for (const [id, prediction] of observations) {
    const reference = truth.get(id)
    if (!reference) throw new TypeError('Invalid scouting comparison')
    counts[prediction][reference]++
  }
  const { flagged, clear, unknown } = counts
  // Extremes across all completions of this roster, excluding unknown predictions.
  function bounds(group: typeof clear, observed: number) {
    const samples = group.present + group.absent + group.unchecked
    return samples ? { samples, min: observed, max: observed + group.unchecked } : null
  }
  const flaggedChecked = flagged.present + flagged.absent
  const clearChecked = clear.present + clear.absent
  return {
    samples: observations.size, ...counts,
    comparable: flaggedChecked + clearChecked,
    bothGroupsChecked: flaggedChecked > 0 && clearChecked > 0,
    misses: clear.present, falseAlarms: flagged.absent,
    errorBounds: { misses: bounds(clear, clear.present), falseAlarms: bounds(flagged, flagged.absent) },
    unchecked: flagged.unchecked + clear.unchecked + unknown.unchecked,
    unknownCoverage: unknown.present + unknown.absent + unknown.unchecked,
  }
}

export function countPests(observations: Map<string, Prediction>, counts: Map<string, ReturnType<typeof pestCount>>, countUnit: CountUnit) {
  function counted(prediction: Prediction) {
    let sites = 0, checked = 0, pests = 0
    for (const [id, count] of counts) {
      if (observations.get(id) !== prediction) continue
      sites++
      checked += count.checked
      pests += count.pests
    }
    const rate = checked ? pests / checked : null
    return countUnit === 'tillers'
      ? { sites, tillers: checked, pests, pestsPerTiller: rate }
      : { sites, plants: checked, pests, pestsPerPlant: rate }
  }
  return {
    uncountedSites: observations.size - counts.size,
    flagged: counted('flagged'), clear: counted('clear'), unknown: counted('unknown'),
  }
}

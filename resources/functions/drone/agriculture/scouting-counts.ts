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
  const flaggedChecked = flagged.present + flagged.absent
  const clearChecked = clear.present + clear.absent
  return {
    samples: observations.size, ...counts,
    comparable: flaggedChecked + clearChecked,
    bothGroupsChecked: flaggedChecked > 0 && clearChecked > 0,
    misses: clear.present, falseAlarms: flagged.absent,
    unchecked: flagged.unchecked + clear.unchecked + unknown.unchecked,
    unknownCoverage: unknown.present + unknown.absent + unknown.unchecked,
  }
}

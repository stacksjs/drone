import runs from './demo-alignment.json'

// Same published photos processed twice. Only measured offsets enter the tour.
export function alignmentReview(run: number) {
  const samples = runs[run]!
  const limit = 0.10
  const rows = samples.flatMap(({ id, horizontalM, upM }) => [
    { label: 'Target ' + id + ' · Horizontal', error: horizontalM },
    { label: 'Target ' + id + ' · Elevation', error: Math.abs(upM) },
  ]).map(({ label, error }) => ({
    label, value: (error * 100).toFixed(2) + ' cm', exceeded: error > limit,
    width: error / (2 * limit) * 100,
  }))
  const rms = (values: number[]) => (100 * Math.hypot(...values) / Math.sqrt(values.length)).toFixed(2) + ' cm'
  return {
    horizontal: rms(samples.map(t => t.horizontalM)),
    vertical: rms(samples.map(t => t.upM)),
    misses: rows.filter(row => row.exceeded).length,
    rows,
  }
}

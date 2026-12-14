import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { compareRoots, rootPlan } from '../resources/functions/drone/agriculture/root-zone'

const stations = [
  ['54808', 'IL_Champaign_9_SW', 'fa979f970a630f23774ce14746711c6108992ed1d6e7843be8d4a43e40fd882e'],
  ['03067', 'KS_Oakley_19_SSW', '2068af305ea75de7a7411684a66ae6a309c9bc4b6ff962429d6172c25a5dbede'],
] as const

const start = Date.UTC(2024, 0, 1)
const hour = 3600000
const example = await Bun.file('examples/roots/plan.json').json()
const plan = rootPlan(JSON.stringify({
  ...example, evidence: 'synthetic', approvedAtMs: start, indices: [0],
  crop: 'unknown', grower: 'simulation', soilId: 'simulation',
  layers: [example.layers[0], { ...example.layers[1], depthMm: 500 }],
}))

function moisture(value: string) {
  if (value === '-99.000') return null
  assert(/^0\.\d{3}$/.test(value))
  return Number(value.slice(2)) // thousandths of volumetric water content
}

// Independent arithmetic in tenths of a millimetre for the two equal 300 mm layers.
function expected(top: number, bottom: number, shift: number) {
  return 3 * (Math.min(200, Math.max(0, 300 - top - shift))
    + Math.min(160, Math.max(0, 280 - bottom - shift)))
}

for (const [station, name, digest] of stations) {
  const file = resolve(process.argv[2] ?? '.', `CRNH0203-2024-${name}.txt`)
  const bytes = await Bun.file(file).bytes()
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, file)
  const lines = new TextDecoder().decode(bytes).trim().split('\n')
  assert.equal(lines.length, 8784)
  const counts = { review: 0, recheck: 0, below: 0, unavailable: 0, shallowOnly: 0 }
  for (const [i, line] of lines.entries()) {
    const fields = line.trim().split(/\s+/)
    const measuredAtMs = start + (i + 1) * hour
    const stamp = new Date(measuredAtMs).toISOString().replace(/\D/g, '').slice(0, 12)
    assert.equal(fields.length, 38)
    assert.equal(fields[0], station)
    assert.equal(fields[1]! + fields[2]!, stamp)
    const top = moisture(fields[30]!), bottom = moisture(fields[31]!)
    const checks = new Map<number, string>()
    for (const [layer, value] of [[plan.layers[0]!, top], [plan.layers[1]!, bottom]] as const) {
      if (value === null) continue
      const { visitSha256, grid: { depthMm } } = layer.walk
      checks.set(depthMm, JSON.stringify({
        version: 1, planSha256: plan.planSha256, visitSha256,
        readings: [{
          index: 0, readingId: `sim-${i}-${depthMm}`, probeId: 'simulation', calibrationId: 'simulation',
          depthMm, eastM: 500001, northM: 4100005, positionBoundM: 0, measuredAtMs,
          clockBoundMs: 0, waterPpm: value * 1000, errorPpm: 10000,
        }],
      }))
    }
    const report = compareRoots(plan, checks, measuredAtMs)
    assert.equal(report.irrigationNeedVerified, false)
    assert.equal(report.prescriptionCreated, false)
    assert.equal(report.triggerMm, 54)
    const site = report.sites[0]!
    if (top === null || bottom === null) {
      assert.equal(site.decision, 'unavailable')
      assert.equal(site.interval, null)
      assert.deepEqual(site.missingDepthsMm, [top === null && 200, bottom === null && 500].filter(Boolean))
      assert.deepEqual(site.rechecks, site.missingDepthsMm.map(depthMm => ({ depthMm, reasons: ['missing'] })))
      counts.unavailable++
      if (top !== null) counts.shallowOnly++
      continue
    }
    const low = expected(top, bottom, 10), high = expected(top, bottom, -10)
    assert.deepEqual(site.interval, { lowMm: low / 10, highMm: high / 10 })
    assert.equal(site.decision, low >= 540 ? 'review-irrigation' : high >= 540 ? 'recheck' : 'below-trigger')
    assert.deepEqual(site.rechecks, low < 540 && high >= 540
      ? [200, 500].map(depthMm => ({ depthMm, reasons: ['threshold-overlap'] })) : [])
    if (site.decision === 'review-irrigation') counts.review++
    else if (site.decision === 'recheck') counts.recheck++
    else counts.below++
  }
  console.log(JSON.stringify({ name, digest, syntheticPlan: true, hours: lines.length, ...counts }))
}

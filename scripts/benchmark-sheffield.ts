import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { measurePlanarOffsets } from '../resources/functions/drone/mapping/registration'
import type { PlanarMark } from '../resources/functions/drone/mapping/registration'

const file = process.argv[2]
assert(file, 'Supply Sheffield Cross gcp_file.txt')
const bytes = await Bun.file(file).bytes()
const digest = createHash('sha256').update(bytes).digest('hex')
assert.equal(digest, '9ccedb0f95569e9fa412bef40c9b9fb74735b6f0d366059d2a87289d8a9facfc')
const [projection, ...rows] = new TextDecoder().decode(bytes).trim().split('\n')
assert.equal(projection, '+proj=utm +zone=17 +ellps=WGS84 +datum=WGS84 +units=m +no_defs')
assert.equal(rows.length, 25)

// The pinned file groups observations by landmark. Use the first four
// groups in perimeter order and withhold the fifth group across all photos.
const frames = new Map<string, PlanarMark[]>()
const locations = new Set<string>()
for (const row of rows) {
  const fields = row.split(/\s+/)
  assert.equal(fields.length, 6)
  const [east, north, elevation, x, y, filename] = fields
  assert(filename && elevation === '3')
  const eastMm = Math.round(Number(east) * 1000), northMm = Math.round(Number(north) * 1000)
  const key = [eastMm, northMm].join()
  locations.add(key)
  const marks = frames.get(filename) ?? []
  assert.equal([...locations].indexOf(key), marks.length)
  marks.push({ eastMm, northMm, x: Number(x), y: Number(y) })
  frames.set(filename, marks)
}
assert.equal(locations.size, 5)
assert.equal(frames.size, 5)
const observations = [...frames.values()].map(marks => {
  assert.equal(marks.length, 5)
  return measurePlanarOffsets(marks.slice(0, 4), marks.slice(4))[0]!
})
const errors = observations.map(point => point.errorMm)
// Independent projective barycentric calculation, rounded to 0.001 mm for regression only.
assert.deepEqual(errors.map(mm => Math.round(mm * 1000)), [977676, 1175705, 973585, 952106, 953393])
const rmseMm = Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length)
const maxPairShiftMm = Math.max(...observations.flatMap(p => observations.map(q => Math.hypot(p.eastMm - q.eastMm, p.northMm - q.northMm))))
console.log(JSON.stringify({
  digest, controls: 4, distinctCheckLocations: 1, observations: observations.length,
  errorsMm: errors, rmseMm, maxPairShiftMm, registrationEligible: false, surveyAccuracyVerified: false,
}))

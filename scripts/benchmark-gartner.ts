import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runSpawnSync } from './lib/bounded-spawn'

// Historical combine data, never a pre-harvest visit or grower approval.
// Source, assumptions and CC BY-SA attribution in docs/open-farming.md.
const [csv, utm, destination, executable = './buddy'] = process.argv.slice(2)
assert(csv && utm && destination, 'Supply the Gartner CSV, PROJ output and a new directory')
const digest = (data: string) => createHash('sha256').update(data).digest('hex')
function rows(file: string, sha: string) {
  const text = readFileSync(file, 'utf8')
  assert.equal(digest(text), sha)
  return text.trimEnd().split('\n')
}
const readings = rows(csv, 'd2f259443c0e691a0a51fae901232b01ffe21e0dca1e4758d9db5963b4450b5d').slice(1)
const points = rows(utm, '893999282ada2c726d946416b945971416489adf06956d48dcf979631828e3f3')
assert.equal(points.length, readings.length)
const start = Date.parse('2011-11-05T12:38:03-05:00')
const date = (seconds: number) => new Date(start + seconds * 1000).toISOString().replace('.000Z', 'Z')
const side = 50000, radius = 1000
const zones = Array.from({ length: 9 * 15 }, (_, i) => {
  const x = 421450000 + i % 9 * side, y = 4863550000 + Math.floor(i / 9) * side
  return { id: 'cell-' + (i + 1), x, y }
})
const plan = [
  'harvest-v1,benchmark,combine-2011,gartner,grid-50m,EPSG:32615',
  'crop,variety,use,method,grower,approvedUtc,minBp,maxBp,maxAgeMinutes,minSites',
  'corn,unspecified,grain,combine-monitor,no-grower,' + date(0) + ',1500,1700,300,3',
  'zone,westMm,southMm,eastMm,northMm',
  ...zones.map(z => [z.id, z.x, z.y, z.x + side, z.y + side].join(',')), '',
].join('\n')
const excluded = { zeroFlow: 0, clockRegression: 0, boundary: 0, overlap: 0 }
let latest = -1
const candidates = readings.flatMap((line, i) => {
  const [row, lon, lat, flow, time, , , moisture] = line.split(',').map(Number)
  assert(row === i + 1 && lon && lat && flow !== undefined && time !== undefined && moisture)
  if (time <= latest) { excluded.clockRegression++; return [] }
  latest = time
  if (!flow) { excluded.zeroFlow++; return [] }
  const [x, y] = points[i]!.split('\t').map(v => Math.round(Number(v) * 1000))
  assert(x && y)
  const zone = zones.find(z => x >= z.x && x < z.x + side && y >= z.y && y < z.y + side)
  assert(zone)
  if (Math.min(x - zone.x, y - zone.y, zone.x + side - x, zone.y + side - y) <= radius) {
    excluded.boundary++
    return []
  }
  return [{ sample: 'row-' + row, zone: zone.id, x, y, lon, lat, time, bp: Math.round(moisture * 100) }]
})
// Remove both sides of an ambiguous site pair, independent of input order.
const kept = candidates.filter(p => !candidates.some(q =>
  p !== q && Math.abs(p.x - q.x) <= 2 * radius && Math.abs(p.y - q.y) <= 2 * radius))
excluded.overlap = candidates.length - kept.length
assert.equal(kept.length + Object.values(excluded).reduce((a, b) => a + b), readings.length)
const samples = [
  'moisture-v1,' + digest(plan),
  'sample,zone,eastMm,northMm,errorMm,collectedUtc,method,valueBp,errorBp',
  ...kept.map(p => [p.sample, p.zone, p.x, p.y, radius, date(p.time), 'combine-monitor', p.bp, 20].join(',')), '',
].join('\n')
const root = resolve(destination), field = join(root, 'field')
mkdirSync(root, { mode: 0o700 })
const save = (name: string, text: string) => {
  const path = join(root, name)
  writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
  return path
}
const run = runSpawnSync(executable, ['farming:harvest', save('plan.csv', plan), save('samples.csv', samples),
  date(latest), '--field', field], { maxBuffer: 8 * 1024 * 1024, timeout: 120_000 })
assert.equal(run.status, 2, run.stderr || 'Expected incomplete grower review')
const read = (name: string) => JSON.parse(readFileSync(join(field, name), 'utf8'))
const report = read('report.json')
assert.equal(report.source, 'benchmark')
assert.equal(report.harvestAuthorized, false)
assert.equal(report.reviewSha256, null)
assert.equal(report.asOfUtc, date(16359))
const plots = read('zones.geojson').features, blind = read('blind/locations.geojson').features
assert.equal(plots.length, zones.length)
assert.equal(blind.length, zones.length)
const counts = { within: 0, above: 0, below: 0, unknown: 0 }
for (const [i, zone] of zones.entries()) {
  const values = kept.filter(p => p.zone === zone.id).map(p => p.bp)
  // Independent extrema calculation, including the assumed 20 bp error.
  const low = Math.min(...values) - 20, high = Math.max(...values) + 20
  const expected = values.length < 3 ? 'unknown' : low >= 1500 && high <= 1700 ? 'within'
    : low > 1700 ? 'above' : high < 1500 ? 'below' : 'unknown'
  counts[expected]++
  const properties = plots[i].properties
  assert.equal(properties.sample, zone.id)
  assert.equal(properties.moistureBand, expected)
  assert.equal(properties.minBp, 1500)
  assert.equal(properties.maxBp, 1700)
  assert.equal(properties.sites, values.length)
  assert.equal(properties.decision, 'unknown')
  assert.equal(properties.harvestAuthorized, false)
  assert.deepEqual(blind[i].properties, { sample: zone.id, source: 'benchmark', surveySha256: report.surveySha256 })
}
const pending = new Map(kept.map(p => [p.sample, p]))
let maxErrorDegrees = 0
for (const site of read('sites.geojson').features) {
  const p = pending.get(site.id)
  assert(p && pending.delete(site.id))
  assert.equal(site.properties.valueBp, p.bp)
  assert.equal(site.properties.zone, p.zone)
  assert.equal(site.properties.collectedUtc, date(p.time))
  const [x, y] = site.geometry.coordinates
  maxErrorDegrees = Math.max(maxErrorDegrees, Math.abs(x - p.lon), Math.abs(y - p.lat))
}
assert.equal(pending.size, 0)
assert(maxErrorDegrees < 1e-8)
console.log(JSON.stringify({ excluded, retained: kept.length, counts, maxErrorDegrees, asOf: date(latest), survey: report.surveySha256 }))

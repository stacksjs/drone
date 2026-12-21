import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Exact Bun 1.4.4 macOS and Linux ARM64 reference exports for scaled-tilt-v1.
const reference = {
  straight: 'c8da3bbbaa9396fa520271fe6390b0edbc040c1f06f5970ce135ab4543fc2337',
  diagonal: '9a3548513ed2d6267f90bdcb08f7839f96d2d05d09d963cd9a771d3bcfc78ff3',
  split: 'c2fa303e4287bc132773e03cb0ac677233dc2140070008763bafaaff827c5710',
}

/** Rehearse the same plot after each transfer, including an actual pack change. */
export function checkSurveyReplay(root: string, examples: string, run: (...args: string[]) => unknown) {
  mkdirSync(root)
  const field = join(examples, 'field-simulation.geojson')
  const diagonal = join(examples, 'field-diagonal.json')
  const small = join(root, 'small.json')
  const settings = JSON.parse(readFileSync(diagonal, 'utf8'))
  settings.power.availableWh = 11.66
  writeFileSync(small, JSON.stringify(settings))
  function collect(name: keyof typeof reference, config: string, counts: number[]) {
    const output = join(root, name)
    const report = run('mapping:simulate', '--sorties', '--seconds', '120', '--field', field, '--config', config, '--output', output)
    const read = (path: string) => readFileSync(join(output, path))
    const sha = (path: string) => createHash('sha256').update(read(path)).digest('hex')
    const manifest = JSON.parse(read('manifest.json').toString())
    const manifestSha256 = sha('manifest.json')
    assert.equal(manifestSha256, reference[name], name + ' survey differs from the cross-platform reference')
    const { geoSha256, ...summary } = manifest
    assert.deepEqual(report, { ...summary, dataset: { directory: output, manifest: join(output, 'manifest.json'), manifestSha256 } })
    assert.equal(sha('geo.txt'), geoSha256)
    assert.equal(manifest.evidence, 'owned-mapping-campaign-simulation')
    assert.equal(manifest.physicalFlightEnabled, false)
    assert.equal(manifest.physicalAccuracyVerified, false)
    assert.equal(manifest.flightsCompleted, true)
    assert.equal(manifest.plannedFlights, counts.length)
    assert.equal(manifest.flights.length, counts.length)
    assert.equal(manifest.captures, counts.reduce((sum, n) => sum + n, 0))
    assert.equal(manifest.map.multiple, 4096)
    assert.equal(manifest.map.edge.multiple, 128)
    assert.deepEqual(manifest.map.files.map((file: { path: string }) => file.path).sort(),
      ['map-edges.geojson', 'map-gaps.geojson', 'map.csv', 'map.pgw', 'map.png', 'map.svg'])
    for (const file of manifest.map.files) {
      assert.match(file.path, /^map[.\w-]+$/)
      assert.equal(sha(file.path), file.sha256)
    }
    const photos = new Set<string>()
    for (const [i, count] of counts.entries()) {
      const flight = manifest.flights[i]
      assert.equal(flight.number, i + 1)
      assert.equal(flight.captures, count)
      assert.equal(flight.status, 'completed')
      assert.equal(flight.reason, 'landed')
      assert.equal(flight.boardNeutral, true)
      assert.equal(flight.evidence.path, `flights/${i + 1}.json`)
      assert.equal(sha(flight.evidence.path), flight.evidence.sha256)
      assert.equal(sha(`flights/${i + 1}-quality.json`), flight.evidence.qualitySha256)
      const record = JSON.parse(read(flight.evidence.path).toString())
      assert.equal(record.images.length, count)
      for (const image of record.images) {
        assert.match(image.filename, /^sortie-\d+-photo-\d+\.png$/)
        const path = 'images/' + image.filename
        assert.equal(sha(path), image.sha256)
        const png = read(path)
        assert.equal(png.readUInt32BE(16), 640)
        assert.equal(png.readUInt32BE(20), 480)
        photos.add(image.filename)
      }
    }
    assert.equal(photos.size, manifest.captures)
    assert.deepEqual([...photos].sort(), readdirSync(join(output, 'images')).sort())
    return { manifestSha256, captures: counts }
  }
  return {
    straight: collect('straight', join(examples, 'field-vga.json'), [36]),
    diagonal: collect('diagonal', diagonal, [54]),
    split: collect('split', small, [20, 34]),
  }
}

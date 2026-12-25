import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkElevationGrid } from '../../resources/functions/drone/mapping/checkpoints'
import { primaryGeoTiffBytes, primaryGeoTiffDeclaration } from '../fixtures/volumes/geotiff'

const folder = 'examples/field-map'
const grid = readFileSync(join(folder, 'field.asc'), 'utf8')
const metadata = readFileSync(join(folder, 'metadata.json'), 'utf8')
const checks = readFileSync(join(folder, 'checkpoints.json'), 'utf8')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const input = JSON.parse(checks)

function tiffDeclaration() {
  const fixture = JSON.parse(primaryGeoTiffDeclaration())
  fixture.metadata.provenance.groundClassification = JSON.parse(metadata).provenance.groundClassification
  return JSON.stringify(fixture)
}

test('independent UTM GeoTIFF words and ASCII north-first cells yield the same signed elevation residuals', async () => {
  const declaration = tiffDeclaration()
  const ascii = await checkElevationGrid(grid, metadata, checks)
  const tiff = await checkElevationGrid(primaryGeoTiffBytes(), declaration, JSON.stringify({ ...input, metadataSha256: hash(declaration) }))
  expect(ascii.sourceSha256).not.toBe(tiff.sourceSha256)
  expect(ascii.rows).toEqual(tiff.rows)
  for (const report of [ascii, tiff]) {
    expect(report.rows.map(row => row.residualM)).toEqual([0.125, -0.125, 0, -0.0625])
    expect(report.meanResidualM).toBe(-0.015625)
    expect(report.rmseM).toBe(0.09375)
    expect(report.maxAbsoluteResidualM).toBe(0.125)
    expect(report.counts.within).toBe(4)
    expect(report.physicalAccuracyVerified).toBe(false)
    expect(JSON.stringify(report)).not.toMatch(/500001|4100003|check-0/)
  }
})

test('nodata, outside, edge and uncertainty crossing a cell boundary cannot contribute zero error', async () => {
  const points = [[3, 3], [-1, 1], [2, 1], [1.875, 1], [6, 2], [0, 0]].map(([x, y], i) => ({
    ...input.points[0], id: 'point-' + i, eastM: 500000 + x!, northM: 4100000 + y!, horizontalBoundM: i === 3 ? 0.125 : 0,
  }))
  const result = await checkElevationGrid(grid, metadata, JSON.stringify({ ...input, points }))
  expect(result.rows.map(row => row.status)).toEqual(['nodata', 'outside', 'ambiguous', 'ambiguous', 'ambiguous', 'ambiguous'])
  expect(result.compared).toBe(0)
  expect([result.meanResidualM, result.rmseM, result.maxAbsoluteResidualM]).toEqual([null, null, null])
})

test('vertical measurement bounds distinguish inclusive tolerance from overlapping and definitely exceeded limits', async () => {
  const changed = JSON.parse(checks)
  changed.points[0].elevationM = 7.78125
  changed.points[1].elevationM = 6.28125
  changed.points[2].elevationM = -1.5
  const result = await checkElevationGrid(grid, metadata, JSON.stringify(changed))
  expect(result.rows.map(row => row.status)).toEqual(['within', 'uncertain', 'exceeds', 'within'])
  expect(result.compared).toBe(4)
})

test('refuse changed bytes, mixed evidence, undeclared ground and invalid reference or point records', async () => {
  await expect(checkElevationGrid(grid + '\n', metadata, checks)).rejects.toThrow()
  await expect(checkElevationGrid(grid, metadata + '\n', checks)).rejects.toThrow()
  for (const change of [
    { independence: 'control' }, { evidence: 'operator-declared-survey' }, { toleranceM: -1 },
    { reference: { ...input.reference, horizontalUnit: 'ft' } },
    { reference: { ...input.reference, horizontalCrs: { ...input.reference.horizontalCrs, id: 'EPSG:32612' } } },
    { reference: { ...input.reference, verticalDatum: { ...input.reference.verticalDatum, id: 'other' } } },
    { points: [] }, { points: [...input.points, { ...input.points[0], id: 'repeat' }] },
    { points: [{ ...input.points[0], id: input.points[1].id }, input.points[1]] },
    { points: [{ ...input.points[0], horizontalBoundM: null }] }, { points: [{ ...input.points[0], note: 'secret' }] },
  ]) await expect(checkElevationGrid(grid, metadata, JSON.stringify({ ...input, ...change }))).rejects.toThrow()
  const unknown = primaryGeoTiffDeclaration()
  await expect(checkElevationGrid(primaryGeoTiffBytes(), unknown, JSON.stringify({ ...input, metadataSha256: hash(unknown) }))).rejects.toThrow()
})

test('Buddy and standalone CLI distinguish a valid shortfall from a privately rejected declaration', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elevation-'))
  try {
    const data = join(root, 'private.tif'), sidecar = join(root, 'private.json'), points = join(root, 'private-points.json')
    const declaration = tiffDeclaration()
    writeFileSync(data, primaryGeoTiffBytes())
    writeFileSync(sidecar, declaration)
    writeFileSync(points, JSON.stringify({ ...input, metadataSha256: hash(declaration), toleranceM: 0.1 }))
    const args = ['mapping:checkpoints', data, sidecar, points, '--format', 'geotiff']
    const options = { encoding: 'utf8' as const, timeout: 30000 }
    const result = spawnSync('./buddy', args, options)
    expect(result.status).toBe(2)
    expect(JSON.parse(result.stdout).counts.uncertain).toBe(2)
    const cli = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], options)
    expect(cli.status).toBe(2)
    expect(cli.stdout).toBe(result.stdout)
    writeFileSync(points, checks)
    const refused = spawnSync('./buddy', args, options)
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).not.toMatch(/private|check-0|500001/)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

test('a decimal boundary never acquires a height through floating point rounding', async () => {
  const small = grid.replace('500000', '0.1').replace('cellsize 2', 'cellsize 0.1')
  const descriptor = JSON.parse(metadata)
  descriptor.provenance.sourceSha256 = hash(small)
  const text = JSON.stringify(descriptor)
  const points = [{ ...input.points[0], eastM: 0.3, northM: 4100000.05, horizontalBoundM: 0 }]
  const result = await checkElevationGrid(small, text, JSON.stringify({ ...input, metadataSha256: hash(text), points }))
  expect(result.counts.ambiguous).toBe(1)
  expect(result.compared).toBe(0)
})

test('an operator declaration needs both source stages and cannot authenticate a field survey', async () => {
  const descriptor = JSON.parse(metadata)
  const provenance = descriptor.provenance
  provenance.evidence = 'operator-imported'
  provenance.sourceKind = 'photogrammetry'
  const evaluate = () => {
    const text = JSON.stringify(descriptor)
    return checkElevationGrid(grid, text, JSON.stringify({ ...input, metadataSha256: hash(text), evidence: 'operator-declared-survey' }))
  }
  await expect(evaluate()).rejects.toThrow()
  provenance.acquisition = { status: 'external', sourceId: 'sample-images' }
  await expect(evaluate()).rejects.toThrow()
  provenance.reconstructionOrMeshing = { status: 'external', sourceId: 'sample-model' }
  const result = await evaluate()
  expect(result.independenceVerified).toBe(false)
  expect(result.physicalAccuracyVerified).toBe(false)
})

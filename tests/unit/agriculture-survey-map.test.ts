import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { mapSurveyReplay } from '../../resources/functions/drone/drivers/survey-map'
import { replaySurveyCamera } from '../../resources/functions/drone/drivers/survey-replay'
import { geodeticToNed } from '../../resources/functions/drone/estimation/frames'
import { exportSurveyReplay } from '../../scripts/replay-survey-camera'

test('independent radial projection matches each exported grid centre, source pixel and transparent gap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'farm-replay-map-'))
  try {
    const { directory, manifest } = await exportSurveyReplay(join(root, 'field'))
    const info = JSON.parse(await readFile(manifest, 'utf8'))
    const load = (path: string) => readFile(join(directory, path))
    expect(info.version).toBe(2)
    expect(info.map.outputs).toHaveLength(4)
    for (const file of info.map.outputs)
      expect(createHash('sha256').update(await load(file.path)).digest('hex')).toBe(file.sha256)
    const field = await decode(await load('field.png'))
    expect([field.width, field.height]).toEqual([96, 160])
    expect((await load('field.pgw')).toString().trim().split('\n').map(Number)).toEqual([0.25, 0, 0, -0.25, -11.875, 19.875])
    const photos = []
    for (const photo of info.images) photos.push({ ...photo, pixels: (await decode(await load(photo.path))).data })
    const rows = (await load('sources.csv')).toString().trim().split('\n').slice(1)
    expect(rows).toHaveLength(96 * 160)
    const expected = new Uint8Array(96 * 160 * 4)
    const expectedRows = []
    for (let i = 0; i < rows.length; i++) {
      const row = Math.floor(i / 96), column = i % 96
      const north = 19.875 - row / 4, east = -11.875 + column / 4
      let closest = Infinity, count = 0, source = ',,'
      for (const photo of photos) {
        const [n, e, down] = photo.positionM, depth = -down - 0.04
        const u = (e - east) / depth, v = (north - n) / depth
        const radial = 60 * (1 + 0.04 * (u * u + v * v))
        const x = Math.floor(48 + radial * u), y = Math.floor(36 + radial * v)
        if (x < 0 || x >= 96 || y < 0 || y >= 72) continue
        count++
        const distance = (e - east) ** 2 + (n - north) ** 2 + depth ** 2
        if (distance >= closest) continue
        closest = distance
        const offset = 4 * (96 * y + x)
        expected.set(photo.pixels.subarray(offset, offset + 4), i * 4)
        source = [photo.sequence, x, y].join(',')
      }
      expectedRows.push([row, column, count, source].join(','))
    }
    expect(rows.join('\n') === expectedRows.join('\n')).toBe(true)
    expect(Buffer.from(field.data).equals(Buffer.from(expected))).toBe(true)
    const gaps = JSON.parse((await load('gaps.geojson')).toString())
    expect(gaps.features).toHaveLength(2)
    for (const parcel of info.map.parcels) {
      expect([parcel.coveredM2, parcel.multipleViewsM2, parcel.bothAxesM2, parcel.missingM2]).toEqual([168, 168, 0, 312])
      const feature = gaps.features.find((f: { properties: { parcel: string } }) => f.properties.parcel === parcel.id)
      expect(feature.properties.areaM2).toBe(312)
      const ring = feature.geometry.coordinates[0]
      expect(ring[0]).toEqual(ring[4])
      const south = parcel.id === 'north-parcel' ? 7 : -20
      for (const [i, [longitudeDeg, latitudeDeg]] of ring.entries()) {
        const [n, e] = geodeticToNed({ longitudeDeg, latitudeDeg, ellipsoidHeightM: 100 }, info.origin)
        expect(n).toBeCloseTo(i === 2 || i === 3 ? south + 13 : south, 5)
        expect(e).toBeCloseTo(i === 1 || i === 2 ? 12 : -12, 5)
      }
    }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('missing images stay unknown and repeated exposures cannot inflate overlap', async () => {
  const empty = mapSurveyReplay([])
  expect(empty.rgba.some(Boolean)).toBe(false)
  expect(empty.gaps.features.map(f => f.properties.areaM2)).toEqual([480, 480])
  const run = await Bun.file(new URL('../../docs/arducopter-sitl-survey-pass.json', import.meta.url)).json()
  const frame = replaySurveyCamera(run.observations.trace).images[0]!
  expect(() => mapSurveyReplay([frame, frame])).toThrow('Invalid replay image')
  expect(mapSurveyReplay([frame]).summary.parcels.every(p => p.multipleViewsM2 === 0)).toBe(true)
})

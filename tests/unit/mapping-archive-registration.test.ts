import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { registerRgbCampaign, traceRgbCell, traceRgbPixel, verifyRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'
import { archiveVisit } from '../../resources/functions/drone/mapping/visit-archive'
import { makeVisit } from '../../scripts/qualify-visit-archive'

test('two linked visits replay exact ties, cell sources and independent checks and refuse a missing non-winner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'linked-map-'))
  try {
    const folder = join(root, 'visits'), original = join(root, 'source')
    mkdirSync(folder)
    const { path, frames } = await makeVisit(original, 4, 'linked', 105)
    const visits = []
    for (const [sequence, visitId] of ['before', 'after'].entries()) {
      const text = JSON.stringify({ profile: 'imx500-visit-v1', frames: frames.slice(2 * sequence, 2 * sequence + 2) })
      writeFileSync(path, text)
      const copy = await archiveVisit(path, pestHash(text), join(folder, visitId))
      visits.push({ sequence, visitId, archiveSha256: copy.manifestSha256 })
    }
    rmSync(original, { recursive: true })
    const route = 'examples/pests/route.json', worksheet = join(root, 'worksheet.json'), maps = join(root, 'maps')
    const form = { profile: 'imx500-archive-log-v1', geometry: 'declared-flat-undistorted', independence: 'declared-held-out',
      routeSha256: pestHash(readFileSync(route)), visits, maxVisitSpanMs: 3000, toleranceMm: 20 }
    writeFileSync(worksheet, JSON.stringify(form))
    const image = readFileSync(join(folder, 'before/photo-0/corrected/image.png'))
    const hash = pestHash(image)
    const ground = ['pointId,role,crs,eastMm,northMm,boundMm']
    const marks = ['requestId,imageSha256,pointId,x,y']
    const exposures = ['requestId,exposureUtcMs']
    for (const [i, [x, y]] of ([[0, 0], [12, 0], [12, 8], [0, 8], [2, 2], [6, 6], [10, 2]] as const).entries()) {
      ground.push(['mark-' + i, i < 4 ? 'control' : 'check', 'EPSG:32611', 500000000 + 1000 * x, 4100000000 - 1000 * y, 1].join(','))
      for (let n = 0; n < 4; n++)
        marks.push(['linked-' + n + ':1', hash, 'mark-' + i, 128 + 250 * x, 520 + 250 * y].join(','))
    }
    for (let n = 0; n < 4; n++) exposures.push(['linked-' + n + ':1', 1796000000000 + n * 2000].join(','))
    for (const [name, rows] of Object.entries({ ground, marks, exposures })) writeFileSync(join(root, name + '.csv'), rows.join('\n'))
    const invalid = join(root, 'invalid')
    for (const bad of [[visits[1]], [visits[0]], [visits[0], { ...visits[1], visitId: '../before' }],
      [{ ...visits[0], archiveSha256: '0'.repeat(64) }], [...visits, ...visits]]) {
      writeFileSync(worksheet, JSON.stringify({ ...form, visits: bad }))
      await expect(registerRgbCampaign(route, worksheet, invalid)).rejects.toThrow()
      expect(existsSync(invalid)).toBe(false)
    }
    writeFileSync(worksheet, JSON.stringify(form))
    const result = await registerRgbCampaign(route, worksheet, maps)
    expect(result).toMatchObject({ profile: 'plane-archive-v1', images: 4, visits: 2, unknownPixels: 0, archives: visits })
    const digest = result.manifestSha256
    expect(result.checkpoints).toMatchObject({ observations: 12, repeatedLocations: 3, maxErrorMm: 0, comparisons: [{ from: 0, to: 1, locations: 3, maxShiftMm: 0 }] })
    // Move one held-out mark by two pixels, 8 mm, in the second visit. It must appear in both
    // reports without changing the fit, because held-out marks never enter it.
    const moved = marks.map(row => row.startsWith('linked-2:1,') && row.includes(',mark-4,') ? row.replace(/,[^,]*,[^,]*$/, ',630,1020') : row)
    expect(moved.filter((row, i) => row !== marks[i])).toHaveLength(1)
    writeFileSync(join(root, 'marks.csv'), moved.join('\n'))
    const drifted = await registerRgbCampaign(route, worksheet, join(root, 'drifted'))
    expect(drifted.checkpoints.maxErrorMm).toBeCloseTo(8, 6)
    expect(drifted.checkpoints.comparisons[0]!.maxShiftMm).toBeCloseTo(8, 6)
    for (const visit of ['before', 'after'])
      expect(readFileSync(join(root, 'drifted', visit + '.png'))).toEqual(readFileSync(join(maps, visit + '.png')))
    writeFileSync(join(root, 'marks.csv'), marks.join('\n'))
    // The real command, stopped by a full disk or a real SIGKILL at each publication boundary.
    const publish = (fault: string, target: string) => spawnSync(process.execPath,
      ['--no-install', '--preload', './tests/fixtures/artifacts/storage-fault.ts', '--config=bin/bunfig.toml', 'bin/drone.ts', 'mapping:register', route, worksheet, target],
      { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', env: { ...process.env, DRONE_STORAGE_FAULT: fault } })
    const full = publish('full', invalid)
    expect(full.status).toBe(1)
    expect(full.stderr).toContain('not enough free space')
    expect(existsSync(invalid)).toBe(false)
    for (const fault of ['open:after.png', 'before-manifest', 'after-manifest']) {
      const partial = join(root, fault.replace(/[^a-z]/g, '-'))
      expect(publish(fault, partial).signal).toBe('SIGKILL')
      expect(existsSync(partial)).toBe(true)
      expect(existsSync(join(partial, 'manifest.json'))).toBe(fault === 'after-manifest')
      await expect(verifyRgbCampaign(partial, digest)).rejects.toThrow()
      // A retry cannot adopt or overwrite the partial copy.
      expect(publish('', partial).status).toBe(1)
    }
    const retried = publish('', join(root, 'retried'))
    expect(retried.status).toBe(0)
    expect(JSON.parse(retried.stdout).manifestSha256).toBe(digest)
    const trace = await traceRgbPixel(maps, digest, 'after', 2, 3)
    expect(trace.point).toMatchObject({ views: 2, photo: { origin: { requestId: 'linked-2:1' } } })
    expect(pestHash(trace.original!)).toBe(hash)
    const cell = await traceRgbCell(maps, digest, 'cell-0')
    expect(cell.images).toHaveLength(2)
    for (const file of cell.images) expect(pestHash(file.contents)).toBe(hash)
    const last = join(folder, 'after/photo-3/corrected/image.png')
    renameSync(last, join(root, 'removed.png'))
    await expect(verifyRgbCampaign(maps, digest)).rejects.toThrow()
    await expect(registerRgbCampaign(route, worksheet, invalid)).rejects.toThrow()
    expect(existsSync(invalid)).toBe(false)
    renameSync(join(root, 'removed.png'), last)
    writeFileSync(join(maps, 'images/marks.csv'), marks.join('\n') + '\n')
    await expect(verifyRgbCampaign(maps, digest)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 180000)

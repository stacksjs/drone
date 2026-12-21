import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import base from '../examples/pests/route.json'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { sharedControlPlan } from '../resources/functions/drone/mapping/shared-control'
import { archiveVisit } from '../resources/functions/drone/mapping/visit-archive'
import { stripStations } from './qualify-strip-map'
import { makeVisit } from './qualify-visit-archive'

const root = mkdtempSync(join(tmpdir(), 'archive-map-'))
function run(args: string[], expected = 0) {
  const result = spawnSync(process.execPath, ['--no-install', 'bin/drone.ts', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  assert.equal(result.status, expected, result.stderr)
  if (!expected) return JSON.parse(result.stdout)
}

try {
  const visits = join(root, 'visits'), source = join(root, 'source'), archive = join(visits, 'field')
  mkdirSync(visits)
  mkdirSync(source)
  // Each strip has its own encoded scene. Repeated pixels within a strip
  // isolate the registration math from changing vegetation and camera noise.
  const frames: { directory: string, manifestSha256: string }[] = []
  for (let i = 0; i < 7; i++) {
    const group = join(root, 'group-' + i)
    const visit = await makeVisit(group, 80, 'strip-' + i, 40 + 25 * i)
    for (const frame of visit.frames) {
      const directory = 'photo-' + frames.length
      renameSync(join(group, frame.directory), join(source, directory))
      frames.push({ directory, manifestSha256: frame.manifestSha256 })
    }
    Bun.gc(true)
    console.error('Generated', frames.length)
  }
  const plan = JSON.stringify({ profile: 'imx500-visit-v1', frames })
  writeFileSync(join(source, 'plan.json'), plan)
  const receipt = await archiveVisit(join(source, 'plan.json'), pestHash(plan), archive)
  rmSync(source, { recursive: true })
  const route = { ...base, width: 50, height: 80, cellMm: 5000, samplesPerSide: 10 }
  const routeText = JSON.stringify(route), routePath = join(root, 'route.json')
  writeFileSync(routePath, routeText)
  const stations = stripStations()
  const layout = sharedControlPlan(stations, 'inside')
  const ground = new Map<string, string>(), marks = ['requestId,imageSha256,pointId,x,y'], utc = ['requestId,exposureUtcMs']
  const best = new Float64Array(400000).fill(-1), winning = new Uint16Array(best.length)
  const ties = new Set<number>()
  for (const [i, frame] of frames.entries()) {
    const { requestId, imageSha256 } = JSON.parse(readFileSync(join(archive, frame.directory, 'corrected/manifest.json'), 'utf8'))
    const { west, north, dx, dy } = stations[i]!
    const u = (metres: number) => (metres - west) * 4056 / (640 * dx)
    const v = (metres: number) => (metres - north) * 3040 / (480 * dy)
    utc.push([requestId, 1796000000000 + i * 1000].join(','))
    const photo = layout.photos[i]!
    for (const [role, points] of [['control', photo.control], ['check', photo.checks]] as const) {
      for (const { eastMm, southMm } of points) {
        const key = 'p-' + eastMm + '-' + southMm
        ground.set(key, [key, role, route.crs, route.westMm + eastMm, route.northMm - southMm, 1].join(','))
        marks.push([requestId, imageSha256, key, u(eastMm / 1000), v(southMm / 1000)].join(','))
      }
    }
    // Independent rectangular overlap oracle. Never use the fitted transform.
    const [nw, , se] = photo.control
    for (let y = Math.ceil(nw!.southMm / 500 - .5); y <= se!.southMm / 500 - .5; y++) {
      for (let x = Math.ceil(nw!.eastMm / 500 - .5); x <= se!.eastMm / 500 - .5; x++) {
        const col = u(.5 * x + .25), row = v(.5 * y + .25), slot = y * 500 + x
        const margin = Math.min(col, row, 4056 - col, 3040 - row)
        if (Math.abs(margin - best[slot]!) < 1e-7) ties.add(slot)
        else if (margin > best[slot]!) {
          best[slot] = margin
          winning[slot] = i + 1
          ties.delete(slot)
        }
      }
    }
  }
  for (const [file, lines] of [['marks', marks], ['exposures', utc], ['ground', ['pointId,role,crs,eastMm,northMm,boundMm', ...ground.values()]]] as const)
    writeFileSync(join(root, file + '.csv'), lines.join('\n') + '\n')
  const worksheet = join(root, 'linked.json'), maps = join(root, 'maps')
  writeFileSync(worksheet, JSON.stringify({ profile: 'imx500-archive-log-v1', routeSha256: pestHash(routeText),
    geometry: 'declared-flat-undistorted', independence: 'declared-held-out', toleranceMm: 20, maxVisitSpanMs: 600000,
    visits: [{ visitId: 'field', sequence: 0, archiveSha256: receipt.manifestSha256 }] }))
  Bun.gc(true)
  const start = performance.now()
  console.error('Registering', receipt.sourceBytes)
  const result = run(['mapping:register', routePath, worksheet, maps])
  const mapped = performance.now()
  assert.equal(result.images, 560)
  assert.equal(result.unknownPixels, 0)
  assert.equal(result.linkedSourceBytes, receipt.sourceBytes)
  const winners = readFileSync(join(maps, 'field.sources16le'))
  const map = await decode(readFileSync(join(maps, 'field.png')))
  assert.equal(winners.length, 800000)
  for (let i = 0; i < winning.length; i++) {
    const actual = winners.readUInt16LE(i * 2)
    assert(actual > 0 && actual <= 560)
    assert.equal(actual, winning[i], 'pixel ' + i)
    assert(Math.abs(map.data[4 * i]! - (40 + 25 * Math.floor((actual - 1) / 80))) <= 2)
  }
  console.error('Replaying', ties.size)
  const verify = ['mapping:verify', maps, result.manifestSha256]
  const verifying = performance.now()
  assert.equal(run(verify).manifestSha256, result.manifestSha256)
  const replayed = performance.now()
  const last = join(archive, 'photo-559/corrected/image.png')
  const bytes = readFileSync(last)
  bytes[100] = bytes[100]! ^ 1
  writeFileSync(last, bytes)
  run(verify, 1)
  const bad = join(root, 'invalid-map')
  run(['mapping:register', routePath, worksheet, bad], 1)
  assert(!existsSync(bad))
  console.log({ frames: result.images, sourceBytes: receipt.sourceBytes, pixels: best.length, ties: ties.size,
    registerMs: mapped - start, verifyMs: replayed - verifying, alteredRejected: true })
}
finally { rmSync(root, { recursive: true, force: true }) }

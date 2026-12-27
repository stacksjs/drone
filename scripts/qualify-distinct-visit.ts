import assert from 'node:assert/strict'
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { readFullStill } from '../resources/functions/drone/mapping/full-still'
import { prepareStillCorrection } from '../resources/functions/drone/payloads/rectify'
import { fullStillFixture } from './qualify-full-still'
import { stripStations } from './qualify-strip-map'
import { makeVisit } from './qualify-visit-archive'

// The smooth synthetic field has an east-west colour gradient and green
// bands running along the north-south axis. The same ground location has
// the same expected RGB across camera footprints, independent of sequence.
export function fieldRed(east: number) { return Math.round(78 + .36 * east) }
export function fieldGreen(east: number, south: number) {
  return Math.round(92 + .21 * south + 24 * Math.cos(east / 7))
}
export function fieldBlue(south: number) { return Math.round(115 - .12 * south) }

function paint(pixels: Uint8Array, station: ReturnType<typeof stripStations>[number]) {
  const { west, north, dx, dy } = station
  const east = Array.from({ length: 4056 }, (_, i) => west + (i + .5) * 640 * dx / 4056)
  const red = east.map(fieldRed), bands = east.map(x => 24 * Math.cos(x / 7))
  for (let row = 0; row < 3040; row++) {
    const south = north + (row + .5) * 480 * dy / 3040
    const blue = fieldBlue(south)
    for (let col = 0; col < 4056; col++) {
      const i = 4 * (4056 * row + col)
      pixels[i] = red[col]!
      pixels[i + 1] = Math.round(92 + .21 * south + bands[col]!)
      pixels[i + 2] = blue
    }
  }
}

if (import.meta.main) {
  assert(process.argv.length === 3, 'Supply a private fixture directory')
  const root = resolve(process.argv[2]!)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const correction = prepareStillCorrection(JSON.stringify(fullStillFixture()), true)
  const frames = [], jpegs = new Set<string>(), images = new Set<string>()
  let bytes = 0
  for (const [i, station] of stripStations().entries()) {
    const directory = 'photo-' + i, target = join(root, directory)
    const start = performance.now()
    if (!existsSync(target)) {
      const stage = mkdtempSync(join(root, '.pending-'))
      try {
        const group = await makeVisit(stage, 1, 'station-' + i, 255, { correction, paint: data => paint(data, station) })
        renameSync(join(stage, group.frames[0]!.directory), target)
      }
      finally { rmSync(stage, { recursive: true, force: true }) }
    }
    const frame = { directory, manifestSha256: pestHash(readFileSync(join(target, 'corrected/manifest.json'))) }
    const { capture, saved, sourceBytes } = await readFullStill(root, frame)
    assert.equal(capture.requestId, 'station-' + i + '-0:1')
    assert(!jpegs.has(capture.sha256) && !images.has(saved.imageSha256))
    jpegs.add(capture.sha256)
    images.add(saved.imageSha256)
    frames.push(frame)
    bytes += sourceBytes
    Bun.gc(true)
    console.error(JSON.stringify({ frame: i + 1, sourceBytes, bytes, elapsedMs: Math.round(performance.now() - start), rss: process.memoryUsage().rss }))
  }
  assert.equal(frames.length, 560)
  const text = JSON.stringify({ profile: 'imx500-visit-v1', frames })
  const planPath = join(root, 'plan.json')
  const tempPath = join(root, `.plan.${process.pid}.${Date.now()}.tmp`)
  const fd = openSync(tempPath, 'wx', 0o600)
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  }
  finally {
    closeSync(fd)
  }
  try {
    linkSync(tempPath, planPath)
  }
  finally {
    rmSync(tempPath, { force: true })
  }
  console.log(JSON.stringify({ sha256: pestHash(text), bytes, jpegs: jpegs.size, images: images.size }))
}

import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeVisit } from '../../scripts/qualify-visit-archive'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { captureSchedule, checkCaptures } from '../../resources/functions/drone/mapping/check-captures'
import { savePayloadCapture } from '../../resources/functions/drone/payloads/artifact'
import { payloadJson } from '../../resources/functions/drone/payloads/bench'
import { prepareStillCorrection } from '../../resources/functions/drone/payloads/rectify'
import { verifyVisit } from '../../resources/functions/drone/mapping/visit-archive'

const schedule = (flights: unknown[], calibrationSha256 = pestHash('lens')) =>
  JSON.stringify({ profile: 'imx500-schedule-v1', calibrationSha256, flights })

test('a schedule pins the slots before any camera output exists', () => {
  const names = Array.from({ length: 640 }, (_, i) => 'photo-' + i)
  const text = schedule([{ flight: 16, directories: names }])
  expect(captureSchedule(text, pestHash(text)).slots.at(-1)).toEqual({ flight: 16, slot: 640, directory: 'photo-639' })
  expect(() => captureSchedule(text + ' ', pestHash(text))).toThrow()
  const first = { flight: 1, directories: ['one'] }
  for (const flights of [[], [first, first], [first, { ...first, flight: 2 }], [{ ...first, flight: 0 }],
    ...[[], ['../x'], ['one', 'one'], [...names, 'extra']].map(directories => [{ flight: 1, directories }])]) {
    const invalid = schedule(flights)
    expect(() => captureSchedule(invalid, pestHash(invalid))).toThrow()
  }
})

test('a wholly lost batch is visible even without an acquisition log and cannot create an archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-batch-'))
  try {
    const directories = Array.from({ length: 20 }, (_, i) => 'slot-' + i)
    const text = schedule([{ flight: 16, directories }])
    const path = join(root, 'schedule.json'), output = join(root, 'archive')
    writeFileSync(path, text)
    const result = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'mapping:check-captures', path, pestHash(text),
      '--archive', output], { encoding: 'utf8', timeout: 30000 })
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ complete: false, expected: 20, verified: 0, archive: null,
      problems: directories.map((directory, i) => ({ flight: 16, slot: i + 1, directory, status: 'absent' })) })
    expect(existsSync(output)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 35000)

test('preflight slots bind full size receipts to camera files and survive archive verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'check-stills-'))
  try {
    const source = join(root, 'source'), output = join(root, 'archive')
    const { frames } = await makeVisit(source, 2)
    const path = join(source, 'schedule.json')
    const flights = frames.map(({ directory }, i) => ({ flight: i + 15, directories: [directory] }))
    const lens = pestHash(readFileSync(join(source, 'photo-0/corrected/calibration.json')))
    const text = schedule(flights, lens)
    writeFileSync(path, text)
    const inspect = () => checkCaptures(path, pestHash(text), output)
    const problems = async () => {
      const report = await inspect()
      expect(report.complete).toBe(false)
      expect(existsSync(output)).toBe(false)
      return report.problems.map(row => row.status)
    }
    const receipts = frames.map(({ directory, manifestSha256 }) => {
      const target = join(source, directory), corrected = join(target, 'corrected')
      const manifest = join(corrected, 'manifest.json'), saved = JSON.parse(readFileSync(manifest, 'utf8'))
      return JSON.stringify({ directory: target, image: join(target, 'capture.jpg'), manifest: join(target, 'capture.json'),
        sha256: saved.jpegSha256, corrected: { directory: corrected, manifest, image: join(corrected, 'image.png'), manifestSha256, ...saved } })
    })
    const a = join(source, 'photo-0.receipt.json'), b = join(source, 'photo-1.receipt.json')
    writeFileSync(a, receipts[0]!)
    expect(await problems()).toEqual(['no-receipt'])
    writeFileSync(b, receipts[0]!)
    expect(await problems()).toEqual(['invalid'])
    unlinkSync(b)
    symlinkSync(a, b)
    expect(await problems()).toEqual(['invalid'])
    unlinkSync(b)
    writeFileSync(b, receipts[1]!)
    const one = join(source, 'photo-1'), other = join(source, 'other')
    renameSync(one, other)
    expect(await problems()).toEqual(['no-directory'])
    // A second complete copy with matching paths still represents just one request.
    const first = join(source, 'photo-0')
    const capture = { ...JSON.parse(readFileSync(join(first, 'capture.json'), 'utf8')), jpeg: readFileSync(join(first, 'capture.jpg')) }
    const files = await savePayloadCapture(capture, one)
    const lensText = readFileSync(join(first, 'corrected/calibration.json'), 'utf8')
    const corrected = await prepareStillCorrection(lensText, true).save(capture, one)
    writeFileSync(b, payloadJson({ ...files, corrected }))
    expect(await problems()).toEqual(['duplicate-request', 'duplicate-request'])
    rmSync(one, { recursive: true })
    renameSync(other, one)
    writeFileSync(b, receipts[1]!)
    const image = join(one, 'corrected/image.png')
    renameSync(image, other)
    writeFileSync(image, 'broken')
    expect(await problems()).toEqual(['invalid'])
    renameSync(other, image)
    const wrong = schedule(flights)
    writeFileSync(path, wrong)
    expect((await checkCaptures(path, pestHash(wrong))).problems.map(row => row.status)).toEqual(['wrong-calibration', 'wrong-calibration'])
    writeFileSync(path, text)
    const result = await inspect()
    expect(result).toMatchObject({ complete: true, expected: 2, verified: 2, problems: [], registrationAllowed: false, archive: { count: 2 } })
    expect((await verifyVisit(output, result.archive!.manifestSha256)).count).toBe(2)
    await expect(inspect()).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { photoChecks, readPhotoChecks } from '../../resources/functions/drone/mapping/photo-checks'
import { photoModel } from '../../resources/functions/drone/mapping/photo-marks'
import fixture from '../../examples/photo-checks/survey.json'

const file = (name: string) => resolve('examples/photo-checks', name)
const cameras = readFileSync(file('cameras.txt'), 'utf8')
const images = readFileSync(file('images.txt'), 'utf8')
function evaluate(edit?: (survey: typeof fixture) => void) {
  const survey = structuredClone(fixture)
  edit?.(survey)
  return photoChecks(cameras, images, JSON.stringify(survey))
}

test('reserved targets never affect the fit or each other', () => {
  const base = evaluate()
  expect(base.status).toBe('exceeds')
  expect(base.heldOut.elevationRmseM).toBeLessThan(0.1)
  expect(base.heldOut.residuals[1]!.upM).toBeCloseTo(-0.12, 7)
  expect(base.heldOut.residuals[1]!.exceedsElevation).toBe(true)
  const moved = evaluate(s => { s.targets[4]!.eastM += 5 })
  expect(moved.controlFit).toEqual(base.controlFit)
  expect(moved.heldOut.residuals[1]).toEqual(base.heldOut.residuals[1])
  expect(moved.heldOut.residuals[0]!.exceedsHorizontal).toBe(true)
  const within = evaluate(s => { s.targets[5]!.upM = 120 })
  expect(within.status).toBe('within')
  expect(within.independenceVerified || within.physicalAccuracyVerified || within.finishedMapChecked).toBe(false)
})

test('mark and alignment limits apply separately', () => {
  const pixel = evaluate((s) => {
    s.targets[0]!.marks[0]!.x += 4
    s.limits.horizontalM = s.limits.elevationM = 100
  })
  expect(pixel.marks[0]!.exceeds).toBe(true)
  expect(pixel.status).toBe('exceeds')
  const fit = evaluate(s => { s.targets[0]!.eastM += 1 })
  expect(fit.controlFit.residuals.some(r => r.exceedsHorizontal)).toBe(true)
  expect(fit.status).toBe('exceeds')
})

test('reject unbound models, invalid roles, missing views and reused observations', () => {
  const cases: Array<(s: typeof fixture) => void> = [
    s => { s.imagesSha256 = s.camerasSha256 },
    s => { s.camerasSha256 = s.imagesSha256 },
    s => { s.targets.forEach(t => { t.role = 'control' }) },
    s => { s.targets[0]!.role = 'unknown' },
    s => { s.targets.splice(0, 2) },
    s => { s.targets[0]!.marks.length = 2 },
    s => { s.targets[0]!.marks[0]!.x = 800 },
    s => { s.targets[0]!.marks[0]!.image = 'unknown.jpg' },
    s => { s.targets[0]!.marks[0]!.image = s.targets[0]!.marks[1]!.image },
    s => { s.targets[4]!.marks[0] = s.targets[0]!.marks[0]! },
    s => { s.targets[4]!.id = s.targets[0]!.id },
    s => { s.limits.markPx = 0 },
  ]
  for (const edit of cases) expect(() => evaluate(edit)).toThrow()
  expect(() => photoModel(cameras, images.replace('1 frame-', '2 frame-'))).toThrow()
  expect(() => photoModel(cameras, images.replace('frame-1', 'frame-0'))).toThrow()
  expect(() => photoModel(cameras, images.repeat(2100))).toThrow()
})

test('Buddy emits diagnostics for exceeded limits and fails privately on invalid input', async () => {
  const root = mkdtempSync(join(tmpdir(), 'photo-checks-'))
  try {
    const path = join(root, 'private.json')
    const run = () => spawnSync('./buddy', ['mapping:photo-checks', file('cameras.txt'), file('images.txt'), path], { encoding: 'utf8' })
    symlinkSync(file('survey.json'), path)
    await expect(readPhotoChecks(file('cameras.txt'), file('images.txt'), path)).rejects.toThrow()
    rmSync(path)
    writeFileSync(path, 'private-farm-secret')
    const invalid = run()
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).not.toContain('private-farm-secret')
    writeFileSync(path, JSON.stringify(fixture))
    const exceeded = run()
    expect(exceeded.status).toBe(2)
    expect(JSON.parse(exceeded.stdout)).toEqual(evaluate())
    const survey = structuredClone(fixture)
    survey.targets[5]!.upM = 120
    writeFileSync(path, JSON.stringify(survey))
    expect(run().status).toBe(0)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

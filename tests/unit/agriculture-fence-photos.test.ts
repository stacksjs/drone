import { expect, test } from 'bun:test'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateFencePhotos } from '../../examples/fence/photos/generate'
import { compareFence, fenceDigest, fenceRoute } from '../../resources/functions/drone/agriculture/fence'
import { writeFencePhotos } from '../../resources/functions/drone/agriculture/fence-export'
import { reviewFenceWalk } from '../../resources/functions/drone/agriculture/fence-walk'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'

const read = (name: string) => readFileSync(name, 'utf8')
const route = read('examples/fence/route.json'), dir = 'examples/fence/photos', campaign = join(dir, 'campaign.json')
const time = 1796631300000
const fresh = () => JSON.parse(read(campaign))
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'fence-photos-'))
  for (const trigger of fresh().triggers) {
    const name = trigger.captureId + '.png'
    copyFileSync(join(dir, name), join(root, name))
  }
  return { root, path: join(root, 'campaign.json'), output: join(root, 'patrol') }
}

test('oblique rail photos extract the two-metre loss, independent masked metre and missing section', async () => {
  const { root, output } = setup()
  try {
    const result = await writeFencePhotos(output, route, campaign, time)
    expect(result).toMatchObject({ unknownMm: 9000, flaggedMm: 2000, damageVerified: false, extraction: { images: 7, physicalAlignmentVerified: false } })
    const file = (name: string) => read(join(output, name))
    const evidence = JSON.parse(file('extraction.json')).evidence
    expect(evidence).toHaveLength(7)
    for (const frame of evidence) {
      expect(frame.residuals).toHaveLength(3)
      expect(frame.visible).toBe(frame.captureId === 'today-3' ? 56 : 64)
      expect(frame.registrationMilliPx).toBeGreaterThan(50)
      expect(frame.registrationMilliPx).toBeLessThan(250)
      expect(frame.sha256).toBe(fenceDigest(readFileSync(join(output, 'photos', frame.captureId + '.png'))))
    }
    const { report } = compareFence(route, file('reference.json'), file('current.json'), time)
    expect(report.segments[0]!.spans[1]).toMatchObject({ state: 'loss', start: 24, end: 40, fromMm: 3000, toMm: 5000 })
    expect(report.segments[2]!.spans[1]).toMatchObject({ state: 'masked', fromMm: 2000, toMm: 3000 })
    expect(report.segments[3]!.spans[0]!.state).toBe('missing-current')
    const operator = await reviewGround([
      ...['manifest.json', 'survey.csv', 'report.json'].map(name => new File([file(name)], name)),
      new File([file('blind/locations.geojson')], 'locations.geojson'),
      new File([file('blind/checks.csv')], 'ground-checks.csv'),
    ], result.manifestSha256)
    expect(operator.coverage?.sections.get('span-03')?.intervals).toEqual(['2 to 3 m · Unknown · masked'])
    expect(operator.coverage?.sections.get('span-04')?.intervals).toEqual(['0 to 8 m · Unknown · missing current'])
    expect(operator.totals.comparable).toBe(0)
    const measured = join(root, 'ground-checks.csv'), survey = join(output, 'survey.csv')
    const checks = ['fence-gaps-v1,' + result.surveySha256, 'sample,reference,gapsMm',
      'span-01,present,3000-5000', 'span-02,present,0-25', 'span-03,present,1950-3050', 'span-04,unchecked,', ''].join('\n')
    writeFileSync(measured, checks)
    const walk = await reviewFenceWalk(survey, measured, result.manifestSha256)
    expect(walk.measured).toEqual({ gaps: 3, measuredMm: 3125, lossMm: 2000, stableMm: 125, unknownMm: 1000 })
    expect(walk.gapReview).toEqual({
      minSpanMm: 1000,
      shorter: { fullyFlagged: 0, partlyFlagged: 0, stable: 1, unknown: 0 },
      atLeastMinimum: { fullyFlagged: 1, partlyFlagged: 0, stable: 0, unknown: 1 },
      longestStable: { sample: 'span-02', fromMm: 0, toMm: 25, lengthMm: 25 },
    })
    expect(walk.unflagged).toEqual([
      { sample: 'span-02', fromMm: 0, toMm: 25, state: 'stable' },
      { sample: 'span-03', fromMm: 1950, toMm: 2000, state: 'stable' },
      { sample: 'span-03', fromMm: 2000, toMm: 3000, state: 'masked' },
      { sample: 'span-03', fromMm: 3000, toMm: 3050, state: 'stable' },
    ])
    expect(walk.wholeSpans.misses).toBe(1)
    expect(walk.gaps.find(g => g.sample === 'span-03')).toMatchObject({ lossMm: 0, stableMm: 100, unknownMm: 1000 })
    await expect(reviewFenceWalk(survey, measured, '0'.repeat(64))).rejects.toThrow()
    await expect(reviewFenceWalk(survey, 'examples/fence/ground-checks.csv', result.manifestSha256)).rejects.toThrow()
    const review = JSON.stringify({ surveySha256: result.surveySha256, decisions: [{ segment: 'span-01', decision: 'visit', reviewer: 'scout', reviewedAtMs: time }] })
    expect((await writeFencePhotos(join(root, 'reviewed'), route, campaign, time, review)).decisions).toBe(1)
    await expect(writeFencePhotos(join(root, 'bad'), route, campaign, time, read('examples/fence/review.json'))).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('registration and pixel spacing suppress unsupported apparent changes without bridging gaps', async () => {
  const { root, path, output } = setup()
  try {
    const data = fresh()
    data.toleranceMm = 4
    writeFileSync(path, JSON.stringify(data))
    const result = await writeFencePhotos(output, route, path, time)
    expect(result).toMatchObject({ flaggedMm: 0, unknownMm: 32000 })
    expect(JSON.parse(read(join(output, 'report.json'))).segments[0].spans[0].state).toBe('alignment')
    data.rowPitchMm = 150
    writeFileSync(path, JSON.stringify(data))
    const outside = join(root, 'outside')
    expect((await writeFencePhotos(outside, route, path, time)).unknownMm).toBe(32000)
    expect(JSON.parse(read(join(outside, 'report.json'))).segments[0].spans[0].state).toBe('masked')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('wrong section, stale bindings, reused photo, bad checkpoint and linked or corrupted images reject publication', async () => {
  const { root, path, output } = setup()
  try {
    const reject = async (data: unknown) => {
      writeFileSync(path, JSON.stringify(data))
      await expect(writeFencePhotos(output, route, path, time)).rejects.toThrow()
      expect(existsSync(output)).toBe(false)
    }
    const wrong = fresh()
    wrong.triggers[0].segment = 'span-02'
    await reject(wrong)
    const shifted = fresh()
    shifted.reference.images[0].capturedAtMs++
    await reject(shifted)
    const reused = fresh()
    reused.triggers[2].imageSha256 = reused.triggers[0].imageSha256
    await reject(reused)
    const unpaired = fresh()
    unpaired.current.images.pop()
    await reject(unpaired)
    const checkpoint = fresh()
    checkpoint.reference.images[0].registration.checks[0].x += 1
    await reject(checkpoint)
    const name = join(root, 'prior-1.png')
    writeFileSync(name, readFileSync(join(root, 'today-1.png')))
    await reject(fresh())
    rmSync(name)
    symlinkSync(join(process.cwd(), dir, 'prior-1.png'), name)
    await reject(fresh())
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('sample spacing and offset bound what a clear fence prediction can mean', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-offset-'))
  try {
    for (const [width, offset, gap, prediction, state] of [
      [64, 0, 25, 'clear', 'stable'],
      [64, 62, 25, 'unknown', 'short-loss'],
      [64, 0, 950, 'flagged', 'loss'],
      [64, 93, 950, 'unknown', 'short-loss'],
      [200, 0, 950, 'unknown', 'short-loss'],
      [200, 0, 1000, 'flagged', 'loss'],
      [400, 0, 25, 'unknown', 'alignment'],
    ] as const) {
      const plan = JSON.parse(route)
      plan.segments[0].width = width
      const text = JSON.stringify(plan)
      await generateFencePhotos(root, text, 3000 + offset, 3000 + offset + gap)
      const output = join(root, [width, offset, gap].join('-'))
      await writeFencePhotos(output, text, join(root, 'campaign.json'), time)
      const report = JSON.parse(read(join(output, 'report.json')))
      expect(report.segments[0].prediction).toBe(prediction)
      expect(report.segments[0].spans).toContainEqual(expect.objectContaining({ state }))
      expect(report.segments[2].unknownMm).toBe(1000)
      expect(read(join(output, 'blind/locations.geojson'))).not.toMatch(/minSpanMm|pitchMm|prediction|short-loss/)
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('the agreed walk minimum is bound before capture and keeps unmeasured findings open', async () => {
  const { root, path, output } = setup()
  try {
    const agreed = (reviewGapMm: unknown) => JSON.stringify({ ...JSON.parse(route), reviewGapMm })
    for (const value of [null, 0, -1, 1.2, '100', 8001])
      expect(() => fenceRoute(agreed(value))).toThrow()
    const plan = agreed(100)
    const photos = fresh()
    photos.routeSha256 = fenceDigest(plan)
    writeFileSync(path, JSON.stringify(photos))
    await expect(writeFencePhotos(join(root, 'changed'), agreed(101), path, time)).rejects.toThrow()
    const result = await writeFencePhotos(output, plan, path, time)
    for (const name of ['checks.csv', 'locations.geojson'])
      expect(read(join(output, 'blind', name))).not.toMatch(/reviewGapMm|followUp|fullyFlagged/)
    const checks = join(root, 'ground-checks.csv')
    writeFileSync(checks, ['fence-gaps-v1,' + result.surveySha256, 'sample,reference,gapsMm',
      'span-01,present,0-99|2950-3050|3500-3600|5000-5100', 'span-02,present,',
      'span-03,present,1950-3050', 'span-04,present,0-8000', ''].join('\n'))
    const walk = await reviewFenceWalk(join(output, 'survey.csv'), checks, result.manifestSha256)
    expect(walk.gapReview.grower).toEqual({
      minimumMm: 100, fullyFlagged: 1, partlyFlagged: 1, stable: 1, unknown: 2,
      belowMinimum: 1, unmeasuredPresent: 1, followUp: ['span-01', 'span-02', 'span-03', 'span-04'],
    })
    expect(walk.unflagged.filter(part => part.sample === 'span-01')).toEqual([
      { sample: 'span-01', fromMm: 0, toMm: 99, state: 'stable' },
      { sample: 'span-01', fromMm: 2950, toMm: 3000, state: 'stable' },
      { sample: 'span-01', fromMm: 5000, toMm: 5100, state: 'stable' },
    ])
    expect(walk.unflagged.some(part => part.sample === 'span-02')).toBe(false)
    expect(walk.unflagged.at(-1)).toEqual({ sample: 'span-04', fromMm: 0, toMm: 8000, state: 'missing-current' })
    expect(walk.gapReview.minSpanMm).toBe(1000)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

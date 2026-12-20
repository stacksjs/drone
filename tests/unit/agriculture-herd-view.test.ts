import { expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeHerd, herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { writeHerdReview } from '../../resources/functions/drone/agriculture/herd-export'
import { prepareHerdView } from '../../resources/functions/drone/agriculture/herd-view'

const example = (name: string) => readFile('examples/herd/' + name + '.json', 'utf8')
const [block, patrol, marked, view] = await Promise.all(['block', 'complete', 'marks', 'view'].map(example)) as [string, string, string, string]
const path = 'examples/herd/view.json', now = 1796631300000
const { report } = analyzeHerd(block, patrol, now)

test('blind view binds exactly one north-up image and exports reference pixel centres in UTM millimetres', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herd-view-'))
  try {
    const folder = join(root, 'review')
    const audit = await writeHerdReview(folder, block, patrol, now, undefined, marked, path)
    expect(audit.comparison?.scores).toMatchObject({ matched: 4, falsePositives: 1, missed: 1 })
    const get = (name: string) => readFile(join(folder, name))
    const sheet = JSON.parse((await get('blind/herd-sheet.json')).toString())
    expect(Object.keys(sheet).sort()).toEqual(['height', 'photoSha256', 'profile', 'source', 'viewSha256', 'width'])
    expect(sheet.photoSha256).toBe(herdDigest(await get('blind/view.png')))
    expect(sheet.viewSha256).toBe(herdDigest(view))
    expect(JSON.parse((await get('reference.json')).toString()).points[0]).toEqual({
      pointId: 'mark-1', eastMm: 500003712, northMm: 4099996988,
    })
    const manifest = await get('manifest.json')
    expect(herdDigest(manifest)).toBe(audit.manifestSha256)
    for (const entry of JSON.parse(manifest.toString()).files) expect(herdDigest(await get(entry.path))).toBe(entry.sha256)
    const svg = (await get('comparison.svg')).toString()
    const map = JSON.parse((await get('reference.geojson')).toString())
    expect(map.features[0].properties).toMatchObject({
      comparisonStatus: 'compared', status: 'matched', label: 1, boundMm: 168, toleranceMm: 750,
      distanceMm: Math.hypot(38, 12), minDistanceMm: 0, maxDistanceMm: 208,
      referenceSha256: herdDigest(await get('reference.json')),
    })
    expect(map.features[4].properties).toMatchObject({ status: 'missed', label: null, distanceMm: null, minDistanceMm: null, maxDistanceMm: null })
    expect(svg).toContain('mark-1 / matched / 0 to 208 mm')
    expect(svg).toContain('Thermal group 3 / matched / 0 to 232 mm')
    expect(svg).toContain('Bound 168 mm')
    expect(svg).toContain('4 matched   /   1 mark only   /   1 heat only')
    expect(svg).toContain('data-thermal="5" data-result="false-positive"')
    expect(svg).toContain('data-mark="mark-5" data-result="missed"')
    expect(svg).toContain('cx="741.25" cy="552.5"')
    expect(svg).toContain('M143.6875 580.6875h14M150.6875 573.6875v14')
    expect(svg).toContain('data:image/png;base64,' + (await get('blind/view.png')).toString('base64'))
    expect(svg).not.toMatch(/observer-b|<script|data-mask=/)
    expect((await readdir(join(folder, 'blind'))).sort()).toEqual(['herd-sheet.json', 'view.png'])
    const partial = JSON.stringify({ ...JSON.parse(marked), fullBlock: false })
    const result = await writeHerdReview(join(root, 'partial'), block, patrol, now, undefined, partial, path)
    expect(result.comparison).toMatchObject({ status: 'partial-reference', scores: null })
    const withheld = await readFile(join(root, 'partial/comparison.svg'), 'utf8')
    expect(withheld).toContain('Scores withheld')
    expect(withheld).not.toMatch(/data-result="(missed|matched|false-positive)"/)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('invalid, repeated and unrelated phone marks fail closed', async () => {
  const original = JSON.parse(marked), point = original.marks[0]
  for (const patch of [{ photoSha256: '0'.repeat(64) }, { viewSha256: '0'.repeat(64) }, { independent: false },
    { marks: [point, point] }, { marks: [{ x: 640, y: 0 }] }, { marks: [{ x: 0, y: 400 }] },
    { marks: [{ x: 1.5, y: 0 }] }, { marks: Array(2001).fill(point) }, { count: 5 }])
    await expect(prepareHerdView(report, path, JSON.stringify({ ...original, ...patch }))).rejects.toThrow()
})

test('rejects stale, mislabeled, poorly bounded and damaged reference views before issuance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herd-view-invalid-'))
  try {
    const file = join(root, 'view.json'), image = join(root, 'view.png')
    await writeFile(image, await readFile('examples/herd/view.png'))
    for (const patch of [{ observedAtMs: 0 }, { blockSha256: '0'.repeat(64) }, { visitSha256: '0'.repeat(64) },
      { positionBoundMm: 10 }, { photoSha256: '0'.repeat(64) }]) {
      await writeFile(file, JSON.stringify({ ...JSON.parse(view), ...patch }))
      await expect(prepareHerdView(report, file)).rejects.toThrow()
    }
    await writeFile(file, view)
    await writeFile(image, 'damaged')
    await expect(prepareHerdView(report, file)).rejects.toThrow()
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('masked thermal support stays visible and unscored on the synthetic registered photograph', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herd-gap-'))
  try {
    const occluded = await example('occluded')
    const meta = JSON.stringify({ ...JSON.parse(view), visitSha256: herdDigest(occluded) })
    const marks = JSON.stringify({ ...JSON.parse(marked), viewSha256: herdDigest(meta) })
    await writeFile(join(root, 'view.json'), meta)
    await writeFile(join(root, 'view.png'), await readFile('examples/herd/view.png'))
    const out = join(root, 'checked')
    const audit = await writeHerdReview(out, block, occluded, now, undefined, marks, join(root, 'view.json'))
    expect(audit.comparison).toMatchObject({ status: 'partial-screen', scores: null })
    const svg = await readFile(join(out, 'comparison.svg'), 'utf8')
    expect(svg).toContain('18 unseen cells')
    expect(svg).toContain('data-mask="unseen" d="M23 15h6v1h-6zM23 16h6v1h-6zM23 17h6v1h-6z"')
    expect(svg).toContain('edge-or-occlusion')
    expect(svg).not.toMatch(/data-result="(missed|matched|false-positive)"/)
    const blind = join(root, 'issued')
    await writeHerdReview(blind, block, patrol, now, undefined, undefined, path)
    expect(await readdir(blind)).not.toContain('comparison.svg')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('competing marks withhold all location verdicts from both maps while preserving the private checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herd-competition-'))
  try {
    const input = JSON.parse(marked)
    input.marks.push({ x: 151, y: 120 })
    const folder = join(root, 'review')
    const audit = await writeHerdReview(folder, block, patrol, now, undefined, JSON.stringify(input), path)
    expect(audit.comparison).toMatchObject({ status: 'ambiguous', scores: null })
    const read = (name: string) => readFile(join(folder, name), 'utf8')
    const { comparison } = JSON.parse(await read('report.json'))
    expect(comparison.checks[0].result).toBe('ambiguous')
    expect(comparison.checks[1].result).toBe('matched')
    expect(comparison.missedPoints).toEqual(['mark-5'])
    const { features } = JSON.parse(await read('reference.geojson'))
    expect(features).toHaveLength(6)
    for (const { properties } of features)
      expect(properties).toMatchObject({ comparisonStatus: 'ambiguous', status: 'unscored', label: null, distanceMm: null, minDistanceMm: null, maxDistanceMm: null })
    const svg = await read('comparison.svg')
    expect(svg).toContain('Scores withheld   /   ambiguous')
    expect(svg).not.toMatch(/data-result="(missed|matched|false-positive)"| to \d+ mm/)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

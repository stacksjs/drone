import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
    const partial = JSON.stringify({ ...JSON.parse(marked), fullBlock: false })
    const result = await writeHerdReview(join(root, 'partial'), block, patrol, now, undefined, partial, path)
    expect(result.comparison).toMatchObject({ status: 'partial-reference', scores: null })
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

import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import example from '../../examples/registration/joins.json'
import { registerRgbCampaign, traceRgbPixel, verifyRgbCampaign, verifyRgbJoins } from '../../resources/functions/drone/mapping/registered-rgb'

const route = 'examples/pests/route.json'
const source = 'examples/registration'
const fresh = () => mkdtempSync(join(tmpdir(), 'wide-map-'))

test('wide projection preserves legacy colours, source order and join measurements', async () => {
  const root = fresh()
  try {
    const path = join(root, 'campaign.json'), old = join(root, 'old'), wide = join(root, 'wide')
    for (const visit of example.visits) for (const image of visit.images) {
      const name = image.captureId + '.png'
      copyFileSync(join(source, name), join(root, name))
    }
    writeFileSync(path, JSON.stringify({ ...example, profile: 'plane-registration-v2' }))
    const a = await registerRgbCampaign(route, join(source, 'joins.json'), old)
    const b = await registerRgbCampaign(route, path, wide)
    for (const { visitId } of example.visits) {
      for (const suffix of ['.png', '.tif', '.pgw']) {
        expect(readFileSync(join(wide, visitId + suffix))).toEqual(readFileSync(join(old, visitId + suffix)))
      }
      const bytes = readFileSync(join(old, visitId + '.sources'))
      const words = readFileSync(join(wide, visitId + '.sources16le'))
      expect(words.length).toBe(bytes.length * 2)
      expect(bytes.every((value, i) => value === words.readUInt16LE(i * 2))).toBe(true)
      expect((await verifyRgbJoins(wide, b.manifestSha256, visitId, 20000)).joins)
        .toEqual((await verifyRgbJoins(old, a.manifestSha256, visitId, 20000)).joins)
    }
    const file = join(wide, 'visit-0.sources16le'), bytes = readFileSync(file)
    bytes[1] = 1
    writeFileSync(file, bytes)
    await expect(verifyRgbCampaign(wide, b.manifestSha256)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('wide visits preserve 345 simultaneous views across three visits and reset source numbers', async () => {
  const root = fresh()
  try {
    const path = join(root, 'campaign.json'), maps = join(root, 'maps')
    const visits = example.visits.map((first, visit) => {
      const triggers = [], images = []
      for (let i = 0; i < 345; i++) {
        const slot = i === 344 ? 1 : 0
        const ids = { captureId: 'test-' + visit + '-' + i, triggerId: 'event-' + visit + '-' + i, capturedAtMs: first.triggers[0]!.capturedAtMs + i }
        copyFileSync(join(source, first.images[slot]!.captureId + '.png'), join(root, ids.captureId + '.png'))
        images.push({ ...first.images[slot]!, ...ids })
        triggers.push({ ...first.triggers[slot]!, ...ids })
      }
      return { ...first, images, triggers }
    })
    writeFileSync(path, JSON.stringify({ ...example, visits }))
    await expect(registerRgbCampaign(route, path, maps)).rejects.toThrow()
    writeFileSync(path, JSON.stringify({ ...example, profile: 'plane-registration-v2', visits }))
    const { manifestSha256, images } = await registerRgbCampaign(route, path, maps)
    expect(images).toBe(1035)
    const trace = (x: number) => traceRgbPixel(maps, manifestSha256, visits[2]!.visitId, x, 10)
    expect((await trace(17)).point.views).toBe(345)
    expect((await trace(30)).point.photo?.captureId).toBe('test-2-344')
    expect(readFileSync(join(maps, 'visit-2.sources16le')).readUInt16LE(2 * (360 + 30))).toBe(345)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

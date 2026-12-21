import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeVisit } from '../../scripts/qualify-visit-archive'
import { archiveVisit, verifyVisit } from '../../resources/functions/drone/mapping/visit-archive'
import { archiveVisitPlan, markerVisitPlan } from '../../resources/functions/drone/mapping/marker-visit'
import { verifyFullStill } from '../../resources/functions/drone/mapping/full-still'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'

test('source-only visits do not assert marker expectations', () => {
  const frame = { directory: 'first', manifestSha256: pestHash('one') }
  const plan = (frames: unknown[]) => JSON.stringify({ profile: 'imx500-visit-v1', frames })
  const text = plan([frame])
  expect(archiveVisitPlan(text, pestHash(text))).toEqual([frame])
  expect(() => markerVisitPlan(text, pestHash(text))).toThrow()
  for (const bad of [plan([frame, frame]), plan([{ ...frame, expected: [] }]), plan([{ ...frame, directory: '../other' }])])
    expect(() => archiveVisitPlan(bad, pestHash(bad))).toThrow()
})

test('a pinned visit survives source removal and rejects altered photos, records, aliases and incomplete copies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'still-transfer-'))
  try {
    const source = join(root, 'source'), saved = join(root, 'saved')
    const { frames, path, digest } = await makeVisit(source, 2)
    await expect(archiveVisit(path, '0'.repeat(64), saved)).rejects.toThrow()
    expect(existsSync(saved)).toBe(false)
    const input = join(source, 'photo-1/capture.json')
    const original = readFileSync(input)
    writeFileSync(input, readFileSync(join(source, 'photo-0/capture.json')))
    await expect(archiveVisit(path, digest, saved)).rejects.toThrow()
    expect(existsSync(saved)).toBe(false)
    writeFileSync(input, original)
    const receipt = await archiveVisit(path, digest, saved)
    expect(receipt).toMatchObject({ count: 2, correctionReplayed: false, registrationAllowed: false, planSha256: digest })
    await expect(archiveVisit(path, digest, saved)).rejects.toThrow()
    rmSync(source, { recursive: true })
    const verify = () => verifyVisit(saved, receipt.manifestSha256)
    expect(await verify()).toMatchObject({ count: 2, sourceBytes: receipt.sourceBytes })
    const last = await verifyFullStill(saved, frames[1]!)
    expect(last.metadata.requestId).toBe('scene-1:1')
    expect(2 * last.metadata.sourceBytes).toBe(receipt.sourceBytes)
    await expect(verifyVisit(saved, digest)).rejects.toThrow()
    for (const name of ['plan.json', 'manifest.json', 'photo-1/capture.jpg', 'photo-1/capture.json',
      'photo-1/corrected/manifest.json', 'photo-1/corrected/image.png', 'photo-1/corrected/calibration.json']) {
      const file = join(saved, name), before = readFileSync(file), after = Buffer.from(before)
      after[after.length >> 1] = after[after.length >> 1]! ^ 1
      writeFileSync(file, after)
      await expect(verify()).rejects.toThrow()
      writeFileSync(file, before)
    }
    const extra = join(saved, 'photo-0/corrected/image.pgw')
    writeFileSync(extra, 'unknown')
    await expect(verify()).rejects.toThrow()
    unlinkSync(extra)
    const file = join(saved, 'photo-1/capture.jpg')
    unlinkSync(file)
    await expect(verify()).rejects.toThrow()
    symlinkSync(join(saved, 'photo-0/capture.jpg'), file)
    await expect(verify()).rejects.toThrow()
    unlinkSync(file)
    writeFileSync(file, readFileSync(join(saved, 'photo-0/capture.jpg')))
    expect((await verify()).manifestSha256).toBe(pestHash(readFileSync(receipt.manifest)))
    renameSync(receipt.manifest, join(saved, 'manifest.pending.json'))
    await expect(verify()).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

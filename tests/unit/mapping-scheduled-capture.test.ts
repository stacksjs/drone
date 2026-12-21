import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeVisit } from '../../scripts/qualify-visit-archive'
import { fullStillFixture } from '../../scripts/qualify-full-still'
import { checkCaptures, verifyScheduledVisit } from '../../resources/functions/drone/mapping/check-captures'
import { captureSlot, prepareCaptures } from '../../resources/functions/drone/mapping/scheduled-capture'
import type { CameraPayloadAdapter } from '../../resources/functions/drone/payloads/types'
import { requestPattern } from '../../resources/functions/drone/mapping/field-log'

test('a scheduled camera session stays tied to one visit after transfer and two callers cannot take the same slot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'slot-'))
  try {
    const source = join(root, 'source'), lens = join(root, 'lens.json')
    await makeVisit(source, 1)
    const jpeg = readFileSync(join(source, 'photo-0/capture.jpg'))
    writeFileSync(lens, JSON.stringify(fullStillFixture()))
    const visit = join(root, 'visit'), schedule = join(visit, 'schedule.json')
    const first = await prepareCaptures(lens, '16', '1', visit)
    const next = await prepareCaptures(lens, '16', '1', join(root, 'next'))
    expect(first.scheduleSha256).not.toBe(next.scheduleSha256)
    let connections = 0, triggers = 0, closed = 0
    const camera = async (options?: { sessionId?: string }): Promise<CameraPayloadAdapter> => {
      connections++
      return {
        describe: () => ({ version: 1, driver: 'pi-ai-camera', evidence: 'hardware', deviceId: 'fixture-0', sessionId: options!.sessionId!,
          bootId: 'test', width: 4056, height: 3040, maxImageBytes: 8388608, sensorTimingCalibrated: false,
          cameraExtrinsicsCalibrated: false, physicalFlightEnabled: false }),
        capture: async command => {
          triggers++
          return { ...command, deviceId: 'fixture-0', evidence: 'hardware', capturedAtMs: command.issuedAtMs,
            acknowledgedAtMs: command.issuedAtMs, clockUncertaintyMs: 0, timestampReference: 'sensor-first-row',
            sensorTimingCalibrated: false, exposureTimeUs: 500, width: 4056, height: 3040, jpeg }
        },
        close() { closed++ },
      }
    }
    const collect = (slot = '1') => captureSlot(schedule, first.scheduleSha256, '16', slot, undefined, camera)
    await expect(collect('2')).rejects.toThrow()
    await expect(captureSlot(schedule, next.scheduleSha256, '16', '1', undefined, camera)).rejects.toThrow()
    expect(connections).toBe(0)
    const results = await Promise.allSettled([collect(), collect()])
    const ok = results.filter(r => r.status === 'fulfilled')
    expect(ok.length).toBe(1)
    expect(requestPattern.test(ok[0]!.value.requestId)).toBe(true)
    expect([connections, triggers, closed]).toEqual([1, 1, 1])
    await expect(collect()).rejects.toThrow()
    expect(connections).toBe(1)
    const archive = join(root, 'archive')
    const result = await checkCaptures(schedule, first.scheduleSha256, archive)
    expect(result).toMatchObject({ complete: true, verified: 1, scheduledSessions: true })
    const original = join(root, 'original.json')
    writeFileSync(original, readFileSync(schedule))
    const secondPath = join(next.directory, 'schedule.json')
    writeFileSync(schedule, readFileSync(secondPath))
    const rejected = await checkCaptures(schedule, next.scheduleSha256, join(root, 'bad'))
    expect(rejected.problems).toEqual([{ flight: 16, slot: 1, directory: 'flight-16-slot-1', status: 'wrong-slot' }])
    expect(existsSync(join(root, 'bad'))).toBe(false)
    const digest = result.archive!.manifestSha256
    await expect(verifyScheduledVisit(archive, digest, secondPath, next.scheduleSha256)).rejects.toThrow()
    rmSync(visit, { recursive: true })
    expect((await verifyScheduledVisit(archive, digest, original, first.scheduleSha256)).scheduledSessions).toBe(true)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

test('a failed camera start reserves the attempt, while invalid input never opens the camera', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uncertain-slot-'))
  try {
    const lens = join(root, 'lens.json'), visit = join(root, 'visit'), path = join(visit, 'schedule.json')
    writeFileSync(lens, JSON.stringify(fullStillFixture()))
    for (const counts of ['1,', '0', '01', '640,1', '1.0', '1,,2'])
      await expect(prepareCaptures(lens, '1', counts, visit)).rejects.toThrow()
    await expect(prepareCaptures(lens, '640', '1,1', visit)).rejects.toThrow()
    expect(existsSync(visit)).toBe(false)
    const receipt = await prepareCaptures(lens, '15', '20,20', visit)
    expect(receipt.expected).toBe(40)
    let opened = 0
    const collect = () => captureSlot(path, receipt.scheduleSha256, '16', '20', undefined, async () => {
      opened++
      throw new Error('Camera unavailable')
    })
    const installed = join(visit, 'lens.json')
    writeFileSync(installed, readFileSync(lens, 'utf8') + ' ')
    await expect(collect()).rejects.toThrow('Unexpected lens')
    expect(opened).toBe(0)
    writeFileSync(installed, readFileSync(lens))
    await expect(collect()).rejects.toThrow('Camera unavailable')
    await expect(collect()).rejects.toThrow('EEXIST')
    expect(opened).toBe(1)
    const report = await checkCaptures(path, receipt.scheduleSha256)
    expect(report.problems).toHaveLength(40)
    expect(report.problems.at(-1)).toMatchObject({ flight: 16, slot: 20, status: 'uncertain' })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

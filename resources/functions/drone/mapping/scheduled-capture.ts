import { randomUUID } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { captureSingleStill } from '../payloads/artifact'
import { payloadJson } from '../payloads/bench'
import { createPayloadCaptureSession } from '../payloads/capture'
import { openPiAiCameraPayload } from '../payloads/pi-camera'
import { createPayloadPoseTimeline } from '../payloads/pose'
import { prepareStillCorrection } from '../payloads/rectify'
import { captureSchedule, slotPrefix } from './check-captures'

function positive(value: string) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 640)
    throw new RangeError('Expected an integer from 1 to 640')
  return Number(value)
}

const readLens = (path: string) => readMissionFile(path, { preserveBom: true, maxBytes: 512 * 1024 })

export async function prepareCaptures(lens: string, first: string, counts: string, destination: string) {
  const start = positive(first)
  if (typeof counts !== 'string' || counts.length > 2559) throw new TypeError('Invalid capture counts')
  let total = 0
  const flights = counts.split(',').map((count, index) => {
    const flight = start + index
    total += positive(count)
    if (flight > 640 || total > 640) throw new RangeError('Capture schedule exceeds limits')
    return { flight, directories: Array.from({ length: Number(count) }, (_, i) => 'flight-' + flight + '-slot-' + (i + 1)) }
  })
  const text = await readLens(lens)
  prepareStillCorrection(text, true)
  const calibrationSha256 = pestHash(text), visitId = randomUUID()
  const schedule = JSON.stringify({ profile: 'imx500-schedule-v2', visitId, calibrationSha256, flights }) + '\n'
  const scheduleSha256 = pestHash(schedule)
  captureSchedule(schedule, scheduleSha256)
  const receipt = { kind: 'imx500-preparation-v1', visitId, scheduleSha256, calibrationSha256, expected: total, physicalFlightEnabled: false }
  const files = await writeCompletedArtifact(destination, [
    { path: 'schedule.json', contents: schedule }, { path: 'lens.json', contents: text },
  ], JSON.stringify(receipt) + '\n')
  return { ...receipt, ...files }
}

export async function captureSlot(path: string, digest: string, flight: string, slot: string, project?: string,
  connect = openPiAiCameraPayload) {
  const root = dirname(resolve(path))
  const plan = captureSchedule(await readMissionFile(path, { maxBytes: 1024 * 1024, preserveBom: true }), digest)
  const number = positive(flight), index = positive(slot)
  const entry = plan.slots.find(row => row.flight === number && row.slot === index)
  if (!plan.bound || !entry) throw new TypeError('Expected a scheduled slot in a prepared visit')
  const lens = await readLens(join(root, 'lens.json'))
  if (pestHash(lens) !== plan.calibrationSha256) throw new TypeError('Unexpected lens file')
  const correction = prepareStillCorrection(lens, true)
  const target = join(root, entry.directory)
  const existing = await lstat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (existing) throw new Error('Capture directory exists')
  // Reserve before starting the camera. Retain an empty or interrupted
  // receipt on failure. No automatic retry after an uncertain trigger.
  const receipt = await open(target + '.receipt.json', 'wx', 0o600)
  try {
    const parent = await open(root, 'r')
    try { await parent.sync() }
    finally { await parent.close() }
    const sessionId = slotPrefix(digest, entry.directory) + randomUUID()
    const adapter = await connect({ project, sessionId, fullResolution: true })
    const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
    if (session.describe().sessionId !== sessionId) {
      session.close()
      throw new Error('Unexpected camera session')
    }
    const files = await captureSingleStill(session, target, correction)
    await receipt.writeFile(payloadJson(files) + '\n')
    await receipt.sync()
    return { ...entry, scheduleSha256: digest, requestId: files.corrected!.requestId,
      manifestSha256: files.corrected!.manifestSha256, physicalFlightEnabled: false }
  }
  finally { await receipt.close() }
}

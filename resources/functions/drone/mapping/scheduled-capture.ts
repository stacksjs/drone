import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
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
import { fullStillLens } from './full-still'
import { captureSchedule, readCaptureSchedule, slotPrefix } from './check-captures'

function positive(value: string) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > 640)
    throw new RangeError('Expected an integer from 1 to 640')
  return Number(value)
}

const readLens = (path: string) => readMissionFile(path, { preserveBom: true, maxBytes: 512 * 1024 })

export async function prepareCaptures(lens: string, first: string, counts: string, destination: string) {
  if (typeof counts !== 'string' || counts.length > 2559) throw new TypeError('Invalid capture counts')
  return publishCaptureSchedule(await readLens(lens), positive(first), counts.split(',').map(positive), destination)
}

export function slotDirectory(flight: number, slot: number) {
  return 'flight-' + flight + '-slot-' + slot
}

export async function publishCaptureSchedule(text: string, start: number, counts: number[], destination: string, survey?: string) {
  let total = 0
  const flights = counts.map((count, index) => {
    const flight = start + index
    total += count
    if (!Number.isSafeInteger(count) || count < 1 || flight > 640 || total > 640) throw new RangeError('Capture schedule exceeds limits')
    return { flight, directories: Array.from({ length: count }, (_, i) => slotDirectory(flight, i + 1)) }
  })
  prepareStillCorrection(text, true)
  const calibrationSha256 = pestHash(text), visitId = randomUUID()
  const link = survey === undefined ? {} : { surveySha256: pestHash(survey) }
  const profile = survey === undefined ? 'imx500-schedule-v2' : 'imx500-schedule-v3'
  const schedule = JSON.stringify({ profile, visitId, calibrationSha256, flights, ...link }) + '\n'
  const scheduleSha256 = pestHash(schedule)
  captureSchedule(schedule, scheduleSha256)
  const receipt = { kind: 'imx500-preparation-v1', visitId, scheduleSha256, calibrationSha256, expected: total, physicalFlightEnabled: false, ...link }
  const files = await writeCompletedArtifact(destination, [
    ...(survey === undefined ? [] : [{ path: 'survey.geojson', contents: survey }]),
    { path: 'schedule.json', contents: schedule }, { path: 'lens.json', contents: text },
  ], JSON.stringify(receipt) + '\n')
  return { ...receipt, ...files }
}

export async function captureSlot(path: string, digest: string, flight: string, slot: string, project?: string,
  connect = openPiAiCameraPayload, lensFor = fullStillLens()) {
  const root = dirname(resolve(path))
  const plan = await readCaptureSchedule(path, digest)
  const number = positive(flight), index = positive(slot)
  const entry = plan.slots.find(row => row.flight === number && row.slot === index)
  if (!plan.bound || !entry) throw new TypeError('Expected a scheduled slot in a prepared visit')
  const lens = await readLens(join(root, 'lens.json'))
  if (pestHash(lens) !== plan.calibrationSha256) throw new TypeError('Unexpected lens file')
  const correction = lensFor(lens)
  if (correction.text !== lens) throw new Error('Calibration changed between slots')
  const target = join(root, entry.directory)
  const existing = await lstat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (existing) throw new Error('Capture directory exists')
  // Reserve before starting the camera. Retain an empty or interrupted
  // receipt on failure. No automatic retry after an uncertain trigger.
  if (!(await lstat(root)).isDirectory()) throw new Error('Capture root must be a directory')
  const receipt = await open(target + '.receipt.json', 'wx', 0o600)
  try {
    const parent = await open(root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | constants.O_NOFOLLOW)
    try { await parent.sync() }
    finally { await parent.close() }
    const sessionId = slotPrefix(digest, entry.directory) + randomUUID()
    const adapter = await connect({ project, sessionId, fullResolution: true })
    const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
    if (session.describe().sessionId !== sessionId) {
      session.close()
      throw new Error('Unexpected camera session')
    }
    const { files, timing } = await captureSingleStill(session, target, correction)
    await receipt.writeFile(payloadJson(files) + '\n')
    await receipt.sync()
    return { ...entry, timing, scheduleSha256: digest, requestId: files.corrected!.requestId,
      manifestSha256: files.corrected!.manifestSha256, physicalFlightEnabled: false }
  }
  finally { await receipt.close() }
}

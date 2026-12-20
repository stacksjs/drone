/**
 * Seeded camera command link: a camera with its own drifting clock behind a lossy, jittery link.
 *
 * The camera starts its clock `offsetUs` ahead of the vehicle's and runs `driftPpm` fast. Each
 * message takes a uniform one-way delay and is lost with `lossProbability`, in both directions. The
 * camera executes the first copy of each command and answers every copy with that copy's result:
 * its camera clock and, for a still, the capture timecode.
 */
import type { CameraCommandKind, TimecodeRate } from '../../../resources/functions/drone/cinema/camera-commands'
import { createCameraCommandLink, frameToTimecode, timecodeFps } from '../../../resources/functions/drone/cinema/camera-commands'
import { seededNormal } from '../estimation/inertial-monte-carlo'

export const cameraLinkScenario = {
  offsetUs: 123_456,
  driftPpm: 40,
  delayMs: [8, 60] as [number, number],
  lossProbability: 0.2,
  rate: '29.97df' as TimecodeRate,
  shotS: 20,
  stillEveryS: 2,
  syncEveryMs: 500,
}

export function runCameraLink(seed = 5, scenario = cameraLinkScenario) {
  const normal = seededNormal(seed), uniform = () => { const u = 0.5 + 0.5 * Math.tanh(normal()); return Math.min(1, Math.max(0, u)) }
  const link = createCameraCommandLink()
  const cameraClockUs = (vehicleMs: number) => Math.round(scenario.offsetUs + vehicleMs * 1000 * (1 + scenario.driftPpm * 1e-6))
  // Messages in flight: [deliverAtMs, handler].
  let flight: { atMs: number, run: (nowMs: number) => void }[] = []
  const transmit = (nowMs: number, run: (atMs: number) => void) => {
    if (uniform() < scenario.lossProbability) return
    flight.push({ atMs: nowMs + scenario.delayMs[0] + (scenario.delayMs[1] - scenario.delayMs[0]) * uniform(), run })
  }
  const answers = new Map<number, { cameraClockUs: number, captureTimecode?: string }>(), captures: { sequence: number, trueVehicleMs: number, timecode: string }[] = []
  let recordingStartUs: number | null = null
  const cameraReceives = (sequence: number, kind: CameraCommandKind) => (atMs: number) => {
    let answer = answers.get(sequence)
    if (!answer) {
      const clockUs = cameraClockUs(atMs)
      answer = { cameraClockUs: clockUs }
      if (kind === 'start-recording') recordingStartUs = clockUs
      if (kind === 'trigger-still' && recordingStartUs !== null) {
        answer.captureTimecode = frameToTimecode(Math.floor((clockUs - recordingStartUs) / 1e6 * timecodeFps(scenario.rate)), scenario.rate)
        captures.push({ sequence, trueVehicleMs: atMs, timecode: answer.captureTimecode })
      }
      answers.set(sequence, answer)
    }
    const reply = answer
    // Every copy gets the first copy's result; the link drops duplicate acknowledgements.
    transmit(atMs, nowMs => link.acknowledge({ sequence, ...reply }, nowMs))
  }
  const send = (kind: CameraCommandKind, nowMs: number) => { const r = link.send(kind, nowMs); transmit(nowMs, cameraReceives(r.sequence, kind)) }
  const endMs = scenario.shotS * 1000 + 2000
  for (let nowMs = 0; nowMs <= endMs; nowMs++) {
    const due = flight.filter(m => m.atMs <= nowMs)
    flight = flight.filter(m => m.atMs > nowMs)
    for (const m of due.sort((a, b) => a.atMs - b.atMs)) m.run(nowMs)
    for (const r of link.tick(nowMs)) transmit(nowMs, cameraReceives(r.sequence, r.kind))
    if (nowMs === 0) send('start-recording', nowMs)
    if (nowMs % scenario.syncEveryMs === 0) send('time-sync', nowMs)
    if (nowMs > 0 && nowMs <= scenario.shotS * 1000 && nowMs % (scenario.stillEveryS * 1000) === 0) send('trigger-still', nowMs)
    if (nowMs === scenario.shotS * 1000) send('stop-recording', nowMs)
  }
  const records = link.records()
  const mapped = captures.map((capture) => {
    const record = records.find(r => r.sequence === capture.sequence)!
    const vehicle = record.cameraClockUs === null ? null : link.vehicleTimeOf(record.cameraClockUs)
    return { ...capture, acknowledged: record.state === 'acknowledged', attempts: record.attempts.length, mappedMs: vehicle?.vehicleMs ?? null, uncertaintyMs: vehicle?.uncertaintyMs ?? null, errorMs: vehicle ? vehicle.vehicleMs - capture.trueVehicleMs : null }
  })
  return { records, captures: mapped, clock: link.clockMap(), rejected: link.rejected() }
}

if (import.meta.main) {
  const run = runCameraLink()
  const byState = (kind: string) => run.records.filter(r => r.kind === kind).map(r => r.state)
  console.log(JSON.stringify({ clock: run.clock, rejected: run.rejected, stills: byState('trigger-still'), start: byState('start-recording'), stop: byState('stop-recording') }))
  for (const c of run.captures) console.log(c.timecode, c.attempts, c.errorMs?.toFixed(2), c.uncertaintyMs?.toFixed(2))
}

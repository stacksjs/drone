import assert from 'node:assert/strict'
import type { Telemetry } from '../types'
import { partitionSurvey } from '../mapping/sorties'
import { syntheticFarmPlan } from './synthetic-survey'
import { defaultLimits } from '../safety'

interface Flight {
  firmware: string
  offset: number
  limit: number
  part: ReturnType<typeof partitionSurvey>['flights'][number]
  trace: [number, number, number, number, number, number, boolean, string][]
  reports: [number, number][]
  min: number
  end: Telemetry
  finished: boolean
  cadence: { cadence: { elapsedMs: number } & Record<'heartbeat' | 'localPosition' | 'systemStatus', { frames: number, maxGapMs: number }>, withinFreshnessBudget: boolean }
}

/** Replay the fixed Linux SIH campaign. Position support is independent of mission completion. */
export function replayPx4Survey(flights: Flight[]) {
  const plan = syntheticFarmPlan().survey
  const parts = partitionSurvey(plan).flights
  assert(Array.isArray(flights) && flights.length === parts.length)
  const reserve = plan.config.power.reservePercent
  const legs = parts.map((part, index) => {
    const flight = flights[index]!
    const { offset, limit, trace, reports, end, min } = flight
    assert.equal(flight.firmware, '2a7740dfae31e0d5b2be22ec8d38cd62d3a9de2fbe62a953926c9acd66e9cd0a')
    assert.equal(flight.finished, true)
    assert.equal(offset, plan.lanes.findIndex(l => l.id === part.firstLane))
    assert.equal(limit, plan.lanes.findIndex(l => l.id === part.lastLane) + 1)
    assert.deepEqual(flight.part, part)
    assert.equal(end.armed, false)
    assert.equal(end.mode, 'auto')
    assert.equal(end.positionHealthy, true)
    assert([end.position.north, end.position.east, end.position.down].every(Number.isFinite))
    assert(Number.isInteger(end.batteryPercent))
    assert(Math.hypot(end.position.north, end.position.east) < 1 && Math.abs(end.position.down) < 1)
    assert(Number.isInteger(min) && min >= reserve && min <= end.batteryPercent && end.batteryPercent <= 100)
    const { cadence } = flight.cadence
    assert.equal(flight.cadence.withinFreshnessBudget, true)
    assert(Number.isFinite(cadence.elapsedMs) && cadence.elapsedMs > 0 && cadence.elapsedMs <= 3400000)
    for (const s of [cadence.heartbeat, cadence.localPosition, cadence.systemStatus])
      assert(Number.isSafeInteger(s.frames) && s.frames > 1 && Number.isFinite(s.maxGapMs) && s.maxGapMs > 0 && s.maxGapMs <= defaultLimits.maxTelemetryAgeMs)

    assert(Array.isArray(trace) && trace.length > 1 && trace.length <= 16000)
    let frame = -1, ms = -1, returned = false
    assert.equal(trace[0]![7], 'mission')
    for (const row of trace) {
      assert(Array.isArray(row) && row.length === 8)
      const [id, time, north, east, down, battery, armed, mode] = row
      // JSON null coerces to zero in arithmetic, which would put a missing east coordinate on lane 5.
      assert([time, north, east, down].every(Number.isFinite), 'Invalid PX4 position sample')
      assert(Number.isSafeInteger(id) && id === frame + 1 && id <= cadence.localPosition.frames)
      assert(time >= 0 && time > ms && time - Math.max(ms, 0) <= defaultLimits.maxTelemetryAgeMs)
      assert(Math.hypot(north, east) < 30 && Math.abs(down) < 16)
      assert(Number.isInteger(battery) && battery >= min && battery <= 100)
      assert(armed === true || (armed === false && row === trace.at(-1)))
      if (mode === 'rtl') returned = true
      assert(mode === 'rtl' || mode === 'land' || mode === 'auto' || (mode === 'mission' && !returned))
      frame = id
      ms = time
    }
    assert.equal(frame, cadence.localPosition.frames)
    // Disarming can update mode and charge after the final position packet.
    assert.deepEqual(trace.at(-1)!.slice(2, 5), [end.position.north, end.position.east, end.position.down])
    assert(returned && ms <= cadence.elapsedMs && cadence.elapsedMs - ms <= defaultLimits.maxTelemetryAgeMs)
    assert(Array.isArray(reports) && reports.length > 1 && reports.length <= 700)
    let last = -1, when = -1
    const edges: number[] = []
    for (const report of reports) {
      assert(Array.isArray(report) && report.length === 2)
      const [time, seq] = report
      assert(Number.isFinite(time) && time >= 0 && time > when && time <= ms && time - when < 7000)
      assert(Number.isSafeInteger(seq) && (seq === last || seq === last + 1))
      if (seq !== last) edges.push(seq % 2 === 0 ? when : time)
      last = seq
      when = time
    }
    assert.equal(reports[0]![1], -1)
    assert.equal(last, (limit - offset) * 2 - 1)
    assert(trace.find(row => row[7] === 'rtl')![1] >= when)
    const lanes = plan.lanes.slice(offset, limit).map((lane, i) => {
      const [n, e, d] = lane.fromM
      const dn = (lane.toM[0] - n) / lane.lengthM, de = (lane.toM[1] - e) / lane.lengthM
      const bins = new Set<number>()
      for (const [id, t, north, east, down, , armed, mode] of trace) {
        if (!id || !armed || mode !== 'mission' || t < edges[i * 2]! || t > edges[i * 2 + 1]!) continue
        const along = Math.floor((north - n) * dn + (east - e) * de)
        if (along >= 0 && along < lane.lengthM && Math.abs(down - d) < 1 && Math.abs((east - e) * dn - (north - n) * de) < 1)
          bins.add(along)
      }
      const missing = Array.from({ length: lane.lengthM }, (_, m) => m).filter(m => !bins.has(m))
      return { id: lane.id, supportedMetres: bins.size, missing }
    })
    return { lanes, minimumBatteryPercent: min, endpoints: edges.length }
  })
  const supportedMetres = legs.flatMap(l => l.lanes).reduce((sum, l) => sum + l.supportedMetres, 0)
  const plannedMetres = plan.lanes.reduce((sum, l) => sum + l.lengthM, 0)
  return { legs, supportedMetres, plannedMetres, photosCaptured: 0, hardwareVerified: false }
}

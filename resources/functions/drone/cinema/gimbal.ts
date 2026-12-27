import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { CinemaEncoder, CinemaMotion, CinemaPlantRow } from './types'
import type { CinemaCountedEncoder, CinemaEncoderCountTick } from './counted-encoder'
import { measureCountedCinemaEncoder } from './counted-encoder'
import { types as nodeTypes } from 'node:util'
import { multiplyQuaternion, normalizeQuaternion, quaternionEuler } from '../estimation/frames'

export const neutralOptical: Quaternion = [0.5, 0.5, 0.5, 0.5]
const travel = [20, 45, 45].map(n => n * Math.PI / 180)
const copy = (v: SensorVector): SensorVector => [...v]
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n))
export function withinCinemaTravel(v: SensorVector): boolean {
  return v.every((n, i) => Number.isFinite(n) && Math.abs(n) <= travel[i]!)
}
function axisQuaternion(axis: number, angle: number): Quaternion { const q: Quaternion = [Math.cos(angle / 2), 0, 0, 0]; q[axis + 1] = Math.sin(angle / 2); return q }
export function cinemaJointQuaternion(joints: SensorVector): Quaternion { return normalizeQuaternion(multiplyQuaternion(multiplyQuaternion(axisQuaternion(2, joints[2]), axisQuaternion(1, joints[1])), axisQuaternion(0, joints[0]))) }
export function cinemaOffset(atMs: number): number {
  const smooth = (u: number) => 35 * u ** 4 - 84 * u ** 5 + 70 * u ** 6 - 20 * u ** 7
  const fraction = atMs <= 0 ? 0 : atMs <= 3000 ? smooth(atMs / 3000) : atMs < 6000 ? 1 - smooth((atMs - 3000) / 3000) : 0
  return 8 * Math.PI / 180 * fraction
}
export function cinemaGoal(position: SensorVector, body: Quaternion, target: SensorVector, offset: number): SensorVector | null {
  if (!Array.isArray(position) || position.length !== 3 || !Array.isArray(target) || target.length !== 3 || !Array.isArray(body) || body.length !== 4 || !Number.isFinite(offset) || !position.every(Number.isFinite) || !target.every(Number.isFinite) || !body.every(Number.isFinite)) return null
  const d: SensorVector = [target[0] - position[0], target[1] - position[1], target[2] - position[2]]
  const distance = Math.hypot(d[0], d[1], d[2]), horizontal = Math.hypot(d[0], d[1])
  if (!d.every(Number.isFinite) || distance < 1 || distance > 10 || horizontal < 1 || Math.abs(Math.hypot(body[0], body[1], body[2], body[3]) - 1) > 1e-6) return null
  const look = multiplyQuaternion(multiplyQuaternion(axisQuaternion(2, Math.atan2(d[1], d[0])), axisQuaternion(1, -Math.atan2(d[2], horizontal))), neutralOptical)
  const desired = multiplyQuaternion(axisQuaternion(2, offset), look)
  const inverseBody: Quaternion = [body[0], -body[1], -body[2], -body[3]]
  const inverseNeutral: Quaternion = [0.5, -0.5, -0.5, -0.5]
  const relative = normalizeQuaternion(multiplyQuaternion(multiplyQuaternion(inverseBody, desired), inverseNeutral))
  const angles = quaternionEuler(relative)
  return angles.every(Number.isFinite) && Math.abs(Math.cos(angles[1])) > 1e-6 ? angles : null
}
function substep(old: CinemaPlantRow, requested: SensorVector, requestedAtMs: number): CinemaPlantRow {
  const applied = old.appliedTorqueNm.map((n, i) => n + clamp(requested[i]! - n, 0.02 * 0.004)) as SensorVector
  const acceleration = applied.map((n, i) => (n - 0.01 * old.velocityRadS[i]!) / 0.01) as SensorVector
  const velocity = old.velocityRadS.map((n, i) => n + 0.004 * acceleration[i]!) as SensorVector
  const position = old.positionRad.map((n, i) => n + 0.004 * velocity[i]!) as SensorVector
  if (!position.every(n => Number.isFinite(n) && Math.abs(n) <= 8)) throw new RangeError('cinema-unqualified-result')
  return { atMs: old.atMs + 4, requestedAtMs, requestedTorqueNm: copy(requested), appliedTorqueNm: applied, positionRad: position, velocityRadS: velocity, accelerationRadS2: acceleration }
}
export interface CinemaCountedGimbal {
  readonly rows: CinemaPlantRow[]
  current(): CinemaPlantRow
  render(nowMs: number): CinemaCountedEncoder
  command(goal: SensorVector, nowMs: number): void
  retire(nowMs: number): void
  tail(): CinemaPlantRow[]
}
interface LegacyCinemaGimbal {
  rows: CinemaPlantRow[]
  current(): CinemaPlantRow
  render(nowMs: number): CinemaEncoder
  command(goal: SensorVector, measured: CinemaEncoder, nowMs: number): void
  retire(nowMs: number): void
  tail(): CinemaPlantRow[]
}
const gimbalEncoder = new TextEncoder()
function unavailable(): never { throw new RangeError('cinema-unqualified-result') }
function countedGoal(input: unknown): SensorVector {
  if (nodeTypes.isProxy(input) || !Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) return unavailable()
  const d = Object.getOwnPropertyDescriptors(input)
  if (Object.getOwnPropertyDescriptor(input, 'length')?.value !== 3 || Reflect.ownKeys(input).length !== 4) return unavailable()
  function at(i: number): number { const v = d[String(i)]; if (!v?.enumerable || !Object.hasOwn(v, 'value') || typeof v.value !== 'number' || !Number.isFinite(v.value) || Math.abs(v.value) > travel[i]!) return unavailable(); return v.value }
  return [at(0), at(1), at(2)]
}
function createGimbal(kind: 'legacy'): LegacyCinemaGimbal
function createGimbal(kind: 'counted'): CinemaCountedGimbal
// Pickier's overload analysis misses the discriminant reads in the implementation.
// eslint-disable-next-line pickier/no-unused-vars
function createGimbal(kind: 'legacy' | 'counted'): LegacyCinemaGimbal | CinemaCountedGimbal {
  const rows: CinemaPlantRow[] = [{ atMs: 0, requestedAtMs: 0, requestedTorqueNm: [0, 0, 0], appliedTorqueNm: [0, 0, 0], positionRad: [0, 0, 0], velocityRadS: [0, 0, 0], accelerationRadS2: [0, 0, 0] }]
  let requested: SensorVector = [0, 0, 0], requestedAtMs = 0, lastRender: number | null = null, previousEncoder: CinemaEncoder | null = null, retired = false
  let previousTick: CinemaEncoderCountTick | null = null, countedPacket: CinemaCountedEncoder | null = null
  function nextRow(old: CinemaPlantRow): CinemaPlantRow {
    const row = substep(old, requested, requestedAtMs)
    if (kind === 'counted' && gimbalEncoder.encode(JSON.stringify(row)).length > 768) return unavailable()
    return row
  }
  function render(nowMs: number): CinemaPlantRow {
    if (retired || !Number.isSafeInteger(nowMs) || nowMs > 45000 || (lastRender === null ? nowMs !== 600 : nowMs !== lastRender + 20)) return unavailable()
    while (rows[rows.length - 1]!.atMs < nowMs) { if (rows.length >= 11251) return unavailable(); rows.push(nextRow(rows[rows.length - 1]!)) }
    lastRender = nowMs
    return rows[(nowMs - 20) / 4]!
  }
  function command(goal: SensorVector, measured: CinemaEncoder | CinemaCountedEncoder, nowMs: number) {
    if (retired || nowMs !== lastRender || !measured.velocityRadS) return unavailable()
    requested = goal.map((n, i) => clamp(0.12 * (n - measured.positionRad[i]!) - 0.04 * measured.velocityRadS![i]!, 0.02)) as SensorVector
    requestedAtMs = nowMs
  }
  function retire(nowMs: number): void {
    if (kind === 'counted' && (!Number.isSafeInteger(nowMs) || lastRender === null)) return unavailable()
    if (retired || nowMs !== lastRender) return unavailable()
    retired = true; requested = [0, 0, 0]; requestedAtMs = nowMs
  }
  function tail(): CinemaPlantRow[] {
    if (!retired) return unavailable()
    const boundary = structuredClone(rows[rows.length - 1]!)
    const tail: CinemaPlantRow[] = [{ ...boundary, requestedAtMs, requestedTorqueNm: [0, 0, 0] }]
    for (let i = 0; i < 500; i++) tail.push(nextRow(tail[tail.length - 1]!))
    return tail
  }
  if (kind === 'legacy') return {
    rows,
    current() { return structuredClone(rows[rows.length - 1]!) },
    render(nowMs: number): CinemaEncoder {
      const captured = render(nowMs)
      const position = captured.positionRad.map(n => Math.round(n / 0.001) * 0.001) as SensorVector
      const packet: CinemaEncoder = { sequence: previousEncoder ? previousEncoder.sequence + 1 : 1, capturedAtMs: nowMs - 20, receivedAtMs: nowMs, positionRad: position, velocityRadS: previousEncoder ? position.map((n, i) => (n - previousEncoder!.positionRad[i]!) / 0.020) as SensorVector : null, limitSwitch: !withinCinemaTravel(captured.positionRad) }
      previousEncoder = structuredClone(packet)
      return packet
    },
    command,
    retire,
    tail,
  }
  return {
    get rows() { return structuredClone(rows) },
    current() { return structuredClone(rows[rows.length - 1]!) },
    render(nowMs: number): CinemaCountedEncoder {
      const captured = render(nowMs)
      function count(axis: number): number { const n = Math.round(captured.positionRad[axis]! / 0.001); return n === 0 ? 0 : n }
      const current: CinemaEncoderCountTick = { sequence: previousTick ? previousTick.sequence + 1 : 1, capturedAtMs: nowMs - 20, receivedAtMs: nowMs, positionCounts: [count(0), count(1), count(2)], limitSwitch: !withinCinemaTravel(captured.positionRad) }
      countedPacket = measureCountedCinemaEncoder({ current, previous: previousTick })
      previousTick = current
      return structuredClone(countedPacket)
    },
    command(goal: SensorVector, nowMs: number): void {
      if (retired || nowMs !== lastRender || !countedPacket?.velocityRadS) return unavailable()
      const capturedGoal = countedGoal(goal)
      command(capturedGoal, countedPacket, nowMs)
    },
    retire,
    tail,
  }
}
/** Private owned relative-joint fixture, preserving legacy floating measurement. */
export function createCinemaGimbal() { return createGimbal('legacy') }
/** Owned counted fixture. Commands always use its private current measurement. */
export function createCountedCinemaGimbal(): CinemaCountedGimbal { return createGimbal('counted') }
export function evaluateCinemaMotion(rows: CinemaPlantRow[], tail: CinemaPlantRow[]): CinemaMotion {
  const all = [...rows, ...tail.slice(1)]
  let rate = 0, acceleration = 0, jerk = 0, torque = 0, slew = 0, mechanical = true
  for (let index = 0; index < all.length; index++) {
    const row = all[index]!
    rate = Math.max(rate, ...row.velocityRadS.map(Math.abs)); acceleration = Math.max(acceleration, ...row.accelerationRadS2.map(Math.abs)); torque = Math.max(torque, ...row.appliedTorqueNm.map(Math.abs))
    mechanical = mechanical && withinCinemaTravel(row.positionRad)
    if (index === 0) continue
    const previous = all[index - 1]!
    if (row.atMs !== previous.atMs + 4) throw new RangeError('cinema-unqualified-result')
    jerk = Math.max(jerk, ...row.accelerationRadS2.map((n, i) => Math.abs((n - previous.accelerationRadS2[i]!) / 0.004)))
    slew = Math.max(slew, ...row.appliedTorqueNm.map((n, i) => Math.abs((n - previous.appliedTorqueNm[i]!) / 0.004)))
  }
  return { rows: rows.length, tailRows: tail.length, maxRateRadS: rate, maxAccelerationRadS2: acceleration, maxJerkRadS3: jerk, maxAppliedTorqueNm: torque, maxTorqueSlewNmS: slew, withinDynamicBounds: rate <= 2 + 1e-9 && acceleration <= 4 + 1e-9 && jerk <= 6 + 1e-9 && torque <= 0.02 + 1e-9 && slew <= 0.02 + 1e-9, withinMechanicalBounds: mechanical }
}

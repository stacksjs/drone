import { mulberry32 } from '../internal/math'
import type { RigidBodyState } from './physics'
import { rotateNedToBody } from './physics'
import { createSensorPipeline } from '../sensors/pipeline'
import { runtimeCrc32 } from '../runtime/protocol'
import { multirotorModel } from './model'
const boardOrigin = 1000000n
/**
 * Declared synthetic sensor errors. Biases are constant and noise is white Gaussian per sample, both in
 * SI units before quantization. Jitter adds a uniform 0..jitterMs to each packet's delivery, never
 * reordering it before an earlier packet. One seed fixes every draw, so a run is repeatable.
 * `startsAtMs` keeps captures before it clean, to model navigation that degrades during a flight.
 */
export interface PhysicsSensorErrors {
  seed: number
  gyroBiasRadS?: [number, number, number]
  accelBiasMps2?: [number, number, number]
  gyroNoiseRadS?: number
  accelNoiseMps2?: number
  gnssPositionNoiseM?: number
  gnssVelocityNoiseMps?: number
  jitterMs?: number
  startsAtMs?: number
}

const errorLimits = { gyroBiasRadS: 0.2, accelBiasMps2: 2, gyroNoiseRadS: 0.2, accelNoiseMps2: 2, gnssPositionNoiseM: 10, gnssVelocityNoiseMps: 2, jitterMs: 100, startsAtMs: 180000 } as const

/** Mulberry32 uniform draws and Box-Muller normals: small, seeded and platform independent. */
function seededNormal(seed: number) {
  const uniform = mulberry32(seed)
  return { uniform, normal: () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform()) }
}

export function capturePhysicsSensorErrors(input: PhysicsSensorErrors | undefined) {
  if (input === undefined) return null
  const vector = (v: unknown, limit: number) => v === undefined || (Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) <= limit))
  const scalar = (v: unknown, limit: number) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= limit)
  if (!input || typeof input !== 'object' || !Number.isSafeInteger(input.seed) || input.seed < 0 || input.seed > 0xFFFFFFFF
    || !vector(input.gyroBiasRadS, errorLimits.gyroBiasRadS) || !vector(input.accelBiasMps2, errorLimits.accelBiasMps2)
    || !scalar(input.gyroNoiseRadS, errorLimits.gyroNoiseRadS) || !scalar(input.accelNoiseMps2, errorLimits.accelNoiseMps2)
    || !scalar(input.gnssPositionNoiseM, errorLimits.gnssPositionNoiseM) || !scalar(input.gnssVelocityNoiseMps, errorLimits.gnssVelocityNoiseMps)
    || !scalar(input.jitterMs, errorLimits.jitterMs) || !scalar(input.startsAtMs, errorLimits.startsAtMs) || Object.keys(input).some(key => key !== 'seed' && !(key in errorLimits))) throw new RangeError('Invalid declared sensor errors')
  return structuredClone(input)
}

/** An honest source declares at least the noise it injects; the floor is the recorded fixture value. */
const declaredNoise = (floor: number, injected: number | undefined): [number, number, number] => { const n = Math.max(floor, injected ?? 0); return [n, n, n] }

/** Modeled raw IMU/GNSS only. Measurement epoch is known because this is a synthetic source. */
export function createPhysicsSensorFeed(additionalDelayMs: number, bootId = 55n, errorsInput?: PhysicsSensorErrors) {
  if (typeof bootId !== 'bigint' || bootId < 1n || bootId > 0xffffffffffffffffn) throw new TypeError('Invalid synthetic sensor boot scope')
  if (!Number.isFinite(additionalDelayMs) || additionalDelayMs < 0 || additionalDelayMs > 200) throw new RangeError('Sensor delay must be 0..200 ms')
  const declared = capturePhysicsSensorErrors(errorsInput), draw = declared ? seededNormal(declared.seed) : null
  const errorsAt = (atMs: number) => declared && atMs >= (declared.startsAtMs ?? 0) ? declared : null
  const noisy = (n: number, bias: number | undefined, sigma: number | undefined) => n + (bias ?? 0) + (sigma ? sigma * draw!.normal() : 0)
  const lastDeliveryByKind = new Map<number, number>()
  const pipeline = createSensorPipeline({ anchor: { bootId, boardUs: boardOrigin, localMs: 0, uncertaintyUs: 0, driftPpm: 0, source: 'fixture' }, calibrations: { imu: {
    id: 'physics-frd-synthetic', provenance: 'fixture', axes: [1, 2, 3], referenceC: 25, minC: -20, maxC: 60, accelBias: [0, 0, 0], gyroBias: [0, 0, 0], accelScale: [1, 1, 1], gyroScale: [1, 1, 1], accelTempSlope: [0, 0, 0], gyroTempSlope: [0, 0, 0], accelNoiseStd: declaredNoise(0.005, errorsInput?.accelNoiseMps2), gyroNoiseStd: declaredNoise(0.001, errorsInput?.gyroNoiseRadS),
  } } })
  const queue: { atMs: number, bytes: Uint8Array }[] = []
  let imuSequence = 0, gnssSequence = 0, lastAnchor = 0
  function packet(kind: number, sequence: number, atMs: number, payload: Uint8Array, valid: boolean) {
    if (queue.length >= 32) throw new RangeError('Synthetic sensor queue budget exceeded')
    const bytes = new Uint8Array(128), v = new DataView(bytes.buffer)
    bytes.set([68, 83, 1, kind]); v.setUint32(4, sequence, true); v.setBigUint64(8, bootId, true)
    const captured = boardOrigin + BigInt(atMs * 1000)
    v.setBigUint64(16, captured, true); v.setBigUint64(24, captured + 100n, true)
    v.setUint32(32, valid ? 9 : 10, true); v.setUint16(36, kind, true); v.setUint16(38, payload.length, true); v.setUint32(40, 1000, true)
    bytes.set(payload, 44); v.setUint32(124, runtimeCrc32(bytes.subarray(0, 124)), true)
    const nominal = atMs + 4 + additionalDelayMs
    const errors = errorsAt(atMs)
    const previousDeliveryMs = lastDeliveryByKind.get(kind) ?? -Infinity
    const deliveryMs = errors?.jitterMs ? Math.max(previousDeliveryMs, nominal + Math.floor(draw!.uniform() * (errors.jitterMs + 1))) : nominal
    lastDeliveryByKind.set(kind, deliveryMs)
    let insertAt = queue.length
    while (insertAt > 0 && queue[insertAt - 1]!.atMs > deliveryMs) insertAt--
    queue.splice(insertAt, 0, { atMs: deliveryMs, bytes })
  }
  return {
    capture(state: Pick<RigidBodyState, 'positionM' | 'velocityMps' | 'accelerationMps2' | 'quaternionWxyz' | 'angularRateRadS'>, atMs: number, dropImu = false, dropPosition = false) {
      const errors = errorsAt(atMs)
      if (atMs % 20 === 0 && !dropImu) {
        const p = new Uint8Array(16), v = new DataView(p.buffer)
        let specific = rotateNedToBody(state.quaternionWxyz, [state.accelerationMps2[0], state.accelerationMps2[1], state.accelerationMps2[2] - multirotorModel.gravityMps2])
        let rates = state.angularRateRadS
        if (errors) {
          specific = specific.map((n, i) => noisy(n, errors.accelBiasMps2?.[i], errors.accelNoiseMps2)) as typeof specific
          rates = rates.map((n, i) => noisy(n, errors.gyroBiasRadS?.[i], errors.gyroNoiseRadS)) as typeof rates
        }
        const counts = [...specific.map(n => n / multirotorModel.gravityMps2 * 2048), ...rates.map(n => n * 180 / Math.PI / 2000 * 32768)]
        counts[0] = counts[0]! + (++imuSequence % 3 - 1) // Deterministic one-count dither avoids an artificial bit-perfect stuck source.
        const valid = counts.every(n => Number.isFinite(n) && Math.abs(n) < 32767)
        counts.forEach((n, i) => v.setInt16(2 + i * 2, Math.max(-32768, Math.min(32767, Math.round(n))), false))
        p[14] = 6; p[15] = 6; packet(1, imuSequence, atMs, p, valid)
      }
      if (atMs % 100 === 0 && !dropPosition) {
        const p = new Uint8Array(80), v = new DataView(p.buffer)
        v.setUint32(0, 100000 + atMs, true); p[20] = 3; p[21] = 1; p[23] = 12
        const position = errors?.gnssPositionNoiseM ? state.positionM.map(n => noisy(n, 0, errors.gnssPositionNoiseM)) : state.positionM
        const velocity = errors?.gnssVelocityNoiseMps ? state.velocityMps.map(n => noisy(n, 0, errors.gnssVelocityNoiseMps)) : state.velocityMps
        v.setInt32(28, Math.round(position[0]! / 6335539.3272928195 * 180 / Math.PI * 1e7), true)
        v.setInt32(24, Math.round(position[1]! / 6378237 * 180 / Math.PI * 1e7), true)
        v.setInt32(32, Math.round((100 - position[2]!) * 1000), true); v.setInt32(36, Math.round((70 - position[2]!) * 1000), true)
        // Horizontal, vertical and speed accuracy in mm and mm/s, never below the injected noise.
        const accuracy = (floor: number, sigma: number | undefined) => Math.max(floor, Math.ceil((sigma ?? 0) * 1000))
        v.setUint32(40, accuracy(20, errors?.gnssPositionNoiseM), true); v.setUint32(44, accuracy(30, errors?.gnssPositionNoiseM), true); v.setUint32(68, accuracy(10, errors?.gnssVelocityNoiseMps), true)
        velocity.forEach((n, i) => v.setInt32(48 + i * 4, Math.round(n * 1000), true))
        packet(3, ++gnssSequence, atMs, p, true)
      }
    },
    advanceTo(nowMs: number) {
      if (nowMs - lastAnchor >= 4000) {
        pipeline.reanchor({ bootId, boardUs: boardOrigin + BigInt(nowMs * 1000), localMs: nowMs, uncertaintyUs: 0, driftPpm: 0, source: 'fixture' }, nowMs); lastAnchor = nowMs
      }
      while (queue[0] && queue[0].atMs <= nowMs) pipeline.ingest(queue.shift()!.bytes, nowMs)
      return pipeline.snapshot(nowMs)
    },
  }
}

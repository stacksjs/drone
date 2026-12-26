import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import type { Motion } from '../fixtures/estimation/imu-motion'
import { beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { multiplyQuaternion, normalizeQuaternion } from '../../resources/functions/drone/estimation/frames'
import { createImuDeltaAccumulator } from '../../resources/functions/drone/estimation/imu-delta'
import { attitudeError, quaternionMatrix, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { buildRuntime } from '../../resources/functions/drone/runtime/build'
import { coningMotion, increments, scullingMotion, trueDeltaVelocity } from '../fixtures/estimation/imu-motion'
import { runBoundedBinary } from '../helpers/spawn-isolated'

let executable = ''
beforeAll(async () => {
  const { directory } = await buildRuntime()
  executable = join(directory, 'drone_imu_delta_tests')
}, 120_000)
const distance = (a: SensorVector, b: SensorVector) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

function encode(samples: { atUs: number, deltaAngleRad: SensorVector, deltaVelocityMps: SensorVector }[]) {
  const bytes = new Uint8Array(samples.length * 32), view = new DataView(bytes.buffer)
  for (const [i, sample] of samples.entries()) {
    view.setBigUint64(i * 32, BigInt(sample.atUs), true)
    for (const [k, value] of [...sample.deltaAngleRad, ...sample.deltaVelocityMps].entries()) view.setFloat32(i * 32 + 8 + 4 * k, value, true)
  }
  return bytes
}

async function native(input: Uint8Array<ArrayBuffer>, every: number) {
  const result = await runBoundedBinary(executable, ['--replay', String(every)], { stdin: input, timeoutMs: 30_000 })
  expect(result.timedOut).toBe(false)
  const output = result.stdout
  const exitCode = result.code
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const vector = (at: number): SensorVector => [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)]
  return { exitCode, deltas: Array.from({ length: output.byteLength / 60 }, (_, i) => ({
    fromUs: Number(view.getBigUint64(i * 60, true)), atUs: Number(view.getBigUint64(i * 60 + 8, true)),
    deltaAngleRad: vector(i * 60 + 16), deltaVelocityMps: vector(i * 60 + 28),
    coningRad: view.getFloat32(i * 60 + 40, true), rotationMps: view.getFloat32(i * 60 + 44, true),
    increments: view.getUint32(i * 60 + 48, true), pending: view.getUint32(i * 60 + 52, true), stateBytes: view.getUint32(i * 60 + 56, true),
  })) }
}

/** A hovering vehicle whose body cones under gravity. */
const cone = coningMotion(0.01, 20)
const hover: Motion = { ...cone, force: (t) => { const r = quaternionMatrix(cone.attitude(t)); return [-9.80665 * r[6]!, -9.80665 * r[7]!, -9.80665 * r[8]!] } }

test('the native accumulator matches the reference within single precision on every motion', async () => {
  for (const motion of [coningMotion(0.02, 10), scullingMotion(0.02, 5, 10), hover]) {
    const samples = increments(motion, 0, 1000, 1000), reference = createImuDeltaAccumulator(0)
    const { exitCode, deltas } = await native(encode(samples), 10)
    expect(exitCode).toBe(0)
    expect(deltas).toHaveLength(100)
    for (const [k, delta] of deltas.entries()) {
      for (const sample of samples.slice(k * 10, k * 10 + 10)) reference.add(sample)
      const expected = reference.take()!
      expect([delta.fromUs, delta.atUs, delta.increments, delta.pending]).toEqual([expected.fromUs, expected.atUs, expected.increments, 0])
      expect(distance(delta.deltaAngleRad, expected.deltaAngleRad)).toBeLessThan(1e-8)
      expect(distance(delta.deltaVelocityMps, expected.deltaVelocityMps)).toBeLessThan(5e-8)
      expect(delta.coningRad).toBeCloseTo(expected.coningRad, 8)
      expect(delta.rotationMps).toBeCloseTo(expected.rotationAndScullingMps, 7)
      expect(delta.stateBytes).toBeLessThanOrEqual(96)
    }
  }
})

test('the native accumulator keeps the correction against the exact motion', async () => {
  const motion = coningMotion(0.02, 10), { deltas } = await native(encode(increments(motion, 0, 1000, 1000)), 10)
  let attitude = motion.attitude(0)
  for (const delta of deltas) attitude = normalizeQuaternion(multiplyQuaternion(attitude, rotationQuaternion(delta.deltaAngleRad)))
  // Summed increments drift 8.1e-4 rad here. Single precision keeps the correction 1,000 times better.
  expect(Math.hypot(...attitudeError(attitude, motion.attitude(1)))).toBeLessThan(5e-7)
  const sculling = scullingMotion(0.02, 5, 10)
  for (const delta of (await native(encode(increments(sculling, 0, 1000, 1000)), 10)).deltas)
    expect(distance(delta.deltaVelocityMps, trueDeltaVelocity(sculling, delta.fromUs / 1e6, delta.atUs / 1e6))).toBeLessThan(1e-7)
})

test('the native accumulator refuses the same gap, reversal and size as the reference', async () => {
  const sample = (atUs: number, roll = 0.001) => ({ atUs, deltaAngleRad: [roll, 0, 0] as SensorVector, deltaVelocityMps: [0, 0, -0.01] as SensorVector })
  for (const bad of [[sample(1000), sample(1000)], [sample(10_001)], [sample(1000, 0.4)], [sample(1000, Number.NaN)]]) {
    const reference = createImuDeltaAccumulator(0)
    expect(bad.map(entry => reference.add(entry)).at(-1)!.accepted).toBe(false)
    expect((await native(encode(bad), 10)).exitCode).toBe(3)
  }
  await expect(buildRuntime({ deltas: true })).rejects.toThrow('only available for pico2')
})

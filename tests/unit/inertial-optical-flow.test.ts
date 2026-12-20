import { expect, test } from 'bun:test'
import type { Quaternion } from '../../resources/functions/drone/estimation/frames'
import type { InertialOpticalFlowModel } from '../../resources/functions/drone/estimation/inertial-ekf'
import { attitudeError, createInertialEkf, mahalanobis, predictOpticalFlow, rotationQuaternion } from '../../resources/functions/drone/estimation/inertial-ekf'
import { multiplyQuaternion, normalizeQuaternion } from '../../resources/functions/drone/estimation/frames'
import { campaign, chiSquareQuantile } from '../fixtures/estimation/inertial-monte-carlo'
import { flowCampaign, flowVariance, simulateFlowRun } from '../fixtures/estimation/optical-flow'

type V3 = [number, number, number]
const model = flowCampaign.model as InertialOpticalFlowModel

test('optical flow and range Jacobians match central differences of the prediction', () => {
  const nominal = { positionM: [3, -2, -7.5] as V3, velocityMps: [2.1, -0.7, 0.3] as V3, quaternionWxyz: normalizeQuaternion([0.96, 0.08, -0.06, 0.25]) as Quaternion, gyroBiasRadS: [0.003, -0.002, 0.001] as V3 }
  const rate: V3 = [0.12, -0.08, 0.2]
  const base = predictOpticalFlow(nominal, rate, model)
  expect(base.valid).toBe(true)
  const step = 1e-6
  for (let k = 0; k < 15; k++) {
    const shifted = (sign: number) => {
      const dx = Array.from({ length: 15 }, (_, i) => i === k ? sign * step : 0)
      const at = (i: number) => [dx[i]!, dx[i + 1]!, dx[i + 2]!] as V3
      return predictOpticalFlow({
        positionM: nominal.positionM.map((x, i) => x + dx[i]!) as V3,
        velocityMps: nominal.velocityMps.map((x, i) => x + dx[3 + i]!) as V3,
        quaternionWxyz: normalizeQuaternion(multiplyQuaternion(nominal.quaternionWxyz, rotationQuaternion(at(6)))),
        gyroBiasRadS: nominal.gyroBiasRadS.map((x, i) => x + dx[9 + i]!) as V3,
      }, rate, model)
    }
    const plus = shifted(1), minus = shifted(-1)
    expect(base.rangeJacobian[k]!).toBeCloseTo((plus.rangeM - minus.rangeM) / (2 * step), 6)
    expect(base.flowJacobian[k]!).toBeCloseTo((plus.flowRadS[0] - minus.flowRadS[0]) / (2 * step), 6)
    expect(base.flowJacobian[15 + k]!).toBeCloseTo((plus.flowRadS[1] - minus.flowRadS[1]) / (2 * step), 6)
  }
  // Accelerometer bias does not enter the measurement.
  for (let k = 12; k < 15; k++) expect([base.rangeJacobian[k], base.flowJacobian[k], base.flowJacobian[15 + k]]).toEqual([0, 0, 0])
})

test('pure rotation over the ground is compensated with the bias-corrected gyro', () => {
  const level = { positionM: [0, 0, -5] as V3, velocityMps: [0, 0, 0] as V3, quaternionWxyz: [1, 0, 0, 0] as Quaternion, gyroBiasRadS: [0.01, -0.02, 0] as V3 }
  const prediction = predictOpticalFlow(level, [0.3, 0.1, 0.4], { ...model, sensorBodyM: [0, 0, 0] })
  expect(prediction.rangeM).toBeCloseTo(5, 12)
  expect(prediction.flowRadS[0]).toBeCloseTo(-0.29, 12)
  expect(prediction.flowRadS[1]).toBeCloseTo(-0.12, 12)
})

/** NEES over position, velocity and attitude (9 dof) once per second during the outage. */
function fly(seed: number, aided: boolean) {
  const run = simulateFlowRun(seed)
  const ekf = createInertialEkf(campaign.noise, run.initial, { opticalFlow: model })
  const nis: number[] = [], nees: number[] = []
  let rangeAccepted = 0
  for (let k = 0; k < run.imu.length; k++) {
    expect(ekf.predict(run.imu[k]!).accepted).toBe(true)
    const fix = run.gnss[k]
    if (fix) ekf.correctGnss(fix)
    const flow = run.flow[k]
    if (aided && flow) {
      if (ekf.correctRange({ rangeM: flow.rangeM, variance: flowCampaign.rangeSigmaM ** 2 }).accepted) rangeAccepted++
      const result = ekf.correctOpticalFlow({ flowRadS: flow.flowRadS, variance: flowVariance })
      if (result.accepted) nis.push(result.nis)
    }
    if ((k + 1) % flowCampaign.imuHz === 0 && (k + 1) / flowCampaign.imuHz > flowCampaign.gnssLostAtS) {
      const state = ekf.state(), truth = run.truth[k]!
      const error = [...state.positionM.map((x, i) => truth.positionM[i]! - x), ...state.velocityMps.map((x, i) => truth.velocityMps[i]! - x), ...attitudeError(state.quaternionWxyz, truth.quaternionWxyz)]
      nees.push(mahalanobis(Array.from({ length: 81 }, (_, i) => state.covariance[Math.floor(i / 9) * 15 + i % 9]!), error)!)
    }
  }
  const final = ekf.snapshot(), truth = run.truth.at(-1)!
  return {
    horizontalErrorM: Math.hypot(final.positionM[0] - truth.positionM[0], final.positionM[1] - truth.positionM[1]),
    verticalErrorM: Math.abs(final.positionM[2] - truth.positionM[2]),
    nis,
    nees,
    rangeAccepted,
    snapshot: final,
    maximumTilt: Math.max(...run.truth.map(row => row.tilt)),
  }
}

test('flow and range keep a consistent estimate through a 25 s GNSS outage', () => {
  const seeds = Array.from({ length: 20 }, (_, i) => 11 + i)
  const flowSamples = flowCampaign.seconds * flowCampaign.flowHz
  const aided = seeds.map(seed => fly(seed, true)), inertial = seeds.map(seed => fly(seed, false))
  for (const [i, run] of aided.entries()) {
    expect(run.maximumTilt).toBeLessThan(model.maximumTiltRad)
    expect(run.snapshot.valid).toBe(true)
    expect(run.nis.length).toBeGreaterThan(flowSamples * 0.98)
    expect(run.rangeAccepted).toBeGreaterThan(flowSamples * 0.98)
    expect(run.snapshot.opticalFlow).toMatchObject({ outsideGeometry: 0, consecutiveRejections: 0 })
    // The rangefinder holds height; unaided horizontal drift is several times larger.
    expect(run.verticalErrorM).toBeLessThan(0.1)
    expect(inertial[i]!.horizontalErrorM).toBeGreaterThan(3 * run.horizontalErrorM)
  }
  // Average NIS of all accepted flow updates: 2 dof.
  const nis = aided.flatMap(run => run.nis)
  const averageNis = nis.reduce((a, b) => a + b, 0) / nis.length
  expect(averageNis).toBeGreaterThan(chiSquareQuantile(2 * nis.length, -3.09) / nis.length)
  expect(averageNis).toBeLessThan(chiSquareQuantile(2 * nis.length, 3.09) / nis.length)
  // At every outage checkpoint the 20-run average NEES lies in its two-sided 99.8% interval.
  const low = chiSquareQuantile(9 * seeds.length, -3.09) / seeds.length, high = chiSquareQuantile(9 * seeds.length, 3.09) / seeds.length
  for (let c = 0; c < aided[0]!.nees.length; c++) {
    const average = aided.reduce((sum, run) => sum + run.nees[c]!, 0) / seeds.length
    expect(average).toBeGreaterThan(low)
    expect(average).toBeLessThan(high)
  }
  // Unaided, the same filter reports its growing uncertainty: the comparison is drift, not inconsistency.
  const horizontal = (runs: typeof aided) => Math.sqrt(runs.reduce((sum, run) => sum + run.horizontalErrorM ** 2, 0) / runs.length)
  expect(horizontal(aided)).toBeLessThan(2.5)
  expect(horizontal(inertial)).toBeGreaterThan(20 * horizontal(aided))
}, 120000)

test('samples outside the declared flow geometry or without a model are refused without changing the state', () => {
  const run = simulateFlowRun(21)
  const plain = createInertialEkf(campaign.noise, run.initial)
  expect('correctOpticalFlow' in plain).toBe(true)
  expect(plain.correctOpticalFlow({ flowRadS: [0, 0], variance: 0.001 })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(plain.snapshot().opticalFlow).toBeNull()

  const ekf = createInertialEkf(campaign.noise, run.initial, { opticalFlow: model })
  const before = ekf.state()
  expect(ekf.correctOpticalFlow({ flowRadS: [Number.NaN, 0], variance: 0.001 })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(ekf.correctOpticalFlow({ flowRadS: [0, 0], variance: 0 })).toMatchObject({ accepted: false, reason: 'invalid-input' })
  expect(ekf.correctRange({ rangeM: 0.1, variance: 0.001 })).toMatchObject({ accepted: false, reason: 'outside-flow-geometry' })
  expect(ekf.correctRange({ rangeM: 45, variance: 0.001 })).toMatchObject({ accepted: false, reason: 'outside-flow-geometry' })
  expect(ekf.state()).toEqual(before)

  // A steep tilt leaves the declared ground model.
  const tilted = createInertialEkf(campaign.noise, { ...run.initial, quaternionWxyz: rotationQuaternion([0.8, 0, 0]) }, { opticalFlow: model })
  expect(tilted.correctOpticalFlow({ flowRadS: [0, 0], variance: 0.001 })).toMatchObject({ accepted: false, reason: 'outside-flow-geometry' })
  expect(tilted.correctRange({ rangeM: 8, variance: 0.001 })).toMatchObject({ accepted: false, reason: 'outside-flow-geometry' })
  expect(tilted.snapshot().opticalFlow).toMatchObject({ flowAccepted: 0, rangeAccepted: 0, outsideGeometry: 2, consecutiveRejections: 2 })

  expect(() => createInertialEkf(campaign.noise, run.initial, { opticalFlow: { ...model, maximumRangeM: 0.2 } })).toThrow('optical flow model')
  expect(() => createInertialEkf(campaign.noise, run.initial, { opticalFlow: { ...model, maximumTiltRad: 2 } })).toThrow('optical flow model')
})

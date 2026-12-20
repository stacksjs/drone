/**
 * Paused-loiter soaring experiment for the simulated fixed-wing trainer.
 *
 * The runway survey is paused at 10 s and resumed at 70 s. One Gaussian thermal is placed on the
 * powered loiter's own path, at the point it reaches `onLoopMs` (plus an offset), so the loop flies
 * through it. Each run is reported over the pause: height change, propulsion energy from the declared
 * 250 W full-throttle draw plus 8 W, the share of time with the throttle closed, and the mean updraft
 * the aircraft actually flew in.
 */
import type { AirThermal } from '../../../resources/functions/drone/vehicles/air'
import { airSoaringConfig, airThermalUpdraftMps, createAirProfile } from '../../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../../resources/functions/drone/vehicles/runtime'

export const soaringPause = { pauseMs: 10000, resumeMs: 70000 }

export function thermalOnLoop(options: { coreMps: number, onLoopMs?: number, offsetM?: [number, number], radiusM?: number }): AirThermal[] {
  if (options.coreMps === 0) return []
  const path = runVehicleSimulation(createAirProfile('nominal'), { scenario: 'nominal', seconds: 40, missionActions: [{ atMs: soaringPause.pauseMs, action: 'pause' }, { atMs: 39000, action: 'resume' }] }).path
  const at = path.find(row => row.atMs >= (options.onLoopMs ?? 33000))!.truthPositionM
  return [{ centerM: [at[0] + (options.offsetM?.[0] ?? 0), at[1] + (options.offsetM?.[1] ?? 0)], coreMps: options.coreMps, radiusM: options.radiusM ?? 40 }]
}

export function runSoaringPause(thermals: readonly AirThermal[], soaring: boolean) {
  const report = runVehicleSimulation(createAirProfile('nominal', { thermals, ...(soaring ? { soaring: airSoaringConfig } : {}) }), { scenario: 'nominal', seconds: 72, missionActions: [{ atMs: soaringPause.pauseMs, action: 'pause' }, { atMs: soaringPause.resumeMs, action: 'resume' }] })
  const rows = report.path.filter(row => row.atMs >= soaringPause.pauseMs && row.atMs < soaringPause.resumeMs)
  let energyJ = 0
  for (let i = 1; i < rows.length; i++) energyJ += (rows[i]!.actuators[0]! * 250 + 8) * (rows[i]!.atMs - rows[i - 1]!.atMs) / 1000
  const heights = rows.map(row => -row.truthPositionM[2])
  return {
    report,
    startHeightM: heights[0]!,
    endHeightM: heights.at(-1)!,
    minimumHeightM: Math.min(...heights),
    energyWh: energyJ / 3600,
    throttleClosedShare: rows.filter(row => row.actuators[0] === 0).length / rows.length,
    meanUpdraftMps: rows.reduce((t, row) => t + (thermals.length ? airThermalUpdraftMps(thermals, row.truthPositionM) : 0), 0) / rows.length,
    paths: rows.map(row => [...row.truthPositionM]),
  }
}

if (import.meta.main) {
  const cases: [string, AirThermal[]][] = [
    ['none', thermalOnLoop({ coreMps: 0 })],
    ['1.2 m/s', thermalOnLoop({ coreMps: 1.2 })],
    ['2.5 m/s', thermalOnLoop({ coreMps: 2.5 })],
    ['2.5 m/s offset 20,-20', thermalOnLoop({ coreMps: 2.5, offsetM: [20, -20] })],
    ['2.5 m/s at 20 s', thermalOnLoop({ coreMps: 2.5, onLoopMs: 20000, offsetM: [15, 15] })],
    ['3 m/s offset -25,10', thermalOnLoop({ coreMps: 3, offsetM: [-25, 10] })],
    ['3.5 m/s', thermalOnLoop({ coreMps: 3.5 })],
  ]
  for (const [label, thermals] of cases) {
    const [powered, soaring] = [runSoaringPause(thermals, false), runSoaringPause(thermals, true)]
    const row = (r: typeof powered) => `${r.endHeightM.toFixed(1)} m, ${r.energyWh.toFixed(2)} Wh, ${(100 * r.throttleClosedShare).toFixed(0)}% closed, ${r.meanUpdraftMps.toFixed(2)} m/s`
    console.log(`${label}: powered ${row(powered)} | soaring ${row(soaring)}`)
  }
}

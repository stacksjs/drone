/**
 * A declared 250 m overhead line span for planning tests: three phase conductors on a 4 m spacing at
 * 20 m and an earth wire at 24 m, between 25 m towers on ground that rises 5 m from A to B. The
 * numbers are illustrative, not a surveyed or rated line.
 */
import type { PowerLineInspectionConfig } from '../../../resources/functions/drone/inspection/power-line'
import { planPowerLineInspection, powerLineStandOffWindow } from '../../../resources/functions/drone/inspection/power-line'
import { checkPowerLineStationHold } from '../../../resources/functions/drone/inspection/power-line-hold'

export function powerLineSpan(overrides: Partial<PowerLineInspectionConfig> = {}): PowerLineInspectionConfig {
  return {
    version: 1,
    id: 'span-a-b',
    towers: [{ id: 'tower-a', baseM: [0, 0, 0], radiusM: 1.5, heightM: 25 }, { id: 'tower-b', baseM: [250, 0, -5], radiusM: 1.5, heightM: 25 }],
    conductors: [
      { id: 'phase-1', lateralM: -4, attachmentHeightM: 20, diameterM: 0.028, unitWeightNpm: 15 },
      { id: 'phase-2', lateralM: 0, attachmentHeightM: 20, diameterM: 0.028, unitWeightNpm: 15 },
      { id: 'phase-3', lateralM: 4, attachmentHeightM: 20, diameterM: 0.028, unitWeightNpm: 15 },
      { id: 'earth', lateralM: 0, attachmentHeightM: 24, diameterM: 0.011, unitWeightNpm: 4 },
    ],
    horizontalTensionN: 25000,
    minimumApproachM: 3,
    side: 'right',
    standOffM: 9,
    heightOffsetM: 0,
    stationFractions: [0.2, 0.35, 0.5, 0.65, 0.8],
    launchM: [125, 30, 0],
    speedMps: 3,
    clearance: { bodyRadiusM: 0.5, positionBoundM: 1, reactionMs: 500, brakingAccelerationMps2: 3, towerSeparationM: 3 },
    wind: { speedMps: 10, airDensityKgM3: 1.225, dragCoefficient: 1 },
    camera: { focalPx: 4000, maxGsdM: 0.003 },
    ...overrides,
  }
}

if (import.meta.main) {
  for (const wind of [0, 10, 20]) {
    const config = powerLineSpan({ wind: { speedMps: wind, airDensityKgM3: 1.225, dragCoefficient: 1 } })
    const plan = planPowerLineInspection(config), window = powerLineStandOffWindow(config)
    console.log(`wind ${wind} m/s: sag ${plan.sagM['phase-3']!.toFixed(2)} m, blowout ${(plan.blowoutRad['phase-3']! * 180 / Math.PI).toFixed(1)} deg, need ${plan.requiredConductorClearanceM.toFixed(2)} m, at 9 m stand-off min clearance ${plan.minimumConductorClearanceM.toFixed(2)} m ${plan.feasible ? 'feasible' : plan.reasons.join(',')}; window ${window.minimumStandOffM?.toFixed(2)} to ${window.maximumStandOffM?.toFixed(2)} m`)
  }
  for (const wind of [5, 8, 10, 12]) {
    const plan = planPowerLineInspection(powerLineSpan({ wind: { speedMps: wind, airDensityKgM3: 1.225, dragCoefficient: 1 } }))
    const hold = checkPowerLineStationHold(plan)
    console.log(`hold at ${wind} m/s: building ${hold.onsetExcursionM.toFixed(2)} m, settled ${hold.settledExcursionM.toFixed(2)} m, spare ${hold.spareClearanceM.toFixed(2)} m ${hold.holds ? 'holds' : hold.reasons.join(',')}`)
  }
  const outage = checkPowerLineStationHold(planPowerLineInspection(powerLineSpan({ wind: { speedMps: 5, airDensityKgM3: 1.225, dragCoefficient: 1 } })), { gnssOutageMs: 3000 })
  console.log(`3 s GNSS outage at 5 m/s: inhibited at ${outage.inhibitedAtMs} ms (${outage.inhibitReason})`)
}

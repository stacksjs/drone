export type PiPowerOption = 'pololu-gpio' | 'usb-pd-5v5a' | 'bench-27w'

export interface X500BudgetInput {
  /** Airframe + motors + ESCs + Pixhawk 6C/6X + GPS + telemetry radio without battery (grams). */
  readonly airframeGrams?: number
  /** LiPo battery pack weight (grams). */
  readonly batteryGrams?: number
  /** LiPo series cell count (stock X500 20 A ESCs support 4S only). */
  readonly batteryCells?: number
  /** Nominal battery capacity (mAh). */
  readonly batteryMah?: number
  /** Raspberry Pi 5 + Active Cooler + Pi AI Camera + regulator + mount + cables (grams). */
  readonly companionGrams?: number
  /** Any extra mounted payload beyond Pi 5 + AI Camera (grams). */
  readonly extraPayloadGrams?: number
  /** Battery reserve percentage kept untouched (default 30%). */
  readonly reservePercent?: number
  /** Modeled Pi 5 + AI Camera + USB Pixhawk average draw in watts (default 10 W). */
  readonly companionWatts?: number
  /** Selected Pi 5 power supply method. */
  readonly piPower?: PiPowerOption
}

export interface X500BudgetWarning {
  readonly severity: 'warn' | 'fail'
  readonly code: string
  readonly message: string
}

export interface X500BudgetEstimate {
  readonly kind: 'x500-budget-estimate-v1'
  readonly inputs: Required<X500BudgetInput>
  readonly mass: {
    readonly totalGrams: number
    readonly totalKg: number
    readonly perMotorHoverGrams: number
    readonly companionAndPayloadGrams: number
    readonly maxRecommendedTakeoffGrams: number
    readonly remainingMarginGrams: number
  }
  readonly propulsion: {
    /** Reference max static thrust across 4x 2216 KV920 + 1045 props (capped at 1,200 g/motor T1045II limit). */
    readonly maxTotalThrustGrams: number
    readonly seventyPercentThrustGrams: number
    readonly thrustToWeight: number
    readonly estimatedHoverThrottlePercent: number
    readonly estimatedHoverCurrentAmps: number
    readonly estimatedFullThrottleCurrentAmps: number
  }
  readonly power: {
    readonly nominalVoltage: number
    readonly nominalWh: number
    readonly usableWh: number
    readonly estimatedHoverWatts: number
    readonly estimatedHoverMinutes: number
    readonly pm02ContinuousLimitAmps: number
    readonly pm02BurstLimitAmps: number
    readonly piSupplyNote: string
  }
  readonly status: 'ok' | 'review' | 'over-limit'
  readonly warnings: readonly X500BudgetWarning[]
  /** Planning estimate only. Always weigh the assembled build and measure real hover current. */
  readonly measuredEndurance: false
  readonly physicalFlightEnabled: false
}

// Reference values from docs/hardware.md (Holybro X500 v2, 2216 KV920, T1045II 1045 props, PM02 V3).
const x500Ref = Object.freeze({
  motorCount: 4,
  propThrustLimitGramsPerMotor: 1200,
  seventyPercentThrustPerMotorGrams: 750,
  seventyPercentAmpsPerMotor: 7.92,
  fullThrottleAmpsPerMotor: 16.37,
  pm02ContinuousAmps: 30,
  pm02BurstAmps: 60,
  nominalCellVolts: 3.7,
})

export const defaultX500BudgetInput: Required<X500BudgetInput> = Object.freeze({
  airframeGrams: 1120,
  batteryGrams: 434,
  batteryCells: 4,
  batteryMah: 5000,
  companionGrams: 145,
  extraPayloadGrams: 0,
  reservePercent: 30,
  companionWatts: 10,
  piPower: 'pololu-gpio',
})

const piSupplyNotes: Readonly<Record<PiPowerOption, string>> = Object.freeze({
  'pololu-gpio': 'Pololu D24V50F5 5 V / 5 A regulated GPIO rail: use fused 18-20 AWG wire, never connect USB-C bench supply simultaneously, and verify EXT5V_V under full camera load.',
  'usb-pd-5v5a': '5 V / 5 A USB-C PD converter (e.g. 52Pi EP-0225 / Geekworm Pi5-5V5APD): verify 5 V / 5 A PDO advertisement in x500:doctor and measure voltage under aircraft electrical transients.',
  'bench-27w': 'Official Raspberry Pi 27 W USB-C PD supply (bench only, not airborne). Provides verified 5 V / 5 A and full 1.6 A USB peripheral budget.',
})

function boundedNumber(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  const n = value ?? fallback
  if (!Number.isFinite(n) || n < min || n > max) throw new RangeError(`Invalid ${name}: expected ${min} to ${max}`)
  return n
}

/** Browser-safe X500 v2 + Pi 5 mass, thrust, PM02 V3 lead and conservative hover planning estimate. */
export function estimateX500Budget(input: X500BudgetInput = {}): X500BudgetEstimate {
  const piPower = input.piPower ?? defaultX500BudgetInput.piPower
  if (!Object.hasOwn(piSupplyNotes, piPower)) throw new RangeError(`Invalid piPower: expected ${Object.keys(piSupplyNotes).join(', ')}`)
  const batteryCells = boundedNumber(input.batteryCells, defaultX500BudgetInput.batteryCells, 2, 12, 'batteryCells')
  if (!Number.isInteger(batteryCells)) throw new RangeError('Invalid batteryCells: expected an integer from 2 to 12')
  const resolved: Required<X500BudgetInput> = {
    airframeGrams: boundedNumber(input.airframeGrams, defaultX500BudgetInput.airframeGrams, 200, 5000, 'airframeGrams'),
    batteryGrams: boundedNumber(input.batteryGrams, defaultX500BudgetInput.batteryGrams, 50, 3000, 'batteryGrams'),
    batteryCells,
    batteryMah: boundedNumber(input.batteryMah, defaultX500BudgetInput.batteryMah, 500, 30000, 'batteryMah'),
    companionGrams: boundedNumber(input.companionGrams, defaultX500BudgetInput.companionGrams, 0, 2000, 'companionGrams'),
    extraPayloadGrams: boundedNumber(input.extraPayloadGrams, defaultX500BudgetInput.extraPayloadGrams, 0, 5000, 'extraPayloadGrams'),
    reservePercent: boundedNumber(input.reservePercent, defaultX500BudgetInput.reservePercent, 10, 60, 'reservePercent'),
    companionWatts: boundedNumber(input.companionWatts, defaultX500BudgetInput.companionWatts, 0, 60, 'companionWatts'),
    piPower,
  }

  const totalGrams = resolved.airframeGrams + resolved.batteryGrams + resolved.companionGrams + resolved.extraPayloadGrams
  const totalKg = Number((totalGrams / 1000).toFixed(3))
  const perMotorHoverGrams = Number((totalGrams / x500Ref.motorCount).toFixed(1))
  const companionAndPayloadGrams = resolved.companionGrams + resolved.extraPayloadGrams

  const rawNominalVoltage = resolved.batteryCells * x500Ref.nominalCellVolts
  const refVoltage4s = 4 * x500Ref.nominalCellVolts
  // Lower-voltage packs reduce maximum static thrust roughly with (V / V_ref)^2; higher cell counts stay capped at the 4S rated prop ceiling.
  const thrustVoltageScale = Math.min(1, Math.pow(rawNominalVoltage / refVoltage4s, 2))
  const maxTotalThrustGrams = Math.round(x500Ref.motorCount * x500Ref.propThrustLimitGramsPerMotor * thrustVoltageScale)
  const seventyPercentThrustGrams = x500Ref.motorCount * x500Ref.seventyPercentThrustPerMotorGrams
  const scaledSeventyPercentThrustGrams = seventyPercentThrustGrams * thrustVoltageScale
  // Conservative 70%-throttle planning ceiling for X500 v2 (around 2,500 g all-up with 4S pack).
  const maxRecommendedTakeoffGrams = 2500
  const remainingMarginGrams = Math.round(maxRecommendedTakeoffGrams - totalGrams)

  const rawThrustToWeight = maxTotalThrustGrams / totalGrams
  const thrustToWeight = Number(rawThrustToWeight.toFixed(2))
  // Momentum-theory hover scaling: thrust scales roughly with power^(2/3) -> power scales with mass^(3/2).
  const massRatioTo70 = totalGrams / seventyPercentThrustGrams
  const throttleRatioTo70 = scaledSeventyPercentThrustGrams > 0 ? totalGrams / scaledSeventyPercentThrustGrams : Infinity
  const estimatedHoverThrottlePercent = Number(Math.min(100, Math.max(15, 70 * Math.sqrt(throttleRatioTo70))).toFixed(1))

  const nominalVoltage = Number(rawNominalVoltage.toFixed(2))
  const rawNominalWh = (resolved.batteryMah / 1000) * rawNominalVoltage
  const nominalWh = Number(rawNominalWh.toFixed(2))
  const rawUsableWh = rawNominalWh * (1 - resolved.reservePercent / 100)
  const usableWh = Number(rawUsableWh.toFixed(2))

  // Reference propulsion power at 70% thrust on the 4S baseline (14.8 V); mechanical hover power
  // depends on airframe mass, so lower cell voltage draws proportionally higher current.
  const refPropulsionWattsAt70 = x500Ref.motorCount * x500Ref.seventyPercentAmpsPerMotor * refVoltage4s
  const hoverPropulsionWatts = refPropulsionWattsAt70 * Math.pow(massRatioTo70, 1.5)
  const hoverPropulsionAmps = hoverPropulsionWatts / rawNominalVoltage
  const companionAmps = resolved.companionWatts / rawNominalVoltage
  const rawHoverCurrentAmps = hoverPropulsionAmps + companionAmps
  const estimatedHoverCurrentAmps = Number(rawHoverCurrentAmps.toFixed(2))
  // Fixed-KV brushless motors on a fixed propeller load draw current proportional to (V / V_ref)^2 at full throttle.
  const fullThrottleMotorAmps = x500Ref.motorCount * x500Ref.fullThrottleAmpsPerMotor * Math.pow(rawNominalVoltage / refVoltage4s, 2)
  const rawFullThrottleCurrentAmps = fullThrottleMotorAmps + companionAmps
  const estimatedFullThrottleCurrentAmps = Number(rawFullThrottleCurrentAmps.toFixed(2))
  const rawHoverWatts = hoverPropulsionWatts + resolved.companionWatts
  const estimatedHoverWatts = Number(rawHoverWatts.toFixed(1))
  const rawHoverMinutes = totalGrams >= maxTotalThrustGrams || rawHoverWatts <= 0
    ? 0
    : (rawUsableWh / rawHoverWatts) * 60
  const estimatedHoverMinutes = Number(rawHoverMinutes.toFixed(1))

  const warnings: X500BudgetWarning[] = []
  if (resolved.batteryCells !== 4) {
    warnings.push({
      severity: 'fail',
      code: 'non-4s-battery',
      message: `${resolved.batteryCells}S pack selected. Stock X500 v2 20 A ESCs are rated for 4S LiPo packs only; never connect a 6S pack.`,
    })
  }
  if (rawThrustToWeight < 2.0) {
    warnings.push({
      severity: 'fail',
      code: 'low-thrust-margin',
      message: `Estimated thrust-to-weight is ${thrustToWeight}:1 (below 2.0:1 multirotor control margin). Reduce payload or move to X650.`,
    })
  }
  if (totalGrams > maxRecommendedTakeoffGrams) {
    warnings.push({
      severity: 'warn',
      code: 'above-x500-recommended-auw',
      message: `All-up weight (${totalGrams} g) exceeds the 2,500 g X500 v2 planning ceiling. Measure real hover throttle and motor temperatures before flight.`,
    })
  }
  if (rawHoverCurrentAmps > x500Ref.pm02ContinuousAmps) {
    warnings.push({
      severity: 'fail',
      code: 'above-pm02-continuous',
      message: `Estimated hover current (${estimatedHoverCurrentAmps} A) exceeds the supplied PM02 V3 lead continuous rating (${x500Ref.pm02ContinuousAmps} A).`,
    })
  }
  else if (rawHoverCurrentAmps > x500Ref.pm02ContinuousAmps * 0.85) {
    warnings.push({
      severity: 'warn',
      code: 'near-pm02-continuous',
      message: `Estimated hover current (${estimatedHoverCurrentAmps} A) is close to the supplied PM02 V3 30 A lead rating. Inspect harness gauge and temperature under load.`,
    })
  }
  if (rawFullThrottleCurrentAmps > x500Ref.pm02BurstAmps) {
    warnings.push({
      severity: 'warn',
      code: 'full-throttle-above-pm02-burst',
      message: `Full-throttle static draw (${estimatedFullThrottleCurrentAmps} A) exceeds the PM02 V3 supplied lead 60 A burst rating. Verify power path per docs/hardware.md.`,
    })
  }
  if (resolved.piPower === 'bench-27w') {
    warnings.push({
      severity: 'warn',
      code: 'bench-supply-selected',
      message: 'Bench 27 W AC adapter selected. Switch to a dedicated 4S-to-5 V airborne regulator before flight tests.',
    })
  }
  if (rawHoverMinutes < 10) {
    warnings.push({
      severity: 'warn',
      code: 'short-endurance',
      message: `Estimated hover time with ${resolved.reservePercent}% reserve is ${estimatedHoverMinutes} min. Consider reducing weight or planning shorter sorties.`,
    })
  }

  const status: X500BudgetEstimate['status'] = warnings.some(w => w.severity === 'fail')
    ? 'over-limit'
    : warnings.some(w => w.severity === 'warn')
      ? 'review'
      : 'ok'

  return {
    kind: 'x500-budget-estimate-v1',
    inputs: resolved,
    mass: {
      totalGrams,
      totalKg,
      perMotorHoverGrams,
      companionAndPayloadGrams,
      maxRecommendedTakeoffGrams,
      remainingMarginGrams,
    },
    propulsion: {
      maxTotalThrustGrams,
      seventyPercentThrustGrams,
      thrustToWeight,
      estimatedHoverThrottlePercent,
      estimatedHoverCurrentAmps,
      estimatedFullThrottleCurrentAmps,
    },
    power: {
      nominalVoltage,
      nominalWh,
      usableWh,
      estimatedHoverWatts,
      estimatedHoverMinutes,
      pm02ContinuousLimitAmps: x500Ref.pm02ContinuousAmps,
      pm02BurstLimitAmps: x500Ref.pm02BurstAmps,
      piSupplyNote: piSupplyNotes[resolved.piPower],
    },
    status,
    warnings,
    measuredEndurance: false,
    physicalFlightEnabled: false,
  }
}

export function formatX500BudgetEstimate(est: X500BudgetEstimate): string {
  const lines = [
    `X500 v2 + Raspberry Pi 5 Weight, Power & Endurance Estimate [${est.status.toUpperCase()}]`,
    'Planning model only (measuredEndurance: false). Weigh your assembled aircraft and verify current on the bench.',
    '',
    'Mass breakdown:',
    `  Airframe + Pixhawk:  ${est.inputs.airframeGrams} g`,
    `  Battery (${est.inputs.batteryCells}S ${est.inputs.batteryMah} mAh): ${est.inputs.batteryGrams} g`,
    `  Pi 5 + AI Camera:    ${est.inputs.companionGrams} g`,
    `  Extra payload:       ${est.inputs.extraPayloadGrams} g`,
    `  All-up weight (AUW): ${est.mass.totalGrams} g (${est.mass.totalKg} kg, ${est.mass.perMotorHoverGrams} g/motor)`,
    `  Margin to 2,500 g:   ${est.mass.remainingMarginGrams >= 0 ? '+' : ''}${est.mass.remainingMarginGrams} g`,
    '',
    'Propulsion & electrical:',
    `  Thrust-to-weight:    ${est.propulsion.thrustToWeight}:1 (cap ${est.propulsion.maxTotalThrustGrams} g across 4x 1045 props)`,
    `  Est. hover throttle: ${est.propulsion.estimatedHoverThrottlePercent}%`,
    `  Est. hover draw:     ${est.propulsion.estimatedHoverCurrentAmps} A / ${est.power.estimatedHoverWatts} W (PM02 leads: 30 A cont / 60 A <60s)`,
    `  Usable energy:       ${est.power.usableWh} Wh of ${est.power.nominalWh} Wh (${est.inputs.reservePercent}% reserve)`,
    `  Est. hover time:     ~${est.power.estimatedHoverMinutes} min (modeled only)`,
    '',
    `Pi 5 supply: ${est.power.piSupplyNote}`,
  ]
  if (est.warnings.length) {
    lines.push('', 'Checks & warnings:')
    for (const w of est.warnings) {
      lines.push(`  [${w.severity === 'fail' ? 'STOP' : 'NOTE'}] ${w.message}`)
    }
  }
  return lines.join('\n')
}

import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { PiPowerOption } from '../../resources/functions/drone/x500/budget'
import { estimateX500Budget, formatX500BudgetEstimate } from '../../resources/functions/drone/x500/budget'
import { optionalBooleanOption, optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

function optNum(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new TypeError(`Expected numeric value, received "${String(value)}"`)
  const trimmed = value.trim()
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) throw new TypeError(`Expected numeric value, received "${value}"`)
  const n = Number(trimmed)
  if (!Number.isFinite(n)) throw new TypeError(`Expected numeric value, received "${value}"`)
  return n
}

export default defineCommand({
  name: 'x500:budget',
  description: 'Estimate X500 v2 + Raspberry Pi 5 all-up weight, thrust margin, PM02 V3 lead current and hover time',
  options: {
    '--airframe-g <grams>': 'Airframe + Pixhawk + GPS + radios without battery (default 1120)',
    '--battery-g <grams>': 'Battery weight in grams (default 434)',
    '--cells <count>': 'LiPo series cell count (default 4; stock X500 ESCs require 4S)',
    '--battery-mah <mah>': 'Battery capacity in mAh (default 5000)',
    '--companion-g <grams>': 'Pi 5 + Active Cooler + AI Camera + regulator + mount in grams (default 145)',
    '--payload-g <grams>': 'Extra payload in grams beyond Pi 5 + camera (default 0)',
    '--reserve <percent>': 'Battery reserve percentage kept untouched (default 30)',
    '--pi-watts <watts>': 'Estimated Pi 5 + AI Camera average draw in watts (default 10)',
    '--pi-power <mode>': 'Pi power rail: pololu-gpio (default), usb-pd-5v5a, or bench-27w',
    '--json': 'Emit structured JSON output',
  },
  async handle(options) {
    try {
      const rawPiPower = optionalStringOption(options.piPower, 'Select --pi-power pololu-gpio, usb-pd-5v5a, or bench-27w') ?? 'pololu-gpio'
      const json = optionalBooleanOption(options.json, 'Invalid --json flag') ?? false
      if (!['pololu-gpio', 'usb-pd-5v5a', 'bench-27w'].includes(rawPiPower)) {
        throw new TypeError('Select --pi-power pololu-gpio, usb-pd-5v5a, or bench-27w')
      }
      const piPower = rawPiPower as PiPowerOption
      const estimate = estimateX500Budget({
        airframeGrams: optNum(options.airframeG),
        batteryGrams: optNum(options.batteryG),
        batteryCells: optNum(options.cells),
        batteryMah: optNum(options.batteryMah),
        companionGrams: optNum(options.companionG),
        extraPayloadGrams: optNum(options.payloadG),
        reservePercent: optNum(options.reserve),
        companionWatts: optNum(options.piWatts),
        piPower,
      })
      if (json) await printAsync(JSON.stringify(estimate, null, 2))
      else await printAsync(formatX500BudgetEstimate(estimate))
      if (estimate.status === 'over-limit') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

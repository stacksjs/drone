import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { telemetrySerialRates } from '../../resources/functions/drone/serial'
import { optionalStringOption, parseStrictNonNegativeInt, parseStrictPositiveInt, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
import { runX500BenchSnapshot } from '../../resources/functions/drone/x500/bench-session'

export default defineCommand({
  name: 'x500:bench',
  description: 'Record a private, secret-free X500 + Pi 5 bench readiness report, simulation smoke test and optional serial receipt',
  options: {
    '--output <directory>': 'Required new directory path (parent must exist)',
    '--telemetry-seconds <seconds>': { description: 'Optional receive-only Pixhawk USB capture duration (0 to 120 seconds)', default: '0' },
    '--serial <device>': 'Optional explicit Linux serial device under /dev for telemetry capture',
    '--driver <name>': 'Optional driver override: px4 or ardupilot',
    '--baud <rate>': { description: 'Serial baud rate for telemetry capture', default: '115200' },
    '--json': 'Emit structured JSON summary',
  },
  async handle(options) {
    try {
      const output = requireStringOption(options.output, 'Supply --output <new-directory>')
      const serial = optionalStringOption(options.serial, 'Supply a single --serial device path')
      const rawDriver = optionalStringOption(options.driver, 'Select --driver px4 or ardupilot')
      const rawSeconds = typeof options.telemetrySeconds === 'number' ? String(options.telemetrySeconds) : (options.telemetrySeconds ?? '0')
      const rawBaud = typeof options.baud === 'number' ? String(options.baud) : (options.baud ?? '115200')
      const seconds = parseStrictNonNegativeInt(rawSeconds, 'Select --telemetry-seconds between 0 and 120', 120)
      const baud = parseStrictPositiveInt(rawBaud, `Select --baud from ${telemetrySerialRates.join(', ')}`)
      const driver = rawDriver as AutopilotDriverId | undefined
      if (driver !== undefined && driver !== 'px4' && driver !== 'ardupilot') {
        throw new TypeError('Select --driver px4 or ardupilot')
      }
      if (!telemetrySerialRates.some(rate => rate === baud)) {
        throw new RangeError(`Select --baud from ${telemetrySerialRates.join(', ')}`)
      }
      const controller = new AbortController()
      const onSignal = () => controller.abort()
      process.once('SIGINT', onSignal)
      process.once('SIGTERM', onSignal)
      let result: Awaited<ReturnType<typeof runX500BenchSnapshot>>
      try {
        result = await runX500BenchSnapshot({
          outputDir: output,
          telemetrySeconds: seconds,
          serialDevice: serial,
          driver,
          baud,
          signal: controller.signal,
        })
      }
      finally {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
      }
      if (options.json) {
        await printAsync(JSON.stringify(result, null, 2))
      }
      else {
        await printAsync([
          `X500 + Pi 5 Bench Snapshot saved to ${result.outputDir}`,
          `  Overall:         ${result.overall.toUpperCase()}`,
          `  Doctor tally:    ${result.doctor.counts.pass} ok / ${result.doctor.counts.warn} review / ${result.doctor.counts.fail} fix`,
          `  Safety smoke:    ${result.simulationSmoke.passed ? 'PASS' : 'FAIL'} (nominal=${result.simulationSmoke.nominalDecision}, loss=${result.simulationSmoke.targetLossDecision}, lowBatt=${result.simulationSmoke.lowBatteryDecision})`,
          `  Serial receipt:  ${result.telemetry.note}`,
          `  Files written:   ${result.files.join(', ')}`,
        ].join('\n'))
      }
      if (result.overall === 'action-required') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

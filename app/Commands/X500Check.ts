import { resolve } from 'node:path'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { formatX500BenchCheck, installedMassTemplateCsv, runX500BenchCheck } from '../../resources/functions/drone/x500/bench-check'
import type { X500ControllerModel } from '../../resources/functions/drone/x500/px4-profile'
import { formatX500ParamsReference, generatePx4FixParams } from '../../resources/functions/drone/x500/px4-profile'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'x500:check [target]',
  description: 'Verify X500 PX4 .params or a folder of ULog/mass/serial exports in one command, or print QGC references',
  options: {
    '--params-reference': 'Print the QGroundControl X500 v2 parameter reference checklist and exit',
    '--print-fix-params': 'Print a minimal QGroundControl .params review patch for mismatched parameters in <target>',
    '--init-mass-sheet <file>': 'Create a starter installed-mass.csv weighing worksheet (refuses to overwrite existing files)',
    '--controller <model>': { description: 'pixhawk-6c (default) or pixhawk-6x for --params-reference', default: 'pixhawk-6c' },
    '--pm02': 'Include Holybro PM02 V3 + 4S 5000 mAh battery parameter reference',
    '--compass-sku <sku>': { description: 'Expected M10 GPS SKU for sensor_mag CSV: 12040 (default) or 12093', default: '12040' },
    '--json': 'Emit structured JSON output',
  },
  async handle(options, target) {
    try {
      const initMassSheet = optionalStringOption(options.initMassSheet, 'Supply a single --init-mass-sheet file path')
      if (initMassSheet) {
        const dest = resolve(initMassSheet)
        try {
          await writePrivateFile(dest, installedMassTemplateCsv, { exclusive: true, syncDir: true })
        }
        catch (error) {
          if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error('Mass worksheet already exists; choose a new file path')
          }
          throw error
        }
        await printAsync(`Created bench weighing worksheet at ${dest}\nEdit the milligram readings (grams x 1000) for before, module and installed, then run: ./buddy payloads:inspect-mass ${dest}`)
        return
      }
      if (options.paramsReference) {
        const controller = (optionalStringOption(options.controller, 'Select --controller pixhawk-6c or pixhawk-6x') ?? 'pixhawk-6c') as X500ControllerModel
        if (controller !== 'pixhawk-6c' && controller !== 'pixhawk-6x') {
          throw new TypeError('Select --controller pixhawk-6c or pixhawk-6x')
        }
        await printAsync(formatX500ParamsReference({ controller, pm02: Boolean(options.pm02) }))
        return
      }
      if (!target) {
        throw new TypeError('Supply a QGroundControl .params file, a bench export folder, --params-reference, or --init-mass-sheet')
      }
      const sku = optionalStringOption(options.compassSku, 'Select --compass-sku 12040 or 12093') ?? '12040'
      if (sku !== '12040' && sku !== '12093') throw new TypeError('Select --compass-sku 12040 or 12093')

      const report = await runX500BenchCheck(target, {
        pm02: Boolean(options.pm02),
        compassSku: sku,
      })

      if (options.printFixParams) {
        const paramsItem = report.items.find(i => i.id === 'px4-params')
        if (!paramsItem || paramsItem.status === 'missing' || paramsItem.status === 'error') {
          throw new Error('Could not read a valid PX4 .params export to generate a review patch')
        }
        const patch = generatePx4FixParams(paramsItem.concerns, { includeBattery: Boolean(options.pm02) })
        await printAsync(patch.text.trimEnd())
        return
      }

      if (options.json) await printAsync(JSON.stringify(report, null, 2))
      else await printAsync(formatX500BenchCheck(report))

      if (report.overall === 'error') process.exitCode = 1
      else if (report.overall === 'review' || report.overall === 'incomplete') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

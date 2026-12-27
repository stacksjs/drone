import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { startPiSeriesHealthAsync } from '../../resources/functions/drone/agriculture/pi-health'
import { runPayloadBench, payloadJson } from '../../resources/functions/drone/payloads/bench'
import { openPiAiCameraPayload } from '../../resources/functions/drone/payloads/pi-camera'
import { createPayloadCaptureSession } from '../../resources/functions/drone/payloads/capture'
import { createPayloadPoseTimeline } from '../../resources/functions/drone/payloads/pose'
import { captureSingleStill, savePayloadCapture } from '../../resources/functions/drone/payloads/artifact'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { captureStillSeries } from '../../resources/functions/drone/payloads/series'
import { prepareStillCorrection } from '../../resources/functions/drone/payloads/rectify'
import { parseStrictJson } from '../../resources/functions/drone/shared/browser-files'
import { optionalBooleanOption, optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'payloads:capture',
  description: 'Save one acknowledged camera image and manifest to a new local directory',
  options: {
    '--driver <name>': { description: 'replay or imx500 (explicit physical camera acquisition)', default: 'replay' },
    '--full-still': 'Request one 4056 by 3040 IMX500 bench still, incompatible with series capture',
    '--series <path>': { description: 'Measure a sequential IMX500 bench capture with a series budget, --frames and --rectify' },
    '--pi-health': 'Require Pi 5 firmware readings before the first exposure and after each synced series frame',
    '--frames <count>': { description: 'Exact number of stills for --series' },
    '--rectify <file>': { description: 'Optional IMX500 Brown5 calibration and held-out measurements for a corrected PNG' },
    '--output <directory>': { description: 'Required new directory; parent must exist' },
    '--project <path>': { description: 'Project containing the Pi camera worker (required outside checkout)' },
  },
  async handle(options) {
    try {
      const output = requireStringOption(options.output, 'Supply --output and a replay or imx500 driver')
      const driver = requireStringOption(options.driver ?? 'replay', 'Supply --output and a replay or imx500 driver')
      const seriesPath = optionalStringOption(options.series, 'Supply a single --series file path')
      const rectifyPath = optionalStringOption(options.rectify, 'Supply a single --rectify file path')
      const framesRaw = optionalStringOption(options.frames, 'Supply a single --frames count')
      const projectPath = optionalStringOption(options.project, 'Supply a single --project directory path')
      const fullStill = optionalBooleanOption(options.fullStill, 'Invalid --full-still flag') ?? false
      const piHealth = optionalBooleanOption(options.piHealth, 'Invalid --pi-health flag') ?? false
      if (!['replay', 'imx500'].includes(driver)) throw new TypeError('Supply --output and a replay or imx500 driver')
      if (fullStill && (driver !== 'imx500' || seriesPath !== undefined))
        throw new TypeError('Full still requires one IMX500 exposure without a series')
      if ((seriesPath === undefined) !== (framesRaw === undefined)
        || seriesPath !== undefined && (driver !== 'imx500' || !rectifyPath || !/^[1-9][0-9]{0,2}$/.test(framesRaw!)))
        throw new TypeError('Series requires imx500, --rectify and an explicit --frames count')
      if (piHealth && seriesPath === undefined) throw new TypeError('Pi health requires an IMX500 series')
      if (driver === 'replay') {
        if (rectifyPath !== undefined) throw new TypeError('Lens correction requires imx500')
        const result = await runPayloadBench()
        if (!result.capture) throw new Error('Replay capture unavailable')
        await printAsync(payloadJson(await savePayloadCapture(result.capture, output)))
      }
      else {
        const correction = rectifyPath === undefined ? null
          : prepareStillCorrection(await readMissionFile(rectifyPath, { preserveBom: true, maxBytes: 512 * 1024 }), fullStill)
        const series: unknown = seriesPath === undefined ? undefined : parseStrictJson(await readMissionFile(seriesPath, { maxBytes: 4096 }))
        const monitor = piHealth ? await startPiSeriesHealthAsync() : undefined
        const adapter = await openPiAiCameraPayload({ project: projectPath, fullResolution: fullStill })
        let session: ReturnType<typeof createPayloadCaptureSession> | undefined
        try {
          // This standalone acquisition command has no live owned sensor connection. Never invent a vehicle pose.
          session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
          if (series !== undefined && correction) {
            const result = await captureStillSeries(session, correction, output, series, Number(framesRaw), monitor)
            await printAsync(payloadJson(result))
            if (result.piHealth?.reviewRequired) process.exitCode = 2
            return
          }
          await printAsync(payloadJson((await captureSingleStill(session, output, correction)).files))
        }
        finally {
          if (session) session.close()
          else adapter.close()
        }
      }
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

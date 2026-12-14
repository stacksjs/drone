import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { runPayloadBench, payloadJson } from '../../resources/functions/drone/payloads/bench'
import { openPiAiCameraPayload } from '../../resources/functions/drone/payloads/pi-camera'
import { createPayloadCaptureSession } from '../../resources/functions/drone/payloads/capture'
import { createPayloadPoseTimeline } from '../../resources/functions/drone/payloads/pose'
import { savePayloadCapture } from '../../resources/functions/drone/payloads/artifact'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { prepareStillCorrection } from '../../resources/functions/drone/payloads/rectify'

export default defineCommand({
  name: 'payloads:capture',
  description: 'Save one acknowledged camera image and manifest to a new local directory',
  options: {
    '--driver <name>': { description: 'replay or imx500 (explicit physical camera acquisition)', default: 'replay' },
    '--rectify <file>': { description: 'Optional IMX500 Brown5 calibration and held-out measurements for a corrected PNG' },
    '--output <directory>': { description: 'Required new directory; parent must exist' },
    '--project <path>': { description: 'Project containing the Pi camera worker (required outside checkout)' },
  },
  async handle(options) {
    try {
      if (!options.output || !['replay', 'imx500'].includes(options.driver)) throw new TypeError('Supply --output and a replay or imx500 driver')
      if (options.driver === 'replay') {
        if (options.rectify !== undefined) throw new TypeError('Lens correction requires imx500')
        const result = await runPayloadBench()
        if (!result.capture) throw new Error('Replay capture unavailable')
        print(payloadJson(await savePayloadCapture(result.capture, options.output)))
      }
      else {
        const correction = options.rectify === undefined ? null
          : prepareStillCorrection(await readMissionFile(options.rectify, { preserveBom: true, maxBytes: 512 * 1024 }))
        const adapter = await openPiAiCameraPayload({ project: options.project })
        // This standalone acquisition command has no live owned sensor connection. Never invent a vehicle pose.
        const session = createPayloadCaptureSession({ adapter, poses: createPayloadPoseTimeline() })
        try {
          correction?.check(session.describe())
          const capture = await session.capture()
          session.close()
          const files = await savePayloadCapture(capture, options.output)
          const corrected = await correction?.save(capture, files.directory)
          print(payloadJson({ ...files, corrected }))
        }
        finally { session.close() }
      }
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})

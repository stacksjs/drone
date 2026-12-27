import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { formatX500DoctorReport, runX500Doctor } from '../../resources/functions/drone/x500/doctor'
import { bootstrapDroneEnv } from '../../resources/functions/drone/x500/env'
import { formatPiSystemdUnit, formatX500UdevRules } from '../../resources/functions/drone/x500/px4-profile'
import type { X500RegionId } from '../../resources/functions/drone/x500/regions'
import { formatX500RegionGuide } from '../../resources/functions/drone/x500/regions'
import { optionalBooleanOption, optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'x500:setup',
  description: 'Initialize local .env secrets and run the X500 + Raspberry Pi 5 readiness check',
  options: {
    '--rotate-camera-token': 'Generate a new 64-character DRONE_CAMERA_TOKEN in .env',
    '--show-camera-token': 'Print a newly generated DRONE_CAMERA_TOKEN once for /camera login',
    '--print-udev': 'Print the Linux udev rule that grants dialout access and disables ModemManager on Pixhawk USB ports',
    '--print-service': 'Print an opt-in systemd user service unit for running Drone on Raspberry Pi 5',
    '--region <region>': 'Print regional radio band and compliance checklist (us or eu-de) and exit',
    '--json': 'Emit structured JSON output without exposing secret values',
  },
  async handle(options) {
    try {
      const regionOption = optionalStringOption(options.region, 'Select --region us or eu-de (eu/de aliases accepted)')
      const printUdev = optionalBooleanOption(options.printUdev, 'Invalid --print-udev flag') ?? false
      const printService = optionalBooleanOption(options.printService, 'Invalid --print-service flag') ?? false
      const rotateCameraToken = optionalBooleanOption(options.rotateCameraToken, 'Invalid --rotate-camera-token flag') ?? false
      const showCameraToken = optionalBooleanOption(options.showCameraToken, 'Invalid --show-camera-token flag') ?? false
      const json = optionalBooleanOption(options.json, 'Invalid --json flag') ?? false
      const infoModes = Number(Boolean(regionOption)) + Number(printUdev) + Number(printService)
      if (infoModes > 1 || (infoModes > 0 && (rotateCameraToken || showCameraToken))) {
        throw new TypeError('Do not combine --region, --print-udev, or --print-service with each other or with token flags')
      }
      if (regionOption) {
        const normalized = regionOption === 'eu' || regionOption === 'de' ? 'eu-de' : regionOption
        if (normalized !== 'us' && normalized !== 'eu-de') {
          throw new TypeError('Select --region us or eu-de (eu/de aliases accepted)')
        }
        await printAsync(formatX500RegionGuide(normalized as X500RegionId))
        return
      }
      if (printUdev) {
        await printAsync(formatX500UdevRules().trimEnd())
        return
      }
      if (printService) {
        const bunPath = process.execPath.startsWith('/') ? process.execPath : undefined
        await printAsync(formatPiSystemdUnit({ workdir: process.cwd(), bunPath }).trimEnd())
        return
      }

      const envResult = bootstrapDroneEnv({ rotateCameraToken })
      const doctor = runX500Doctor()

      if (json) {
        await printAsync(JSON.stringify({
          kind: 'x500-setup-v1',
          env: {
            created: envResult.created,
            generatedAppKey: envResult.generatedAppKey,
            generatedCameraToken: envResult.generatedCameraToken,
            updatedPermissions: envResult.updatedPermissions,
            hasAppKey: envResult.inspection.hasAppKey,
            cameraTokenValid: envResult.inspection.cameraTokenValid,
            modeOctal: envResult.inspection.modeOctal,
          },
          doctor,
          physicalFlightEnabled: false,
        }, null, 2))
        if (doctor.overall === 'action-required') process.exitCode = 2
        return
      }

      const lines = [
        'X500 + Raspberry Pi 5 Setup',
        `  .env file:    ${envResult.created ? 'created from template' : 'existing kept'} (${envResult.inspection.modeOctal ?? 'private'})`,
        `  APP_KEY:      ${envResult.generatedAppKey ? 'generated' : 'already set'}`,
        `  Camera token: ${envResult.generatedCameraToken ? 'generated (64 hex chars in .env)' : 'already set'}`,
      ]
      if (showCameraToken && envResult.newlyGeneratedCameraToken) {
        lines.push(`  New token:    ${envResult.newlyGeneratedCameraToken}`)
      }
      else if (envResult.generatedCameraToken) {
        lines.push('  Tip:          Read DRONE_CAMERA_TOKEN from .env when connecting at /camera (never commit .env).')
      }
      lines.push('', formatX500DoctorReport(doctor))
      await printAsync(lines.join('\n'))
      if (doctor.overall === 'action-required') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

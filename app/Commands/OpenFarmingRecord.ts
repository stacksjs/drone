import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { startImx500 } from '../../resources/functions/drone/camera/imx500'
import { recordFlight } from '../../resources/functions/drone/openfarming/record'
import { openSerialTelemetry } from '../../resources/functions/drone/serial'
import { optionalBooleanOption, optionalStringOption, parseStrictNonNegativeInt, parseStrictPositiveInt, requirePathArg, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
import { createUdpAdapter } from '../../resources/functions/drone/udp'

export default defineCommand({
  name: 'openfarming:record <missionId> <recordings>',
  description: 'Record one flight from receive-only telemetry and the onboard camera, from arming to disarming',
  options: {
    '--driver <driver>': 'px4 or ardupilot, defaults to px4',
    '--serial <device>': 'Verified Linux device under /dev',
    '--port <port>': 'Loopback UDP port instead of a serial device, defaults to 14551',
    '--origin <latitude,longitude>': 'Where the controller\'s local position is zero, in degrees. Join a negative latitude with =, as in --origin=-33.8,151.2',
    '--no-camera': 'Record the track alone',
  },
  async handle(options, missionId, recordings) {
    const stop = new AbortController()
    const interrupt = () => { stop.abort() }
    let link: { read: () => ReturnType<ReturnType<typeof openSerialTelemetry>['read']>, close: () => void } | undefined
    try {
      const recordingsPath = requirePathArg(recordings, 'Supply a valid recordings directory path')
      const driver = optionalStringOption(options.driver, 'Select px4 or ardupilot') ?? 'px4'
      if (driver !== 'px4' && driver !== 'ardupilot') throw new Error('Select px4 or ardupilot')
      const parsedMissionId = parseStrictPositiveInt(missionId, 'Name the flight by its number')
      const originRaw = requireStringOption(options.origin, 'Set --origin to a latitude and longitude, for example --origin=48.137,11.575')
      const origin = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(originRaw)
      const latitudeDeg = origin ? Number(origin[1]) : Number.NaN
      const longitudeDeg = origin ? Number(origin[2]) : Number.NaN
      if (!origin || !Number.isFinite(latitudeDeg) || !Number.isFinite(longitudeDeg) || latitudeDeg < -90 || latitudeDeg > 90 || longitudeDeg < -180 || longitudeDeg > 180) {
        throw new Error('Set --origin to a latitude and longitude, for example --origin=48.137,11.575')
      }
      const serial = optionalStringOption(options.serial, 'Select either a serial device or a loopback UDP port')
      const portOption = optionalStringOption(options.port, 'Select either a serial device or a loopback UDP port')
      const useCamera = optionalBooleanOption(options.camera, 'Invalid --no-camera flag') ?? true
      if (serial !== undefined && portOption !== undefined) throw new Error('Select either a serial device or a loopback UDP port')
      const parsedPort = parseStrictNonNegativeInt(portOption ?? '14551', 'Select either a serial device or a loopback UDP port', 65535)
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)
      if (serial === undefined) {
        const udp = await createUdpAdapter({ kind: 'telemetry-only', driver, listenPort: parsedPort })
        link = udp
        if (parsedPort === 0) await printAsync(`Receive-only ${driver} telemetry on 127.0.0.1:${udp.localPort}`)
      }
      else {
        link = openSerialTelemetry({ device: serial, driver })
      }
      const result = await recordFlight({
        root: recordingsPath,
        missionId: parsedMissionId,
        origin: { latitudeDeg, longitudeDeg, ellipsoidHeightM: 0 },
        read: link.read,
        ...(useCamera ? { camera: startImx500 } : {}),
        signal: stop.signal,
      })
      await printAsync(JSON.stringify(result ?? { recorded: false }))
      process.exitCode = result && result.camera !== 'failed' ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : 'Unable to record the flight')
    }
    finally {
      try { link?.close() }
      catch { process.exitCode = 1 }
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  },
})

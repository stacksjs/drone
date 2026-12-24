import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { startImx500 } from '../../resources/functions/drone/camera/imx500'
import { recordFlight } from '../../resources/functions/drone/openfarming/record'
import { openSerialTelemetry } from '../../resources/functions/drone/serial'
import { createUdpAdapter } from '../../resources/functions/drone/udp'

export default defineCommand({
  name: 'openfarming:record <missionId> <recordings>',
  description: 'Record one flight from receive-only telemetry and the onboard camera, from arming to disarming',
  options: {
    '--driver <driver>': 'px4 or ardupilot, defaults to px4',
    '--serial <device>': 'Verified Linux device under /dev',
    '--port <port>': 'Loopback UDP port instead of a serial device, defaults to 14551',
    '--origin <latitude,longitude>': 'Where the controller\'s local position is zero, in degrees',
    '--no-camera': 'Record the track alone',
  },
  async handle(options, missionId, recordings) {
    const stop = new AbortController()
    const interrupt = () => { stop.abort() }
    let link: { read: () => ReturnType<ReturnType<typeof openSerialTelemetry>['read']>, close: () => void } | undefined
    try {
      const driver = options.driver ?? 'px4'
      if (driver !== 'px4' && driver !== 'ardupilot') throw new Error('Select px4 or ardupilot')
      if (!/^[1-9]\d{0,15}$/.test(missionId)) throw new Error('Name the flight by its number')
      const origin = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(options.origin ?? '')
      if (!origin) throw new Error('Set --origin to a latitude and longitude, for example --origin=48.137,11.575')
      const port = options.port ?? '14551'
      if (options.serial !== undefined && options.port !== undefined || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Select either a serial device or a loopback UDP port')
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)
      link = options.serial === undefined
        ? await createUdpAdapter({ kind: 'telemetry-only', driver, listenPort: Number(port) })
        : openSerialTelemetry({ device: options.serial, driver })
      const result = await recordFlight({
        root: recordings,
        missionId: Number(missionId),
        origin: { latitudeDeg: Number(origin[1]), longitudeDeg: Number(origin[2]), ellipsoidHeightM: 0 },
        read: link.read,
        ...(options.camera === false ? {} : { camera: startImx500 }),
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

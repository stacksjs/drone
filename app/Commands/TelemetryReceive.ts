import { setTimeout as delay } from 'node:timers/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { AutopilotAdapter } from '../../resources/functions/drone/udp'
import type { SerialTelemetryReader } from '../../resources/functions/drone/serial'
import { openSerialTelemetry } from '../../resources/functions/drone/serial'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'
import { createUdpAdapter } from '../../resources/functions/drone/udp'

export default defineCommand({
  name: 'telemetry:receive <driver>',
  description: 'Watch receive-only MAVLink telemetry over Linux serial or loopback UDP',
  options: {
    '--port <port>': 'Loopback UDP port, defaults to 14551 (0 asks the OS to select a port)',
    '--serial <device>': 'Verified Linux device under /dev. Identical controllers can share a by-id name',
    '--summary': 'Output serial session markers and accepted rates without positions or device identity',
    '--baud <rate>': 'Serial baud rate, defaults to 115200',
  },
  async handle(options, driver) {
    const stop = new AbortController()
    let adapter: AutopilotAdapter | SerialTelemetryReader | undefined
    const interrupt = () => { stop.abort() }
    try {
      if (driver !== 'px4' && driver !== 'ardupilot') throw new Error('Select px4 or ardupilot')
      const serial = optionalStringOption(options.serial, 'Select either a serial device and optional baud rate or a loopback UDP port')
      const portOption = optionalStringOption(options.port, 'Invalid loopback UDP port')
      const baudOption = optionalStringOption(options.baud, 'Invalid serial baud rate')
      if (options.summary && serial === undefined) throw new Error('Select a serial device for the session summary')
      if (serial !== undefined && portOption !== undefined || baudOption !== undefined && serial === undefined) throw new Error('Select either a serial device and optional baud rate or a loopback UDP port')
      if (baudOption !== undefined && !/^\d{1,6}$/.test(baudOption)) throw new Error('Invalid serial baud rate')
      const port = portOption ?? '14551'
      if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Invalid loopback UDP port')
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)
      adapter = serial !== undefined
        ? openSerialTelemetry({ device: serial, driver, ...(baudOption === undefined ? {} : { baud: Number(baudOption) }) })
        : await createUdpAdapter({ kind: 'telemetry-only', driver, listenPort: Number(port) })
      if (stop.signal.aborted) return
      const source = 'device' in adapter ? adapter.device : `127.0.0.1:${adapter.localPort}`
      await printAsync(options.summary ? JSON.stringify({ kind: 'serial-open-v1', driver }) : `Receive-only ${driver} telemetry on ${source}`)
      const { messages, events } = 'device' in adapter ? adapter : adapter.protocol
      let heard = 0, noted = 0
      while (!stop.signal.aborted) {
        await delay(1000, undefined, { signal: stop.signal })
        const sample = adapter.read()
        // The vehicle's own words often explain why the link or a check failed, so print them first.
        if (!options.summary) for (const message of messages(heard)) { heard = message.sequence; await printAsync(JSON.stringify({ kind: 'vehicle-message-v1', ...message })) }
        for (const event of events(noted)) {
          noted = event.arrival
          // PX4 repeats its arming check for ground software. Those are not news to a reader.
          if (!options.summary && event.severity !== 'protocol') await printAsync(JSON.stringify({ kind: 'vehicle-event-v1', ...event, arguments: event.arguments.toHex() }))
        }
        if (!sample) throw new Error('Telemetry receiver unavailable')
        if (!options.summary) await printAsync(JSON.stringify(sample))
      }
    }
    catch (error) {
      if (stop.signal.aborted && error instanceof Error && error.name === 'AbortError') return
      process.exitCode = 1
      if (options.summary) {
        await printErrorAsyncSafe('Telemetry receiver unavailable')
      }
      else {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        const base = error instanceof Error ? error.message : 'Telemetry receiver unavailable'
        const hint = code === 'EACCES'
          ? ' (add your user to the dialout group and re-login)'
          : code === 'ENOENT'
            ? ' (check USB cable or run ./buddy x500:doctor)'
            : code === 'EBUSY'
              ? ' (close other apps using the port or disable ModemManager)'
              : ''
        await printErrorAsyncSafe(`${base}${hint}`)
      }
    }
    finally {
      try { adapter?.close() }
      catch {
        process.exitCode = 1
        await printErrorAsyncSafe('Unable to restore the telemetry serial port settings')
      }
      if (options.summary && adapter && 'device' in adapter) {
        try {
          const receipt = adapter.report()
          if (receipt.reason !== 'stopped' || !receipt.settingsRestored) process.exitCode = 1
          else if (process.exitCode !== 1 && [receipt.heartbeat, receipt.sysStatus, receipt.localPositionNed].some(row => row.meanHz === null)) process.exitCode = 2
          await printAsync(JSON.stringify(receipt))
        }
        catch { process.exitCode = 1 }
      }
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  },
})

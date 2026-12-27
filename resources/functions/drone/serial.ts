import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import type { AutopilotSessionOptions } from './drivers/session'
import type { AutopilotDriverId } from './drivers/profiles'
import type { VehicleEvent, VehicleEventCounts } from './drivers/vehicle-events'
import type { VehicleMessage } from './drivers/vehicle-messages'
import type { Telemetry } from './types'
import { createSerialStream } from './drivers/serial-stream'

export const telemetrySerialRates = [57600, 115200, 230400, 460800, 921600] as const

export interface SerialTelemetryOptions extends Omit<AutopilotSessionOptions, 'kind' | 'driver'> {
  device: string
  driver: AutopilotDriverId
  baud?: number
}

export interface SerialTelemetryReader {
  readonly device: string
  active(): boolean
  report(): ReturnType<ReturnType<typeof createSerialStream>['report']> & { baud: number, settingsRestored: boolean }
  liveStatus(): ReturnType<ReturnType<typeof createSerialStream>['liveStatus']>
  read(): Telemetry | undefined
  messages(after?: number): VehicleMessage[]
  events(after?: number): VehicleEvent[]
  eventCounts(): VehicleEventCounts
  close(): void
}

const sttyBin = existsSync('/usr/bin/stty') ? '/usr/bin/stty' : existsSync('/bin/stty') ? '/bin/stty' : 'stty'

function terminalSettings(fd: number, args: string[]): string {
  // The C locale keeps the report below in the words this file reads.
  const settings = spawnSync(sttyBin, args, { stdio: [fd, 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 4096 })
  if (settings.error || settings.status !== 0) {
    const detail = (settings.stderr ?? '').trim()
    throw new Error(detail ? `Serial port settings unavailable: ${detail}` : 'Serial port settings unavailable', { cause: settings.error })
  }
  return settings.stdout.trim()
}

/** Linux byte stream opened read-only. A lost device ends this session, even if its path reappears. */
export function openSerialTelemetry(options: SerialTelemetryOptions): SerialTelemetryReader {
  if (process.platform !== 'linux') throw new Error('Direct serial telemetry requires Linux')
  const { device, driver, baud = 115200 } = options
  if (!telemetrySerialRates.some(rate => rate === baud)) throw new RangeError('Unsupported serial baud rate')
  if (driver !== 'px4' && driver !== 'ardupilot') throw new TypeError('Unknown autopilot driver')
  if (typeof device !== 'string' || device.length > 512 || !/^\/dev\/[A-Za-z0-9_:@+.,/-]+$/.test(device) || device.split('/').some(part => part === '.' || part === '..')) throw new TypeError('Select an absolute Linux serial device under /dev')

  const path = realpathSync(device)
  if (!path.startsWith('/dev/')) throw new Error('Serial device resolves outside /dev')
  const expected = lstatSync(path)
  if (!expected.isCharacterDevice()) throw new Error('Serial path is not a character device')
  const buffer = Buffer.alloc(4096)
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY | constants.O_NOFOLLOW
  const settingsFd = openSync(path, flags)
  let stream: ReturnType<typeof createSerialStream> | undefined
  let readerFd: number | undefined
  let originalSettings: string | undefined
  let closed = false, settingsRestored = false
  let timer: ReturnType<typeof setInterval> | undefined

  function close(reason: 'transport-ended' | 'stopped' | 'protocol-fault' = 'stopped') {
    if (closed) return
    closed = true
    clearInterval(timer)
    stream?.close(reason)
    try {
      if (originalSettings) {
        try {
          terminalSettings(settingsFd, [originalSettings])
          settingsRestored = terminalSettings(settingsFd, ['-g']) === originalSettings
          if (!settingsRestored) throw new Error('Serial settings differ after restoration')
        }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          const causeCode = error instanceof Error && error.cause && typeof error.cause === 'object' && 'code' in error.cause ? String((error.cause as { code?: unknown }).code) : undefined
          const message = error instanceof Error ? error.message : ''
          if (code === 'EIO' || code === 'ENXIO' || code === 'ENOTTY' || code === 'EBADF' || code === 'ENODEV' || code === 'EPIPE' || code === 'ETIMEDOUT' || causeCode === 'ETIMEDOUT' || /Input\/output error|not a tty|inappropriate ioctl|bad file descriptor|device not configured|no such device|unable to perform|timed out/i.test(message)) {
            settingsRestored = false
          }
          else throw error
        }
      }
    }
    finally {
      try { if (readerFd !== undefined) closeSync(readerFd) }
      finally { closeSync(settingsFd) }
    }
  }

  function safeClose(reason: 'transport-ended' | 'stopped' | 'protocol-fault' = 'stopped') {
    try { close(reason) }
    catch { /* Detached or faulted endpoints may fail terminal setting restoration; descriptors are already closed. */ }
  }

  function poll() {
    if (!stream || !stream.active()) { safeClose(); return }
    // The nonblocking descriptor bounds the work per tick even when the peer floods the tty.
    for (let i = 0; i < 4; i++) {
      let count: number
      try {
        count = readSync(readerFd!, buffer, 0, buffer.length, null)
      }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') return
        safeClose('transport-ended')
        return
      }
      if (count === 0) { safeClose('transport-ended'); return }
      try {
        if (!stream.push(buffer.subarray(0, count))) { safeClose(); return }
      }
      catch {
        safeClose('protocol-fault')
        return
      }
    }
  }

  function drainStaleInput(fd: number) {
    // Discard any pre-stty bytes queued in the kernel tty input buffer at the old baud/line settings.
    let eintrRetries = 0
    for (let i = 0; i < 32; i++) {
      try {
        const drained = readSync(fd, buffer, 0, buffer.length, null)
        if (drained === 0) throw new Error('Serial device disconnected while opening')
      }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EINTR' && ++eintrRetries <= 16) { i--; continue }
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK') break
        throw error
      }
    }
  }

  function verifyDevice(fd: number) {
    const actual = fstatSync(fd)
    if (!actual.isCharacterDevice() || actual.dev !== expected.dev || actual.ino !== expected.ino || actual.rdev !== expected.rdev) throw new Error('Serial device changed while opening')
  }
  try {
    verifyDevice(settingsFd)
    const saved = terminalSettings(settingsFd, ['-g'])
    const savedParts = saved.split(':')
    if (savedParts.length < 2 || !savedParts.every(part => /^[0-9a-f]+$/i.test(part))) throw new Error('Serial port settings are invalid')
    originalSettings = saved
    terminalSettings(settingsFd, ['raw', '-echo', 'clocal', '-hupcl', '-crtscts', '-ixon', '-ixoff', 'cs8', '-parenb', '-cstopb', String(baud), 'min', '1', 'time', '0'])
    // GNU also prints the rate alone for `speed`. The stty in Ubuntu 26.04 refuses that, and both print it first for `-a`.
    if (/^speed (\d+) baud/.exec(terminalSettings(settingsFd, ['-a']))?.[1] !== String(baud)) throw new Error('Serial port did not apply requested baud rate')
    // A child can set its standard input to blocking. Give the reader its own open file description.
    readerFd = openSync(path, flags)
    verifyDevice(readerFd)
    drainStaleInput(readerFd)
    stream = createSerialStream(options)
    timer = setInterval(poll, 20)
    timer.unref()
  }
  catch (error) {
    try { close() }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Serial opening and cleanup failed') }
    throw error
  }
  const activeStream = stream!
  return {
    device,
    active: () => !closed && activeStream.active(),
    read: activeStream.read,
    liveStatus: activeStream.liveStatus,
    messages: activeStream.messages,
    events: activeStream.events,
    eventCounts: activeStream.eventCounts,
    close() { activeStream.active(); close() },
    report: () => ({ ...activeStream.report(), baud, settingsRestored }),
  }
}

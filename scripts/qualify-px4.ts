import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPx4Driver } from '../resources/functions/drone/drivers'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { syntheticSurveyItems, verifySyntheticSurvey } from '../resources/functions/drone/drivers/synthetic-survey'
import { decide, defaultLimits } from '../resources/functions/drone/safety'
import { checkDriverRecovery } from './driver-recovery-checks'
import { checkDriverServices } from './driver-service-checks'
import { fenceFlights, flyFencedMission } from './fence-flight'
import { flyUploadedMission } from './uploaded-mission-flight'
import { runDetachedCommand, spawnDetached } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

// Run inside a disposable Linux container with the trusted SIH build mounted read-only.
const revision = '935addf1d6bec6e955b155494a52e7eb4b750eb3'
const binary = '/sitl/bin/px4'
const sitlPort = 14580
assert.equal(process.platform, 'linux')
const services = process.argv.length === 3 && process.argv[2] === '--services'
const missionFlight = process.argv.length === 3 && process.argv[2] === '--mission'
const recovery = process.argv.length === 3 && process.argv[2] === '--recovery'
const fenced = process.argv.length === 3 ? fenceFlights.find(flight => process.argv[2] === `--fence=${flight}`) : undefined
assert(process.argv.length === 2 || services || missionFlight || fenced || recovery)
assert(process.getuid?.() !== 0)
assert.deepEqual(readdirSync('/sys/class/net'), ['lo'])
const image = readFileSync(binary)
assert(image.includes(Buffer.from(revision)), 'Expected the PX4 v1.18.0 source revision')
const firmware = createHash('sha256').update(image).digest('hex')

function ownsPort(pid: number) {
  const port = ':' + sitlPort.toString(16).toUpperCase()
  const rows = readFileSync('/proc/net/udp', 'utf8').trim().split('\n').map(row => row.trim().split(/\s+/))
    .filter(row => row[1]?.endsWith(port))
  if (rows.length !== 1 || readlinkSync('/proc/' + pid + '/exe') !== binary) return false
  const dir = '/proc/' + pid + '/fd'
  return readdirSync(dir).some(fd => {
    try { return readlinkSync(dir + '/' + fd) === 'socket:[' + rows[0]![9] + ']' }
    catch { return false }
  })
}

async function until(check: () => boolean, ms: number, reason: string) {
  const deadline = performance.now() + ms
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(reason)
    await Bun.sleep(25)
  }
}

async function refusal(request: Promise<unknown>, command: number, result: number) {
  await assert.rejects(request, (e: unknown) => e instanceof DriverProtocolError && e.code === 'rejected'
    && e.message === 'COMMAND_ACK rejected command ' + command + ', result ' + result)
  return { command, result }
}

// A servo gimbal that takes MAVLink requests and holds a compass direction. PX4 reads these at startup.
const gimbalSettings = { PX4_PARAM_MNT_MODE_IN: '4', PX4_PARAM_MNT_MODE_OUT: '0', PX4_PARAM_MNT_DO_STAB: '2' }
const simulate = (cwd: string, settings: Record<string, string> = {}) => spawnDetached(binary, ['-d', '/sitl/etc'], {
  cwd,
  env: { ...settings, HOME: cwd, PATH: '/sitl/bin:/usr/bin:/bin', PX4_SIM_MODEL: 'sihsim_quadx',
    PX4_HOME_LAT: '1', PX4_HOME_LON: '1', PX4_HOME_ALT: '10' },
  stdio: ['ignore', 2, 'inherit'],
})

async function qualifyRecovery(cwd: string) {
  const keys = mkdtempSync(join(tmpdir(), 'keys-'))
  try {
    const checked = await checkDriverRecovery({
      driver: 'px4', root: keys, options: { transport: 'udp', listenPort: 14540, sitlPort }, parameter: 'SIH_WIND_N', start: () => simulate(cwd),
    })
    return { evidence: 'disarmed-px4-sih-recovery', revision, firmware, arch: process.arch, ...checked, flightValidated: false, hardwareValidated: false }
  }
  finally { rmSync(keys, { recursive: true, force: true }) }
}

async function run(cwd: string) {
  if (recovery) return qualifyRecovery(cwd)
  const adapter = await createPx4Driver({ kind: 'sitl', listenPort: 14540, sitlPort })
  try {
    const sim = simulate(cwd, services ? gimbalSettings : {})
    try {
      const p = adapter.protocol
      await until(() => Number.isFinite(p.snapshot().lastHeartbeatAtMs), 15000, 'No PX4 heartbeat')
      function disarmed() {
        assert(ownsPort(sim.pid), 'Only the isolated PX4 process may own the simulator port')
        assert.equal(adapter.read()?.armed, false)
        assert.notEqual(adapter.read()?.mode, 'guided')
        assert(!p.faulted)
      }
      disarmed()
      const version = await p.discover()
      assert.equal(version.flightSoftwareVersion, 0x011200FF)
      assert(version.missionInt && !version.physicalCommands && version.parameterEncoding === 'bytewise')
      const airframe = await p.readParameter('SYS_AUTOSTART')
      assert(airframe.type === 6 && airframe.value === 10040)
      for (const [id, expected] of [['SIH_LOC_LAT0', 1], ['SIH_LOC_LON0', 1], ['SIH_LOC_H0', 10]] as const)
        assert.equal((await p.readParameter(id)).value, expected)
      const rates = [await p.setMessageRate(32, 5), await p.setMessageRate(1, 2)]
      if (missionFlight || fenced) {
        // PX4 refuses a remote heartbeat interval, so its own shell sets one the freshness limit accepts.
        const stream = await runDetachedCommand('/sitl/bin/px4-mavlink', ['stream', '-u', String(sitlPort), '-s', 'HEARTBEAT', '-r', '2'], { cwd, stdoutFd: 2, timeoutMs: 15_000 })
        assert(!stream.timedOut && stream.exitCode === 0, 'px4-mavlink timed out or failed')
        await Bun.sleep(10_000)
        disarmed()
        // The simulator's own position, read through its shell. The driver never sees it.
        const truth = async () => {
          const listener = await runDetachedCommand('/sitl/bin/px4-listener', ['vehicle_local_position_groundtruth'], { cwd, captureStdout: true, timeoutMs: 15_000 })
          const text = listener.stdout, north = /^\s*x: (-?[\d.]+)/m.exec(text), east = /^\s*y: (-?[\d.]+)/m.exec(text)
          assert(!listener.timedOut && listener.exitCode === 0 && north && east, text)
          return { north: Number(north[1]), east: Number(east[1]) }
        }
        const flight = fenced ? await flyFencedMission(adapter, 'px4', fenced, truth) : await flyUploadedMission(adapter, 'px4', truth)
        assert(ownsPort(sim.pid), 'Only the isolated PX4 process may own the simulator port')
        return { evidence: fenced ? 'px4-sih-fence' : 'px4-sih-uploaded-mission', revision, firmware, arch: process.arch, flightSoftwareVersion: version.flightSoftwareVersion, ...flight, photosCaptured: 0, hardwareValidated: false }
      }
      if (services) {
        await until(() => (adapter.read()?.batteryPercent ?? -1) >= 0, 15000, 'Missing simulated telemetry')
        const shell = async (state: string) => {
          const result = await runDetachedCommand('/sitl/bin/px4-logger', [state], { cwd, stdoutFd: 2, timeoutMs: 15_000 })
          assert(!result.timedOut && result.exitCode === 0, `px4-logger ${state} failed`)
        }
        const checked = await checkDriverServices(adapter, {
          root: cwd, parameter: { id: 'SIH_WIND_N', value: 0, atLeast: 500 }, mission: { home: false, keepsWaypointDetails: true }, repositionRefused: false, describesParameters: true, gimbal: 'claimed', startsWithDate: true,
          async corrections(messages, relay) {
            // PX4 hands a message to its GNSS driver in blocks of 300 bytes. Its shell shows the last block.
            const seen = []
            for (const message of messages) {
              relay(message)
              await Bun.sleep(500)
              const listener = await runDetachedCommand('/sitl/bin/px4-listener', ['rtcm_corrections'], { cwd, captureStdout: true, timeoutMs: 15_000 })
              const text = listener.stdout, length = Number(/^\s*len: (\d+)/m.exec(text)?.[1]), data = /^\s*data: \[([\d, ]+)\]/m.exec(text)?.[1]?.split(',').map(Number)
              assert(!listener.timedOut && listener.exitCode === 0 && data, text)
              const start = Math.floor((message.length - 1) / 300) * 300
              assert.deepEqual(data.slice(0, length), [...message.subarray(start)], `Message of ${message.length} bytes`)
              seen.push({ bytes: message.length, lastBlock: length })
            }
            return seen
          },
          async otherClient() {
            // PX4's ground station link, beside the onboard link the driver uses.
            const other = await createPx4Driver({ kind: 'sitl', listenPort: 14550, sitlPort: 18570 })
            await until(() => Number.isFinite(other.protocol.snapshot().lastHeartbeatAtMs), 5000, 'No heartbeat on the second link')
            await other.protocol.discover()
            return other
          },
          logFolder: 'log', logName: /\.ulg$/, logPrefix: '@MAV_LOG',
          async record() { await shell('on'); await Bun.sleep(5000); await shell('off') },
        })
        disarmed()
        if (checked.failures.length) process.exitCode = 1
        return { evidence: 'disarmed-px4-sih-services', revision, firmware, arch: process.arch, flightSoftwareVersion: version.flightSoftwareVersion, ...checked, flightValidated: false, hardwareValidated: false }
      }
      const heartbeatRate = await refusal(p.setMessageRate(0, 2), 511, 4)
      await until(() => {
        const sample = adapter.read()
        return !!sample && sample.batteryPercent >= 0 && performance.now() - sample.receivedAtMs <= defaultLimits.maxTelemetryAgeMs
      }, 15000, 'Missing fresh simulated telemetry')
      function measure() {
        const cadence = adapter.telemetryWindow()
        assert(cadence.elapsedMs >= 10000)
        const streams = [cadence.heartbeat, cadence.localPosition, cadence.systemStatus]
        for (const s of streams) assert(s.frames > 1 && s.maxGapMs <= driverProtocolLimits.heartbeatMs)
        return { cadence, withinFreshnessBudget: streams.every(s => s.maxGapMs <= defaultLimits.maxTelemetryAgeMs) }
      }
      async function local(args: string[]) {
        const command = await runDetachedCommand(args[0]!, args.slice(1), { cwd, captureStdout: true, timeoutMs: 15_000 })
        assert(!command.timedOut && command.exitCode === 0, command.stdout)
        return command.stdout
      }
      async function observe() {
        const text = await local(['/sitl/bin/px4-listener', 'offboard_control_mode'])
        const match = /timestamp: (\d+) \(([\d.]+) seconds ago\)/.exec(text)
        assert(match && Number(match[2]) < 0.5, text)
        assert.deepEqual(text.match(/\w+: True/g), ['velocity: True'])
        return { velocity: true, timestampUs: Number(match[1]), ageSeconds: Number(match[2]) }
      }
      adapter.startTelemetryWindow()
      await Bun.sleep(10000)
      const baseline = measure()
      disarmed()
      // The remote rate command was refused. Exercise a separate PX4-local configuration explicitly.
      await local(['/sitl/bin/px4-mavlink', 'stream', '-u', String(sitlPort), '-s', 'HEARTBEAT', '-r', '2'])
      // PX4 starts in Hold. The driver never prepares Offboard while the autopilot has control, so the
      // simulated pilot takes over first. Production code has no command for this.
      assert.equal(adapter.read()?.mode, 'auto')
      assert.equal(adapter.primeOffboard().ready, false)
      await local(['/sitl/bin/px4-commander', 'mode', 'altctl'])
      await until(() => adapter.read()?.mode === 'manual', 5000, 'Simulated pilot did not take over')
      const preparation = { refusedInHold: true, localMode: 'altctl' }
      await Bun.sleep(1000)
      adapter.startTelemetryWindow()
      const observations = []
      for (let i = 0; i < 50; i++) {
        assert.equal(adapter.read()?.armed, false)
        const prime = adapter.primeOffboard()
        if (i > 10 && !prime.ready) {
          const sample = adapter.read()
          assert.fail(JSON.stringify({ step: i, reason: prime.reason, ageMs: sample && performance.now() - sample.receivedAtMs, batteryPercent: sample?.batteryPercent, mode: sample?.mode, fault: p.snapshot().fault, cadence: adapter.telemetryWindow() }))
        }
        await Bun.sleep(200)
        if (i === 20 || i === 49) observations.push(await observe())
      }
      const configured = measure()
      assert(configured.withinFreshnessBudget, JSON.stringify(configured))
      assert(observations[1]!.timestampUs > observations[0]!.timestampUs)
      disarmed()
      const before = await p.readParameter('SIH_WIND_N')
      assert(before.type === 9 && before.value === 0)
      const changed = await p.writeParameter(before.id, 0.25, before.type)
      assert.equal(changed.value, 0.25)
      const restored = await p.writeParameter(before.id, before.value, before.type)
      assert.equal(restored.value, before.value)
      disarmed()
      const accepted = await p.uploadMission(syntheticSurveyItems('px4'))
      assert.deepEqual(accepted, { count: 48, accepted: true })
      const returned = await p.downloadMission()
      const surveyTransfer = { ...verifySyntheticSurvey('px4', returned), accepted, returned }
      await assert.rejects(p.resumeMission(1), (e: unknown) => e instanceof DriverProtocolError && e.code === 'unavailable')
      const resume = 'refused-while-disarmed'
      disarmed()
      process.kill(sim.pid, 'SIGSTOP')
      await until(() => p.faulted, 3000, 'Heartbeat did not expire')
      const lastHeartbeatAgeMs = performance.now() - p.snapshot().lastHeartbeatAtMs
      assert(lastHeartbeatAgeMs > driverProtocolLimits.heartbeatMs)
      assert.equal(p.snapshot().fault, 'Autopilot heartbeat expired')
      assert.equal(adapter.read()?.positionHealthy, false)
      const decision = decide({ nowMs: performance.now(), enabled: true, telemetry: adapter.read(), targetId: 'fixture',
        behavior: { name: 'unreachable', velocity: () => { throw new Error('Behavior called after loss') } } })
      assert.equal(decision.kind, 'release')
      await assert.rejects(p.readParameter(before.id), (e: unknown) => e instanceof DriverProtocolError && e.code === 'transport-lost')
      return { evidence: 'disarmed-px4-sih-udp', revision, firmware, arch: process.arch, flightSoftwareVersion: version.flightSoftwareVersion,
        airframe, rates, heartbeatRate, baseline, configured, preparation, observations, before, changed, restored, surveyTransfer, resume,
        silence: { lastHeartbeatAgeMs, fault: p.snapshot().fault, decision }, flightValidated: false, hardwareValidated: false }
    }
    finally { reapProcessGroup(sim, 'SIGKILL'); await sim.exited }
  }
  finally { adapter.close() }
}

const cwd = mkdtempSync(join(tmpdir(), 'px4-'))
try { console.log(JSON.stringify(await run(cwd), null, 2)) }
finally { rmSync(cwd, { recursive: true, force: true }) }

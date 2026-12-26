import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArduPilotDriver, downloadVehicleFile } from '../resources/functions/drone/drivers'
import { syntheticSurveyItems, syntheticSurveyLane, syntheticSurveyPair, verifySyntheticSurvey } from '../resources/functions/drone/drivers/synthetic-survey'
import { observeSurveyPass } from '../resources/functions/drone/drivers/survey-pass'
import { defaultLimits, decide } from '../resources/functions/drone/safety'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { fenceFlights, flyFencedMission } from './fence-flight'
import { flyTurns, turnDirections } from './turns-flight'
import { flyUploadedMission } from './uploaded-mission-flight'
import { checkDriverRecovery } from './driver-recovery-checks'
import { checkDriverServices } from './driver-service-checks'
import { spawnDetached } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

// Pinned Linux SITL only. No configurable remote, device, firmware or mission.
// ArduPilot replaced its published binary with a rebuild of the same commit on 19 December 2026.
// Accept the original file or a build of that commit, and always report the hash that ran.
const published = '0cab7ddc9e9f1ef7f7c88138fcf925824fb952eb15e4f69cd6c8ef9210e25bf0'
const revision = 'd9c5097c3d8333435712ffed86bca8ce00c4bb46'
const defaults = '5e01345b45d1c6190b28bece5638bbdd4cf1cce35e05bbbf480ab24d2b51aa0e'
assert.equal(process.platform, 'linux')
assert(process.getuid?.() !== 0)
assert.deepEqual(readdirSync('/sys/class/net'), ['lo'])
const surveyPass = process.argv.length === 3 && process.argv[2] === '--survey-pass'
const pair = process.argv.length === 3 ? /^--survey-pair=([1-9]|1[0-2])$/.exec(process.argv[2]!) : null
const services = process.argv.length === 3 && process.argv[2] === '--services'
const missionFlight = process.argv.length === 3 && process.argv[2] === '--mission'
const turnsFlight = process.argv.length === 3 ? turnDirections.find(direction => process.argv[2] === `--turns=${direction}`) : undefined
const recovery = process.argv.length === 3 && process.argv[2] === '--recovery'
const fenced = process.argv.length === 3 ? fenceFlights.find(flight => process.argv[2] === `--fence=${flight}`) : undefined
assert(process.argv.length === 2 || surveyPass || pair || services || missionFlight || turnsFlight || fenced || recovery)
const root = mkdtempSync(join(tmpdir(), 'copter-'))
function stage(name: string, digest: string) {
  const bytes = readFileSync(name)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
  writeFileSync(join(root, name), bytes, { flag: 'wx', mode: 0o700 })
}
function stageFirmware() {
  const bytes = readFileSync('arducopter'), digest = createHash('sha256').update(bytes).digest('hex')
  const receiptDigest = existsSync('arducopter.sha256') ? readFileSync('arducopter.sha256', 'utf8').trim() : null
  const matchesReceipt = receiptDigest !== null && /^[a-f0-9]{64}$/.test(receiptDigest) && digest === receiptDigest && bytes.includes(Buffer.from(revision.slice(0, 8)))
  const matchesFullRevision = bytes.includes(Buffer.from(revision))
  assert(digest === published || matchesReceipt || matchesFullRevision, 'Expected the pinned ArduPilot release digest or verified build receipt')
  writeFileSync(join(root, 'arducopter'), bytes, { flag: 'wx', mode: 0o700 })
  return digest
}
async function waitFor(check: () => boolean, timeout: number, reason: string) {
  const start = performance.now()
  while (!check()) {
    if (performance.now() - start > timeout) throw new Error(reason)
    await Bun.sleep(25)
  }
}

function ownsSimulatorSocket(pid: number, clientPort?: number) {
  const rows = readFileSync('/proc/net/tcp', 'utf8').trim().split('\n').map(row => row.trim().split(/\s+/))
  const listeners = rows.filter(row => clientPort === undefined
    ? row[3] === '0A' && row[1]?.endsWith(':1680')
    : row[3] === '01' && row[1] === '0100007F:1680' && row[2] === '0100007F:' + clientPort.toString(16).padStart(4, '0').toUpperCase())
  if (listeners.length !== 1) return false
  const dir = '/proc/' + pid + '/fd'
  return readdirSync(dir).some(fd => {
    try { return readlinkSync(join(dir, fd)) === 'socket:[' + listeners[0]![9] + ']' }
    catch { return false } // The firmware can close descriptors during startup.
  })
}

/** The last fragment counts in an ArduPilot log. Every record's length comes from the log's own format entries. */
function correctionFragments(log: Buffer) {
  const lengths = new Map([[128, 89]])
  let accuracy = -1, last: { used: number, discarded: number } | null = null
  for (let at = 0; at + 3 <= log.length;) {
    assert(log[at] === 0xA3 && log[at + 1] === 0x95, `Unreadable log record at ${at}`)
    const type = log[at + 2]!, length = lengths.get(type)
    assert(length, `Undescribed log record ${type}`)
    if (at + length > log.length) break
    if (type === 128) {
      lengths.set(log[at + 3]!, log[at + 4]!)
      if (log.toString('latin1', at + 5, at + 9).replaceAll('\0', '') === 'GPA') {
        accuracy = log[at + 3]!
        // The field is full in this version, so nothing ends the text.
        assert(log.toString('latin1', at + 25, at + 89).replaceAll('\0', '').endsWith(',RTCMFU,RTCMFD'))
      }
    }
    // Both counts are the last fields.
    else if (type === accuracy) last = { used: log.readUInt16LE(at + length - 4), discarded: log.readUInt16LE(at + length - 2) }
    at += length
  }
  assert(last, 'The log has no GPS accuracy record')
  return last
}

async function qualifyServices(adapter: Awaited<ReturnType<typeof createArduPilotDriver>>) {
  const p = adapter.protocol
  const checked = await checkDriverServices(adapter, {
    root, parameter: { id: 'SIM_WIND_SPD', value: 0, atLeast: 500 }, mission: { home: true, keepsWaypointDetails: false }, repositionRefused: true, describesParameters: false, gimbal: 'open', startsWithDate: false,
    logFolder: 'logs', logName: /^\d+\.BIN$/, logPrefix: '/logs',
    async corrections(messages, relay) {
      for (const message of messages) { relay(message); await Bun.sleep(200) }
      await this.record()
      await Bun.sleep(3000)
      // ArduPilot logs how many fragments became whole messages. A message in one packet is not counted.
      const folder = join(root, 'logs'), name = readdirSync(folder).filter(file => this.logName.test(file)).sort().at(-1)!
      const { used, discarded } = correctionFragments(readFileSync(join(folder, name)))
      assert.deepEqual({ used, discarded }, { used: 2 + 3 + 4, discarded: 0 })
      return { bytes: messages.map(message => message.length), fragmentsUsed: used, fragmentsDiscarded: discarded }
    },
    async otherClient() {
      // The simulator's second serial port, which it opens on its own.
      const other = await createArduPilotDriver({ transport: 'tcp', kind: 'sitl', port: 5762 })
      await waitFor(() => Number.isFinite(other.protocol.snapshot().lastHeartbeatAtMs), 5000, 'No heartbeat on the second port')
      await other.protocol.discover()
      return other
    },
    async record() {
      const before = await p.readParameter('LOG_DISARMED')
      await p.writeParameter(before.id, 1, before.type)
      await Bun.sleep(5000)
      await p.writeParameter(before.id, before.value, before.type)
    },
  })
  // ArduPilot builds this table while it is read. It starts with a fixed number and its counts.
  const parts: Uint8Array[] = [], copy = await downloadVehicleFile(p, '@PARAM/param.pck', bytes => { parts.push(bytes) }), head = Buffer.concat(parts)
  assert(!copy.verified && head.readUInt16LE(0) === 0x671B && head.readUInt16LE(2) > 500)
  return { ...checked, generatedFile: { ...copy, parameters: head.readUInt16LE(2) } }
}

async function qualifyRecovery(firmware: string) {
  const keys = mkdtempSync(join(tmpdir(), 'keys-'))
  try {
    // ArduPilot trusts its first port, meant for USB, even without a valid signature. A telemetry
    // link uses another port, so this uses the second one.
    const checked = await checkDriverRecovery({
      driver: 'ardupilot', root: keys, options: { transport: 'tcp', port: 5762 }, parameter: 'SIM_WIND_SPD',
      start: () => spawnDetached(join(root, 'arducopter'), ['--defaults', 'copter.parm', '--model', 'quad', '--home=1,1,10,0',
        '--serial0=tcp:5760', '--serial1=tcp:5762'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }),
    })
    return { evidence: 'disarmed-arducopter-sitl-recovery', revision, firmware, defaults, ...checked, flightValidated: false, hardwareValidated: false }
  }
  finally { rmSync(keys, { recursive: true, force: true }) }
}

async function run() {
  const firmware = stageFirmware()
  stage('copter.parm', defaults)
  if (recovery) return qualifyRecovery(firmware)
  // A camera mount moved by three servos, as ArduPilot's own simulator tests set one up. The date may
  // come from this client only, because the simulated GPS would otherwise set it first.
  if (services) writeFileSync(join(root, 'mount.parm'), 'MNT1_TYPE 1\nSERVO9_FUNCTION 8\nSERVO10_FUNCTION 7\nSERVO11_FUNCTION 6\nBRD_RTC_TYPES 2\n', { flag: 'wx' })
  const sim = spawnDetached(join(root, 'arducopter'), ['--defaults', services ? 'copter.parm,mount.parm' : 'copter.parm', '--model', 'quad',
    '--home=1,1,10,0', '--serial0=tcp:5760:wait'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  try {
    await waitFor(() => {
      assert.equal(sim.exitCode, null, 'Simulator exited before opening TCP')
      return ownsSimulatorSocket(sim.pid)
    }, 10000, 'Simulator listener unavailable')
    const adapter = await createArduPilotDriver({ transport: 'tcp', kind: 'sitl', port: 5760 })
    try {
      const p = adapter.protocol
      await waitFor(() => Number.isFinite(p.snapshot().lastHeartbeatAtMs), 5000, 'No simulator heartbeat')
      const version = await p.discover()
      assert.equal(version.flightSoftwareVersion, 0x040703FF)
      assert(version.missionInt && !version.physicalCommands)
      const rates = [await p.setMessageRate(32, 5), await p.setMessageRate(1, 2), await p.setMessageRate(0, 2)]
      await waitFor(() => {
        const state = adapter.read()
        assert(state && !state.armed && !p.snapshot().fault)
        return state.batteryPercent >= 0 && performance.now() - state.receivedAtMs <= 1500
      }, 90000, 'No fresh simulated battery and local position')
      adapter.startTelemetryWindow()
      await Bun.sleep(10000)
      const cadence = adapter.telemetryWindow()
      assert(cadence.elapsedMs >= 10000)
      for (const stream of [cadence.heartbeat, cadence.localPosition, cadence.systemStatus]) {
        assert(stream.frames > 1 && stream.hz !== null && stream.maxGapMs <= driverProtocolLimits.heartbeatMs)
      }
      const withinFreshnessBudget = Math.max(cadence.heartbeat.maxGapMs, cadence.localPosition.maxGapMs,
        cadence.systemStatus.maxGapMs) <= defaultLimits.maxTelemetryAgeMs
      assert(withinFreshnessBudget, JSON.stringify(cadence))
      if (services) {
        const checked = await qualifyServices(adapter)
        if (checked.failures.length) process.exitCode = 1
        return { evidence: 'disarmed-arducopter-sitl-services', revision, firmware, defaults, flightSoftwareVersion: version.flightSoftwareVersion, ...checked, flightValidated: false, hardwareValidated: false }
      }
      if (missionFlight || turnsFlight || fenced) {
        assert(ownsSimulatorSocket(sim.pid, adapter.localPort), 'Connected peer must be the pinned simulator')
        const flight = fenced ? await flyFencedMission(adapter, 'ardupilot', fenced) : turnsFlight ? await flyTurns(adapter, turnsFlight) : await flyUploadedMission(adapter, 'ardupilot')
        return { evidence: fenced ? 'arducopter-sitl-fence' : turnsFlight ? 'arducopter-sitl-turns' : 'arducopter-sitl-uploaded-mission', revision, firmware, defaults, flightSoftwareVersion: version.flightSoftwareVersion, ...flight, photosCaptured: 0, hardwareValidated: false }
      }
      if (surveyPass || pair) {
        assert(ownsSimulatorSocket(sim.pid, adapter.localPort), 'Connected peer must be the pinned simulator')
        const lanes = pair ? syntheticSurveyPair(Number(pair[1])) : [syntheticSurveyLane()]
        let minimumBatteryPercent = 100
        const current = () => {
          const t = adapter.read()
          assert(t && t.positionHealthy && !p.faulted && t.batteryPercent >= defaultLimits.minBatteryPercent)
          minimumBatteryPercent = Math.min(minimumBatteryPercent, t.batteryPercent)
          if (pair) assert(minimumBatteryPercent >= 30, 'Campaign battery reserve')
          const age = performance.now() - t.receivedAtMs
          assert(age >= 0 && age <= defaultLimits.maxTelemetryAgeMs, 'Stale SITL telemetry at ' + age + ' ms, window ' + JSON.stringify(adapter.telemetryWindow()))
          assert(Math.hypot(t.position.north, t.position.east) < (pair ? 24 : 18) && Math.abs(t.position.down) < 15)
          return t
        }
        assert(!current().armed)
        await p.setMode('guided')
        await waitFor(() => current().mode === 'guided', 3000, 'Guided unavailable')
        console.error('SITL guided')
        await p.arm()
        await waitFor(() => current().armed, 3000, 'Simulator did not arm')
        console.error('SITL armed')
        await p.takeOff(12)
        const flying = () => {
          const t = current()
          assert(t.armed && t.mode === 'guided', 'Lost simulated Guided authority')
          return t
        }
        await waitFor(() => Math.abs(flying().position.down + 12) < 0.3, 25000, 'Takeoff incomplete')
        console.error('SITL airborne')
        async function leg(goal: number[], speed: number, deadline: number, track?: ReturnType<typeof observeSurveyPass>) {
          const origin = flying().position
          const dn = goal[0]! - origin.north, de = goal[1]! - origin.east
          const length = Math.hypot(dn, de)
          assert(length > 1)
          const start = performance.now()
          let stable = 0, iterations = 0, lastFrame = -1, maxCrossTrackM = 0, maxAltitudeErrorM = 0
          while (performance.now() - start < deadline) {
            const t = flying()
            const { north, east, down } = t.position
            const n = goal[0]! - north, e = goal[1]! - east, d = goal[2]! - down
            const range = Math.hypot(n, e)
            const scale = Math.min(0.7, speed / Math.max(range, 0.001))
            maxCrossTrackM = Math.max(maxCrossTrackM, Math.abs(de * n - dn * e) / length)
            maxAltitudeErrorM = Math.max(maxAltitudeErrorM, Math.abs(d))
            assert(maxCrossTrackM < 1 && maxAltitudeErrorM < 1)
            adapter.send({ kind: 'velocity', reason: 'SITL survey', velocity: { north: n * scale, east: e * scale, down: d * 0.5 } })
            iterations++
            const frame = adapter.telemetryWindow().localPosition.frames
            track?.record(frame, performance.now() - start, t.position)
            if (frame !== lastFrame) stable = range < 0.25 && Math.abs(d) < 0.25 && Math.hypot(t.velocity.north, t.velocity.east) < 0.2 ? stable + 1 : 0
            lastFrame = frame
            if (stable >= 5) return { elapsedMs: performance.now() - start, iterations, maxCrossTrackM, maxAltitudeErrorM, end: t.position }
            await Bun.sleep(100)
          }
          throw new Error('Incomplete SITL leg')
        }
        const passes = []
        for (const lane of lanes) {
          const approach = await leg(lane.fromM, 1.5, 30000)
          const track = observeSurveyPass(lane)
          const pass = await leg(lane.toM, lane.speedMps, lane.lengthM === 40 ? 95000 : 65000, track)
          const observations = track.finish()
          passes.push({ lane, approach, pass, observations })
          console.error('SITL completed', lane.id, minimumBatteryPercent)
        }
        const back = await leg([0, 0, -12], 1.5, 30000)
        console.error('SITL return', back.end)
        await p.setMode('land')
        await waitFor(() => current().mode === 'land', 3000, 'Land unavailable')
        await waitFor(() => !current().armed, 50000, 'No automatic disarm')
        const landed = current()
        assert(Math.abs(landed.position.down) < 1 && Math.hypot(landed.position.north, landed.position.east) < 1)
        const result = { firmware, defaults, cadence, back, landed, minimumBatteryPercent, photosCaptured: 0, hardwareValidated: false }
        if (pair) return { evidence: 'arducopter-sitl-survey-pair', pair: Number(pair[1]), passes, ...result }
        return { evidence: 'arducopter-sitl-guided-survey-pass', ...passes[0], ...result }
      }
      const before = await p.readParameter('SIM_WIND_SPD')
      assert.equal(before.index, null)
      assert.equal(before.type, 9)
      assert.equal(before.value, 0)
      const changed = await p.writeParameter(before.id, 0.25, before.type)
      assert.equal(changed.value, 0.25)
      const restored = await p.writeParameter(before.id, before.value, before.type)
      assert.equal(restored.value, before.value)
      const point = { command: 16, frame: 6, latitudeDeg: 1.0001, longitudeDeg: 1, altitudeM: 12,
        holdSeconds: 0, acceptanceRadiusM: 0, passRadiusM: 0, yawDeg: 0 } as const
      const upload = await p.uploadMission([{ ...point, frame: 5, latitudeDeg: 1, altitudeM: 10 }, point])
      const items = await p.downloadMission()
      assert.deepEqual(upload, { count: 2, accepted: true })
      assert.equal(items.length, 2)
      const home = items[0]!
      assert(home.command === 16)
      assert.equal(home.frame, 5)
      assert(Math.abs(home.latitudeDeg - 1) < 0.0001 && Math.abs(home.longitudeDeg - 1) < 0.0001 && Math.abs(home.altitudeM - 10) < 2)
      assert.deepEqual(items[1], point)
      await assert.rejects(p.resumeMission(1), (e: unknown) => e instanceof DriverProtocolError
        && e.code === 'rejected' && e.message === 'COMMAND_ACK rejected command 193, result 4')
      assert.equal(adapter.read()?.armed, false)
      const survey = syntheticSurveyItems('ardupilot')
      const accepted = await p.uploadMission(survey)
      assert.deepEqual(accepted, { count: survey.length, accepted: true })
      const returned = await p.downloadMission()
      const surveyTransfer = { ...verifySyntheticSurvey('ardupilot', returned), accepted, returned }
      assert.equal(adapter.read()?.armed, false)
      // Freeze the simulator with its socket open. No FIN, RST or final command should be needed.
      process.kill(sim.pid, 'SIGSTOP')
      await waitFor(() => adapter.transportSnapshot().state === 'failed', 3000, 'Silent peer still available')
      const lastHeartbeatAgeMs = performance.now() - p.snapshot().lastHeartbeatAtMs
      assert(lastHeartbeatAgeMs > driverProtocolLimits.heartbeatMs)
      assert.equal(p.snapshot().fault, 'Autopilot heartbeat expired')
      assert.equal(adapter.read(), undefined)
      const decision = decide({ nowMs: performance.now(), enabled: true, telemetry: adapter.read(), targetId: 'fixture',
        behavior: { name: 'unreachable', velocity: () => { throw new Error('Behavior called after loss') } } })
      assert.equal(decision.kind, 'release')
      await assert.rejects(p.readParameter(before.id), (e: unknown) => e instanceof DriverProtocolError && e.code === 'transport-lost')
      const silence = { lastHeartbeatAgeMs, fault: p.snapshot().fault, decision }
      return { evidence: 'disarmed-arducopter-sitl-tcp', firmware, defaults, flightSoftwareVersion: version.flightSoftwareVersion,
        rates, cadence, withinFreshnessBudget, silence, surveyTransfer, before, changed, restored, upload, items, resume: 'rejected-193-result-4', flightValidated: false, hardwareValidated: false }
    }
    finally { adapter.close() }
  }
  finally { reapProcessGroup(sim, 'SIGKILL'); await sim.exited }
}
try { console.log(JSON.stringify(await run())) }
finally { rmSync(root, { recursive: true, force: true }) }

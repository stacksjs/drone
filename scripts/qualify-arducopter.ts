import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createArduPilotDriver } from '../resources/functions/drone/drivers'
import { syntheticSurveyItems, verifySyntheticSurvey } from '../resources/functions/drone/drivers/arducopter-survey'
import { defaultLimits, decide } from '../resources/functions/drone/safety'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'

// Pinned Linux SITL only. No configurable remote, device, firmware or mission.
const firmware = '0cab7ddc9e9f1ef7f7c88138fcf925824fb952eb15e4f69cd6c8ef9210e25bf0'
const defaults = '5e01345b45d1c6190b28bece5638bbdd4cf1cce35e05bbbf480ab24d2b51aa0e'
assert.equal(process.platform, 'linux')
assert(process.getuid?.() !== 0)
assert.deepEqual(readdirSync('/sys/class/net'), ['lo'])
const root = mkdtempSync('/tmp/copter-')
function stage(name: string, digest: string) {
  const bytes = readFileSync(name)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest)
  writeFileSync(join(root, name), bytes, { flag: 'wx', mode: 0o700 })
}
async function waitFor(check: () => boolean, timeout: number, reason: string) {
  const start = performance.now()
  while (!check()) {
    if (performance.now() - start > timeout) throw new Error(reason)
    await Bun.sleep(25)
  }
}

function ownsListener(pid: number) {
  const rows = readFileSync('/proc/net/tcp', 'utf8').trim().split('\n').map(row => row.trim().split(/\s+/))
  const listeners = rows.filter(row => row[3] === '0A' && row[1]?.endsWith(':1680'))
  if (listeners.length !== 1) return false
  const dir = '/proc/' + pid + '/fd'
  return readdirSync(dir).some(fd => {
    try { return readlinkSync(join(dir, fd)) === 'socket:[' + listeners[0]![9] + ']' }
    catch { return false } // The firmware can close descriptors during startup.
  })
}

async function run() {
  stage('arducopter', firmware)
  stage('copter.parm', defaults)
  const sim = Bun.spawn([join(root, 'arducopter'), '--defaults', 'copter.parm', '--model', 'quad',
    '--home=1,1,10,0', '--serial0=tcp:5760:wait'], { cwd: root, stdout: 'ignore', stderr: 'inherit' })
  try {
    await waitFor(() => {
      assert.equal(sim.exitCode, null, 'Simulator exited before opening TCP')
      return ownsListener(sim.pid)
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
      assert.equal(home.frame, 5)
      assert(Math.abs(home.latitudeDeg - 1) < 0.0001 && Math.abs(home.longitudeDeg - 1) < 0.0001 && Math.abs(home.altitudeM - 10) < 2)
      assert.deepEqual(items[1], point)
      await assert.rejects(p.resumeMission(1), (e: unknown) => e instanceof DriverProtocolError
        && e.code === 'rejected' && e.message === 'COMMAND_ACK rejected command 193, result 4')
      assert.equal(adapter.read()?.armed, false)
      const survey = syntheticSurveyItems()
      const accepted = await p.uploadMission(survey)
      assert.deepEqual(accepted, { count: survey.length, accepted: true })
      const returned = await p.downloadMission()
      const surveyTransfer = { ...verifySyntheticSurvey(returned), accepted, returned }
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
  finally { sim.kill('SIGKILL'); await sim.exited }
}
try { console.log(JSON.stringify(await run())) }
finally { rmSync(root, { recursive: true, force: true }) }

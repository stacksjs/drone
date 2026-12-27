import { createController, follow } from '../resources/functions/drone'
import { createUdpAdapter } from '../resources/functions/drone/udp'

const cliArgs = process.argv.slice(2)
if (cliArgs.length !== 1 || cliArgs[0] !== '--enable-sitl') {
  console.error('Use --enable-sitl (and no other flags) only with a local ArduCopter simulator. Never forward this endpoint to hardware.')
  process.exit(1)
}

const adapter = await createUdpAdapter({ kind: 'sitl', listenPort: 14551 })
const controller = createController(adapter, follow({ distanceMeters: 10, altitudeMeters: 12, gain: 0.5 }), { targetId: 'simulated-pilot' })
const started = performance.now()
console.log('SITL demo: 30 seconds, target 20 m north of EKF origin. Pilot must select Guided and take off in the simulator.')
let stopped = false
const timer = setInterval(() => {
  try {
    const nowMs = performance.now()
    controller.setTarget({ id: 'simulated-pilot', position: { north: 20, east: 0, down: 0 }, headingRadians: 0, confidence: 1, accuracyMeters: 0, receivedAtMs: nowMs })
    controller.enable(nowMs, 500)
    const decision = controller.tick(nowMs)
    console.log(JSON.stringify(decision))
    if (decision.kind === 'release' || nowMs - started >= 30000) shutdown()
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    shutdown()
  }
}, 200)

function shutdown() {
  if (stopped) return
  stopped = true
  clearInterval(timer)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.off(signal, shutdown)
  controller.disable()
  controller.close()
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, shutdown)

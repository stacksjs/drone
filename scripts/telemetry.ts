import { parseArgs } from 'node:util'
import { createUdpAdapter } from '../resources/functions/drone/udp'

const { values } = parseArgs({ args: process.argv.slice(2), strict: true, allowPositionals: false, options: { help: { type: 'boolean', short: 'h' } } })
if (values.help) {
  console.log('Usage: bun scripts/telemetry.ts\nListens for receive-only telemetry on 127.0.0.1:14551.')
  process.exit(0)
}

const adapter = await createUdpAdapter({ kind: 'telemetry-only', listenPort: 14551 })
console.log('Receive-only telemetry on 127.0.0.1:14551. No flight commands are transmitted.')
const timer = setInterval(() => console.log(JSON.stringify(adapter.read())), 1000)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { clearInterval(timer); adapter.close(); process.exitCode = 0 })
}

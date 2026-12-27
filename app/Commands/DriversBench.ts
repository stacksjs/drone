import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { runDriverProtocolBench } from '../../resources/functions/drone/drivers/bench'
import { optionalBooleanOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
export default defineCommand({
  name: 'drivers:bench',
  description: 'Exercise acknowledged commands, parameters and missions against a scripted local protocol peer',
  options: {
    '--driver <name>': { description: 'ardupilot or px4', default: 'ardupilot' },
    '--transport <name>': { description: 'udp or tcp loopback peer', default: 'udp' },
    '--drop-first-ack': 'Deliberately drop the first message-rate ACK to exercise retry',
    '--signed': 'Use a public fixture key to test required MAVLink 2 signatures',
  },
  async handle(options) {
    try {
      const driver = requireStringOption(options.driver ?? 'ardupilot', 'Select --driver ardupilot or px4')
      const transport = requireStringOption(options.transport ?? 'udp', 'Select --transport udp or tcp')
      const signed = optionalBooleanOption(options.signed, 'Invalid --signed flag')
      const dropFirstAck = optionalBooleanOption(options.dropFirstAck, 'Invalid --drop-first-ack flag')
      const result = await runDriverProtocolBench({ driver: driver as AutopilotDriverId, transport: transport as 'udp' | 'tcp', signed, dropFirstAck })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(result, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})

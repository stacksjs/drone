import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { createOpenFarmingClient, createSetupCode, droneKey, payloads } from '../../resources/functions/drone/openfarming/client'

export default defineCommand({
  name: 'openfarming:connect <keyFile>',
  description: 'Announce this drone to Open Farming, so that its recordings can be sent there',
  options: {
    '--serial <number>': 'The serial number of the drone',
    '--model <name>': 'What the drone is called by its maker',
    '--payload <payload>': `What it carries: ${payloads.join(', ')}. Defaults to rgb`,
    '--battery <percent>': 'Charge of the battery now',
    '--code <code>': 'The setup code printed on the drone. Without one a new code is made and shown',
    '--url <url>': 'Address of Open Farming, defaults to https://openfarm.ing',
  },
  async handle(options, keyFile) {
    try {
      if (!/^[\w.-]{1,64}$/.test(options.serial ?? '')) throw new Error('Name the drone with --serial')
      const model = options.model?.trim()
      if (!model || model.length > 80) throw new Error('Say what kind of drone it is with --model')
      const payload = payloads.find(name => name === (options.payload ?? 'rgb'))
      if (!payload) throw new Error(`Select a payload: ${payloads.join(', ')}`)
      const rawBattery = options.battery
      const batteryPercent = typeof rawBattery === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawBattery.trim())
        ? Number(rawBattery.trim())
        : Number.NaN
      if (!(batteryPercent >= 0 && batteryPercent <= 100)) throw new Error('Give the charge of the battery with --battery, from 0 to 100')
      const client = createOpenFarmingClient({ url: options.url ?? 'https://openfarm.ing', key: droneKey(keyFile) })
      const setupCode = options.code ?? createSetupCode()
      // In maintenance it is never handed a flight. This application records flights and flies none.
      const answer = await client.checkIn({ setupCode, serial: options.serial!, model, payload, batteryPercent, state: 'maintenance' })
      if (answer.status !== 200) throw new Error(answer.message ?? `Open Farming answered ${answer.status}`)
      const connected = answer.body?.status === 'connected'
      await printAsync(connected ? 'Connected' : `Enter the setup code ${setupCode} under Drone in the dashboard, then run this again with --code ${setupCode}`)
      process.exitCode = connected ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : 'Unable to connect')
    }
  },
})

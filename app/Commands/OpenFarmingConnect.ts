import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { createOpenFarmingClient, createSetupCode, droneKey, payloads } from '../../resources/functions/drone/openfarming/client'
import { optionalStringOption, requirePathArg, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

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
      const serial = requireStringOption(options.serial, 'Name the drone with --serial')
      if (!/^[\w.-]{1,64}$/.test(serial)) throw new Error('Name the drone with --serial')
      const model = requireStringOption(options.model, 'Say what kind of drone it is with --model').trim()
      if (!model || model.length > 80) throw new Error('Say what kind of drone it is with --model')
      const rawPayload = optionalStringOption(options.payload, `Select a payload: ${payloads.join(', ')}`) ?? 'rgb'
      const payload = payloads.find(name => name === rawPayload)
      if (!payload) throw new Error(`Select a payload: ${payloads.join(', ')}`)
      const rawBattery = optionalStringOption(options.battery, 'Give the charge of the battery with --battery, from 0 to 100')
      const batteryPercent = typeof rawBattery === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawBattery.trim())
        ? Number(rawBattery.trim())
        : Number.NaN
      if (!(batteryPercent >= 0 && batteryPercent <= 100)) throw new Error('Give the charge of the battery with --battery, from 0 to 100')
      const keyPath = requirePathArg(keyFile, 'Supply a valid key file path')
      const url = optionalStringOption(options.url, 'Supply a single --url value') ?? 'https://openfarm.ing'
      const client = createOpenFarmingClient({ url, key: droneKey(keyPath) })
      const rawCode = optionalStringOption(options.code, 'Supply a single --code value')
      if (rawCode !== undefined && !/^[0-9A-HJKMNP-TV-Z]{8}$/.test(rawCode)) throw new RangeError('Invalid setup code format')
      const setupCode = rawCode ?? createSetupCode()
      // In maintenance it is never handed a flight. This application records flights and flies none.
      const answer = await client.checkIn({ setupCode, serial, model, payload, batteryPercent, state: 'maintenance' })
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

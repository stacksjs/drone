import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { createOpenFarmingClient, droneKey } from '../../resources/functions/drone/openfarming/client'
import { sendRecordings } from '../../resources/functions/drone/openfarming/send'

export default defineCommand({
  name: 'openfarming:send <keyFile> <recordings>',
  description: 'Send finished flight recordings to Open Farming and delete each once it has arrived',
  options: { '--url <url>': 'Address of Open Farming, defaults to https://openfarm.ing' },
  async handle(options, keyFile, recordings) {
    try {
      const client = createOpenFarmingClient({ url: options.url ?? 'https://openfarm.ing', key: droneKey(keyFile) })
      const report = await sendRecordings(recordings, client)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.stopped || report.waiting.length ? 2 : 0
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : 'Unable to send the recordings')
    }
  },
})

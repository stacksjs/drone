import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { serveFarmWorkspace } from '../../resources/functions/drone/agriculture/workspace'
import { buildFarmWorkspace } from '../../scripts/build-farm-workspace'

declare const DRONE_EMBEDDED_FARM: string | null

export default defineCommand({
  name: 'farming:workspace',
  description: 'Open the local farm workspace on this computer',
  options: { '--demo': 'Serve only the seeded farm presentation', '--observer': 'Serve only the private walkthrough cards on the observer device' },
  async handle(options) {
    let workspace: ReturnType<typeof serveFarmWorkspace> | undefined
    try {
      if (options.demo && options.observer) throw new Error('Choose either --demo or --observer.')
      const compressed = typeof DRONE_EMBEDDED_FARM === 'undefined' ? buildFarmWorkspace() : DRONE_EMBEDDED_FARM
      if (!compressed) throw new Error('Build with bun run runtime:cli --farm-ui to include farm pages.')
      workspace = serveFarmWorkspace(compressed, options.demo === true ? 'demo' : options.observer === true ? 'observer' : 'participant')
      await printAsync(workspace.url)
      await new Promise<void>(resolve => {
        function stop() {
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
          resolve()
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsync(error instanceof Error ? error.message : 'Farm workspace unavailable')
    }
    finally { await workspace?.stop() }
  },
})

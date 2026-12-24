import { printAsync } from '@stacksjs/cli/output'

export async function holdFarmWorkspace(workspace: { url: string }) {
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

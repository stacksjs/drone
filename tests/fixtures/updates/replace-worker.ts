import { replaceRuntimeTrustStore } from '../../../resources/functions/drone/updates/store'

/** Ends its own process without cleanup at one commit point of a store replacement. */
const { cut, options } = await Bun.file(process.argv[2]!).json() as { cut: string, options: Parameters<typeof replaceRuntimeTrustStore>[0] }
await replaceRuntimeTrustStore({ ...options, async onProgress(event) {
  if (event.phase !== cut) return
  process.kill(process.pid, 'SIGKILL')
  await new Promise(() => {})
} })
throw new Error('The replacement finished before its requested cut')

import { moveRuntimeTrustStore, replaceRuntimeTrustStore } from '../../../resources/functions/drone/updates/store'

/** Ends its own process without cleanup at one commit point of a store replacement or move. */
const work = await Bun.file(process.argv[2]!).json() as { cut: string } & ({ options: Parameters<typeof replaceRuntimeTrustStore>[0] } | { move: Parameters<typeof moveRuntimeTrustStore>[0] })
const stop = async (event: { phase: string }) => {
  if (event.phase !== work.cut) return
  process.kill(process.pid, 'SIGKILL')
  await new Promise(() => {})
}
await ('move' in work ? moveRuntimeTrustStore({ ...work.move, onProgress: stop }) : replaceRuntimeTrustStore({ ...work.options, onProgress: stop }))
throw new Error('The replacement finished before its requested cut')

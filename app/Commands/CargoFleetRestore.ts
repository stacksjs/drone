import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { cargoFleetSummary } from '../../resources/functions/drone/cargo/fleet'
import { cargoFleetCheckpointLimits, restoreCargoFleet } from '../../resources/functions/drone/cargo/fleet-checkpoint'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'cargo:fleet-restore <path>',
  description: 'Open a saved two-carrier handover again and run it to its end, without physical dispatch',
  async handle(_options, path) {
    try {
      const world = restoreCargoFleet(await readMissionFile(path, { maxBytes: cargoFleetCheckpointLimits.bytes })), restoredAtMs = world.snapshot().atMs!
      try {
        let nowMs = restoredAtMs + 4
        while (!world.step(nowMs).terminal) nowMs += 4
        const summary = { ...cargoFleetSummary(world.result()), restoredAtMs }
        if (summary.status !== 'completed') process.exitCode = 2
        const wire = JSON.stringify(summary)
        if (Buffer.byteLength(wire) + 1 > 16384) throw new RangeError('cargo-fleet-output-limit')
        await printAsync(wire)
      }
      finally { world.close() }
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cargo fleet restore unavailable: unreadable or changed checkpoint, or a build that no longer reaches the saved state')
    }
  },
})

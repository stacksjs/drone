import { resolve } from 'node:path'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { cargoFleetScenarios, createCargoFleetSession } from '../../resources/functions/drone/cargo/fleet'
import { cargoFleetCheckpointLimits, saveCargoFleet } from '../../resources/functions/drone/cargo/fleet-checkpoint'
import { parseStrictNonNegativeInt, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'cargo:fleet-checkpoint',
  description: 'Run the modeled two-carrier handover to one moment, save it and stop, without physical dispatch',
  options: {
    '--scenario <name>': { description: cargoFleetScenarios.join(', '), default: 'nominal' },
    '--at-ms <n>': 'Required moment to stop at, a multiple of 4 while both carriers are still running',
    '--output <path>': 'Required new checkpoint file',
  },
  async handle(options) {
    try {
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'cargo-fleet-checkpoint-arguments')
      const output = requireStringOption(options.output, 'cargo-fleet-checkpoint-arguments')
      const rawAtMs = typeof options.atMs === 'number' ? String(options.atMs) : options.atMs
      const atMs = parseStrictNonNegativeInt(rawAtMs, 'cargo-fleet-checkpoint-arguments', cargoFleetCheckpointLimits.lastMs)
      if (atMs % 4 !== 0) throw new TypeError('cargo-fleet-checkpoint-arguments')
      const world = createCargoFleetSession({ scenario }), path = resolve(output)
      try {
        for (let nowMs = 0; nowMs <= atMs; nowMs += 4) world.step(nowMs)
        await writePrivateFile(path, saveCargoFleet(world), { exclusive: true, syncDir: true })
        const { ownership, source, receiver } = world.snapshot()
        await printAsync(JSON.stringify({ evidence: 'owned-cargo-fleet-checkpoint', scenario, atMs, path, parcel: ownership.owner, source: source?.mission.taskId ?? null, receiver: receiver?.mission.taskId ?? null }))
      }
      finally { world.close() }
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cargo fleet checkpoint unavailable: invalid arguments, no active moment there, or the file already exists')
    }
  },
})

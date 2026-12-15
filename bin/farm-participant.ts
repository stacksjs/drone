#!/usr/bin/env bun
import { cli, defineCommand } from '@stacksjs/cli'
import { printErrorAsync } from '../resources/functions/cli/output'
import { holdFarmWorkspace } from '../resources/functions/drone/agriculture/hold-workspace'
import { serveFarmWorkspace } from '../resources/functions/drone/agriculture/workspace'

declare const DRONE_EMBEDDED_FARM: string

// No imports from the facilitator CLI, trial scoring, practice generator or demo.
const app = cli('farm-participant')
defineCommand({
  name: 'farming:workspace',
  description: 'Open only the participant pages on this computer',
  async handle() {
    const workspace = serveFarmWorkspace(DRONE_EMBEDDED_FARM, 'participant-only')
    try { await holdFarmWorkspace(workspace) }
    finally { await workspace.stop() }
  },
})(app)
try {
  if (process.argv.length !== 3 || process.argv[2] !== 'farming:workspace')
    throw new Error('Run farm-participant farming:workspace without options.')
  await app.parse(process.argv)
}
catch (error) {
  process.exitCode = 1
  await printErrorAsync(error instanceof Error ? error.message : 'Participant workspace unavailable')
}

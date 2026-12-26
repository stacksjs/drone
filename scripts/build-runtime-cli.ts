import { parseArgs } from 'node:util'
import { buildFarmWorkspace } from './build-farm-workspace'
import { readMissionSource } from '../resources/functions/drone/missions/provenance'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const parsed = parseArgs({
  args: process.argv.slice(2),
  options: {
    'farm-participant': { type: 'boolean', default: false },
    'farm-ui': { type: 'boolean', default: false },
  },
  strict: true,
  allowPositionals: false,
})
const participant = Boolean(parsed.values['farm-participant'])
const farmUi = Boolean(parsed.values['farm-ui'])
if (participant && farmUi) throw new Error('Select only one farm build.')
const originalCwd = process.cwd()
const directory = resolve('storage/runtime-build/cli')
await mkdir(directory, { recursive: true })
const entrypoint = resolve(participant ? 'bin/farm-participant.ts' : 'bin/drone.ts')
const artifact = `${directory}/${participant ? 'farm-participant' : 'drone'}${process.platform === 'win32' ? '.exe' : ''}`
const define = { DRONE_SOURCE_REVISION: JSON.stringify(await readMissionSource()), DRONE_EMBEDDED_FARM: JSON.stringify(participant || farmUi ? buildFarmWorkspace(participant) : null) }
const scratch = await mkdtemp(join(tmpdir(), 'drone-cli-build-'))
try {
  // Isolate Bun's temporary `.bun-build` scratch artifacts per invocation so concurrent builds never collide.
  process.chdir(scratch)
  const result = await Bun.build({ define, entrypoints: [entrypoint], target: 'bun', minify: true, compile: { outfile: artifact, autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false } })
  if (!result.success) throw new AggregateError(result.logs, 'Runtime CLI compilation failed')
  console.log(artifact)
}
finally {
  process.chdir(originalCwd)
  await rm(scratch, { recursive: true, force: true }).catch(() => {})
}

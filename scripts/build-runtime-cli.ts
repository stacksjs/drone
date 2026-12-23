import { buildFarmWorkspace } from './build-farm-workspace'
import { readMissionSource } from '../resources/functions/drone/missions/provenance'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const directory = resolve('storage/runtime-build/cli')
await mkdir(directory, { recursive: true })
const participant = process.argv.includes('--farm-participant')
if (participant && process.argv.includes('--farm-ui')) throw new Error('Select only one farm build.')
const artifact = `${directory}/${participant ? 'farm-participant' : 'drone'}${process.platform === 'win32' ? '.exe' : ''}`
const define = { DRONE_SOURCE_REVISION: JSON.stringify(await readMissionSource()), DRONE_EMBEDDED_FARM: JSON.stringify(participant || process.argv.includes('--farm-ui') ? buildFarmWorkspace(participant) : null) }
const result = await Bun.build({ define, entrypoints: [participant ? 'bin/farm-participant.ts' : 'bin/drone.ts'], target: 'bun', minify: true, compile: { outfile: artifact, autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false } })
if (!result.success) throw new AggregateError(result.logs, 'Runtime CLI compilation failed')
console.log(artifact)

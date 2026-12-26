import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { runBoundedHostProcess } from '../../../resources/functions/host/process'
import { repository, platform, target } from './repository'

/** Qualification uses generated test payloads/keys and never executes an image. */
export async function qualifyRuntimeUpdates(directory: string, binary: string) {
  await mkdir(directory, { mode: 0o700 })
  const repo = join(directory, 'repo'), candidate = join(directory, 'candidate'), fixture = await repository(repo)
  const flags = ['--target', target, '--platform', platform, '--root-sha256', fixture.rootSha256, '--minimum-release-sequence', '7']
  const results: { command: string, exit: number, stdout: string, stderr: string }[] = []
  async function run(args: string[], expected: number) {
    const executed = await runBoundedHostProcess([binary, ...args], { cwd: directory, timeoutMs: 20_000, stdoutBytes: 2_000_000, stderrBytes: 65_536, label: 'Portable update command' })
    results.push({ command: args[0]!, exit: executed.exitCode, stdout: executed.stdout, stderr: executed.stderr })
    if (executed.exitCode !== expected) throw new Error(`Unexpected portable update exit: ${executed.exitCode}`)
    return executed.stdout
  }
  try {
    const staged = JSON.parse(await run(['updates:stage', repo, '--trusted-root', fixture.rootPath, '--output', candidate, ...flags], 0))
    if (staged.sha256 !== fixture.imageHash || staged.physicalDeploymentAllowed !== false || staged.trustStatePersisted !== false) throw new Error('Invalid portable stage result')
    const inspected = JSON.parse(await run(['updates:inspect', candidate, ...flags], 0))
    if (JSON.stringify(inspected) !== JSON.stringify(staged)) throw new Error('Portable re-verification mismatch')
    const rejected = await run(['updates:inspect', candidate, ...flags.slice(0, -1), '8'], 1)
    if (rejected !== '' || !(await readFile(join(candidate, 'image.bin'))).equals(fixture.image)) throw new Error('Rejected verification changed the candidate')
  }
  finally { await writeFile(join(directory, 'qualification.json'), JSON.stringify({ evidence: 'generated-signed-test-payload-only', physicalFirmwareInstalled: false, results }, null, 2)) }
  return { evidence: 'generated-signed-test-payload-only', operations: results.length, physicalFirmwareInstalled: false }
}
if (import.meta.main) {
  if (process.argv.length !== 4) throw new Error('Use qualify.ts NEW_DIRECTORY COMPILED_BINARY')
  console.log(JSON.stringify(await qualifyRuntimeUpdates(resolve(process.argv[2]!), resolve(process.argv[3]!))))
}

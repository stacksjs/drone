import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runBoundedHostProcess } from '../../../resources/functions/host/process'

async function hash(path: string) { return createHash('sha256').update(await readFile(path)).digest('hex') }
async function qualify(directory: string) {
  await mkdir(directory, { mode: 0o700 })
  const built = join(directory, 'sdk-built'), outside = join(directory, 'portable'), scratch = join(directory, 'build-tmp')
  await mkdir(scratch, { mode: 0o700 })
  const previousCwd = process.cwd()
  process.chdir(scratch)
  let result: Awaited<ReturnType<typeof Bun.build>>
  try {
    result = await Bun.build({ entrypoints: [join(import.meta.dir, 'sdk-outcomes-worker.ts')], target: 'bun', minify: true, compile: { outfile: built, autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false } })
  }
  finally {
    process.chdir(previousCwd)
    await rm(scratch, { recursive: true, force: true })
  }
  if (!result.success) throw new AggregateError(result.logs, 'SDK qualifier compilation failed')
  const sourceSha256 = await hash(built)
  await mkdir(outside, { mode: 0o700 })
  const binary = join(outside, 'sdk')
  await copyFile(built, binary, constants.COPYFILE_EXCL)
  await chmod(binary, 0o700)
  if (await hash(binary) !== sourceSha256 || await hash(built) !== sourceSha256) throw new Error('SDK qualifier executable changed')
  const executed = await runBoundedHostProcess([binary, join(outside, 'data')], { cwd: outside, timeoutMs: 20_000, stdoutBytes: 1_000_000, stderrBytes: 65_536, label: 'Copied standalone SDK outcome qualification' })
  await writeFile(join(directory, 'qualification.json'), JSON.stringify({ sourceSha256, exit: executed.exitCode, stdout: executed.stdout, stderr: executed.stderr }, null, 2))
  if (executed.exitCode !== 0) throw new Error('Copied standalone SDK outcome qualification failed')
  const observed = JSON.parse(executed.stdout)
  if (observed.evidence !== 'synthetic-sdk-operational-errors-v1' || observed.physicalDeploymentAllowed !== false || observed.outcomes.length !== 4) throw new Error('Invalid SDK outcome qualification')
  return { ...observed, sourceSha256, copiedStandaloneExecutable: true }
}
if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Use qualify-sdk.ts NEW_DIRECTORY')
  console.log(JSON.stringify(await qualify(resolve(process.argv[2]!))))
}

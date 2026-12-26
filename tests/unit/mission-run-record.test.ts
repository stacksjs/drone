import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { missionDigest, readMissionSource } from '../../resources/functions/drone/missions/provenance'
import { runTestSpawnSync } from '../helpers/spawn-isolated'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function folder() { const root = await mkdtemp(join(tmpdir(), 'drone-run-')); roots.push(root); return root }
const cli = [process.execPath, '--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts']
const run = (...args: string[]) => runTestSpawnSync(cli[0]!, [...cli.slice(1), ...args], { encoding: 'utf8', timeout: 60_000 })
const record = async (directory: string) => JSON.parse(await readFile(join(directory, 'run.json'), 'utf8'))

test('the recorded inputs reproduce the same mission trace, and each later step names its source', async () => {
  const root = await folder(), first = join(root, 'first'), plan = 'examples/local-mission.json'
  expect(run('missions:simulate', '--plan', plan, '--seconds', '30', '--output', first).status).toBe(0)
  const saved = await record(first), trace = await readFile(join(first, 'mission.json'), 'utf8')
  expect(saved).toMatchObject({ format: 'drone-mission-run', version: 1, command: 'missions:simulate', host: { bun: Bun.version },
    inputs: { options: { profile: 'quadcopter', scenario: 'nominal', seconds: 30 }, filesSha256: { plan: missionDigest(await readFile(plan, 'utf8')) } }, physicalFlightEnabled: false })
  expect(saved.trace.sha256).toBe(missionDigest(trace))
  expect(saved.source).toEqual(await readMissionSource())
  expect(JSON.stringify(saved)).not.toContain(root)
  expect((await stat(join(first, 'run.json'))).mode & 0o777).toBe(0o600)

  const { profile, scenario, seconds } = saved.inputs.options, again = join(root, 'again')
  expect(run('missions:simulate', '--profile', profile, '--scenario', scenario, '--seconds', String(seconds), '--plan', plan, '--output', again).status).toBe(0)
  expect((await record(again)).trace).toEqual(saved.trace)

  const checkpoint = join(root, 'checkpoint')
  expect(run('missions:checkpoint', join(first, 'mission.json'), '--at-ms', '4980', '--output', checkpoint).status).toBe(0)
  expect((await record(checkpoint)).inputs).toEqual({ options: { atMs: 4980 }, filesSha256: { trace: saved.trace.sha256 } })
}, 120_000)

test('a changed checkout is marked and a folder without one stays unknown', async () => {
  const root = await folder(), git = (...args: string[]) => expect(runTestSpawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', timeout: 30_000 }).status).toBe(0)
  expect(await readMissionSource(root)).toBeNull()
  await Bun.write(join(root, 'package.json'), '{}'); await Bun.write(join(root, 'bin/tool.ts'), '1')
  expect(await readMissionSource(root)).toBeNull()
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'first')
  const clean = await readMissionSource(root)
  expect(clean).toEqual({ revision: expect.stringMatching(/^[a-f\d]{40}$/), modified: false })
  await Bun.write(join(root, 'bin/tool.ts'), '2')
  expect(await readMissionSource(root)).toEqual({ ...clean!, modified: true })
})

test('a recording cut off by a real file size limit leaves no partial file and cannot be replayed', async () => {
  const root = await folder(), output = join(root, 'limited')
  const limited = runTestSpawnSync('/bin/sh', ['-c', 'trap "" XFSZ; ulimit -f 64; exec "$@"', 'sh', ...cli, 'missions:simulate', '--seconds', '30', '--output', output], { encoding: 'utf8', timeout: 60_000 })
  expect(limited.status).toBe(1)
  expect(limited.stdout).toBe('')
  // The folder shows the write began; the cut-off trace is removed, so nothing partial can pass for a recording.
  expect(await readdir(output)).toEqual([])
  expect(run('missions:replay', join(output, 'mission.json')).status).toBe(1)
  // The failed folder is kept and never reused by a retry.
  expect(run('missions:simulate', '--output', output).status).toBe(1)
}, 120_000)

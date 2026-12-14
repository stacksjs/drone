import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Assemble a private Linux bench transfer from an already qualified build.
// This does not install firmware, enroll a trust root or publish a release.
const [revision, receiptPath, output] = process.argv.slice(2)
assert(revision && /^[0-9a-f]{40}$/.test(revision) && receiptPath && output && process.argv.length === 5,
  'Supply a full build commit, qualify-farm-install JSON receipt and a new output directory')
assert(process.platform === 'linux' && process.arch === 'arm64' && Bun.version === '1.4.4' && process.getuid?.() !== 0)
const qualification = JSON.parse(readFileSync(receiptPath, 'utf8'))
const binary = resolve('storage/runtime-build/cli/drone')
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
assert(qualification.kind === 'synthetic-farm-install-check' && qualification.platform === 'linux' && qualification.arch === 'arm64'
  && qualification.bun === Bun.version && qualification.physicalFlightEnabled === false && qualification.binarySha256 === sha(binary))
assert(/^[0-9a-f]{64}$/.test(qualification.compiled.dataset) && qualification.source.dataset === qualification.compiled.dataset)
const files = [
  'LICENSE.md', 'docs/farm-companion.md',
  'examples/farming-plan.json', 'examples/farming-collection.json', 'examples/application-aerial-water.json',
  'examples/fence/photos/campaign.json',
  ...['prior-1', 'prior-2', 'prior-3', 'prior-4', 'today-1', 'today-2', 'today-3'].map(name => 'examples/fence/photos/' + name + '.png'),
  'examples/farming-costs.csv', 'examples/farming-fence-costs.csv', 'examples/farming-checks.csv', 'examples/farming-scouting.csv',
  'examples/canopy/before.json', 'examples/canopy/after.json', 'examples/canopy/maintenance.json',
  'examples/canopy/visit-1.json', 'examples/canopy/visit-2.json',
  'examples/harvest/plan.csv', 'examples/harvest/samples.csv', 'examples/harvest/review.csv', 'examples/harvest/checks.csv',
  ...['plan', 'samples', 'review', 'independent', 'outcomes'].map(name => 'examples/harvest/trial/' + name + '.csv'),
  'examples/harvest/independent.csv', 'examples/harvest/outcomes.csv',
  ...['fence/route', 'fence/prior', 'fence/today', 'fence/review', 'pests/route', 'pests/history', 'pests/review',
    'herd/block', 'herd/complete', 'herd/occluded', 'herd/history', 'registration/campaign'].map(name => 'examples/' + name + '.json'),
  ...['terrain', 'field-map'].flatMap(name => ['metadata.json', 'checkpoints.json', 'field.asc'].map(file => 'examples/' + name + '/' + file)),
  ...[0, 1, 2].flatMap(i => [0, 4].map(x => 'examples/registration/frame-' + i + '-' + x + '.png')),
]
const scratch = mkdtempSync(join(tmpdir(), 'farm-companion-'))
const label = 'drone-farm-linux-arm64-' + revision.slice(0, 12)
function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180000, maxBuffer: 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}
try {
  const folder = join(scratch, label)
  mkdirSync(folder, { mode: 0o700 })
  for (const path of [...files, 'drone']) {
    const source = path === 'drone' ? binary : path
    assert(lstatSync(source).isFile())
    const target = join(folder, path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    copyFileSync(source, target)
    chmodSync(target, path === 'drone' ? 0o700 : 0o600)
  }
  const build = { kind: 'farm-companion-bench-v1', revision, bun: Bun.version, arch: process.arch, platform: process.platform,
    executableSha256: qualification.binarySha256, lockSha256: sha('bun.lock'), hardwareVerified: false, physicalFlightEnabled: false }
  writeFileSync(join(folder, 'build.json'), JSON.stringify(build, null, 2) + '\n', { mode: 0o600 })
  const sums = [...files, 'drone', 'build.json'].sort().map(name => sha(join(folder, name)) + '  ' + name + '\n').join('')
  writeFileSync(join(folder, 'SHA256SUMS'), sums, { mode: 0o600 })
  const filename = label + '.tar.gz', archive = join(scratch, filename)
  run('tar', ['--sort=name', '--format=ustar', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-czf', archive, label], scratch)
  const unpack = join(scratch, 'unpacked')
  mkdirSync(unpack)
  run('tar', ['-xzf', archive], unpack)
  const installed = join(unpack, label)
  run('sha256sum', ['--strict', '-c', 'SHA256SUMS'], installed)
  const test = join(scratch, 'test')
  const result = run(join(installed, 'drone'), ['farming:bench', join(installed, 'examples'), test], unpack)
  assert.equal(result, readFileSync(join(test, 'receipt.json'), 'utf8'))
  const bench = JSON.parse(result)
  assert(bench.kind === 'offline-farm-bench-v1' && bench.platform === 'linux' && bench.arch === 'arm64'
    && bench.standalone === true && bench.synthetic === true && bench.hardwareVerified === false && bench.physicalFlightEnabled === false
    && bench.executableSha256 === build.executableSha256 && bench.datasetSha256 === qualification.compiled.dataset)
  const archiveSha256 = sha(archive)
  mkdirSync(output, { mode: 0o700 })
  copyFileSync(archive, join(output, filename))
  assert.equal(sha(join(output, filename)), archiveSha256)
  writeFileSync(join(output, filename + '.sha256'), archiveSha256 + '  ' + filename + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ filename, archiveSha256, build, bench }))
}
finally { rmSync(scratch, { recursive: true, force: true }) }

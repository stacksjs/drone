import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { farmInstaller } from '../../scripts/farm-installer'

const label = 'drone-farm-linux-arm64-abcdef123456'
const digest = '12345678'.repeat(8)

test('installer contains only bounded build identities and rejects shell syntax', () => {
  for (const name of ['../' + label, label + '\n', label + ';false', label.slice(1), label + '1'])
    expect(() => farmInstaller(name, digest)).toThrow()
  for (const hash of [digest.slice(1), digest + '\n', digest.toUpperCase().replace('1', 'G'), '$(date)', digest + "'"])
    expect(() => farmInstaller(label, hash)).toThrow()
  const source = farmInstaller(label, digest)
  expect(source).toContain(label + '.tar.gz')
  expect(source).toContain(digest)
  expect(source.indexOf(digest)).toBeLessThan(source.indexOf('tar -xzf'))
})

test.skipIf(process.platform === 'win32')('generated shell parses and refuses arguments before any installation', () => {
  const input = farmInstaller(label, digest)
  expect(spawnSync('/bin/sh', ['-n'], { input }).status).toBe(0)
  const invalid = spawnSync('/bin/sh', ['-s', '--', 'unexpected'], { input, encoding: 'utf8' })
  expect(invalid.status).toBe(1)
  expect(invalid.stderr).toContain('without arguments')
})

test('installed farm guides keep trial instructions local and send source links to the tested commit', async () => {
  const { farmGuide, farmGuides } = await import('../../scripts/farm-guides')
  const revision = 'ab'.repeat(20)
  const files = new Set([...farmGuides, 'examples/herd/view.png'])
  const handbook = farmGuide('docs/farm-companion.md', files, revision)
  expect(handbook).toContain('](open-farming.md#run-an-observed-walkthrough)')
  expect(handbook).toContain('](raspberry-pi.md#measure-the-receive-only-serial-link)')
  expect(farmGuide('docs/agriculture.md', files, revision)).toContain('](../examples/herd/view.png)')
  const guide = farmGuide('docs/open-farming.md', files, revision)
  expect(guide).toContain('](https://github.com/stacksjs/drone/blob/' + revision + '/examples/fence/photos/generate.ts)')
  expect(guide).toContain('](#run-an-observed-walkthrough)')
  expect(guide).toContain('build.json')
  expect(() => farmGuide('docs/farm-companion.md', files, 'main')).toThrow()
})

test('the installed operator handbook uses only shipped inputs for offline checks', async () => {
  const { farmGuide, farmGuides } = await import('../../scripts/farm-guides')
  const { offlineExamples } = await import('../../scripts/check-offline-examples')
  const files = new Set([...farmGuides, ...offlineExamples])
  const section = farmGuide('docs/farm-companion.md', files, 'ab'.repeat(20)).split('## Check the offline examples')[1]!.split('## Present the offline tour')[0]!
  expect(section).toContain('](partner-walkthrough.md)')
  expect(section).toContain('](x500-supplier-request.md)')
  const commands = section.split('\n').filter(line => line.startsWith('./drone ') || line.startsWith('sha256sum '))
  const split = './drone farming:herd-split examples/herd/split.csv'
  const freeze = split + ' --inventory-sha256 "$inventory" --predictions examples/herd/predictions.csv'
  expect(commands).toEqual([
    './drone telemetry:inspect-px4 tests/fixtures/px4-source-export.txt',
    './drone telemetry:inspect-px4 tests/fixtures/px4-source-export.txt --pm02',
    './drone payloads:inspect-mass tests/fixtures/installed-mass.csv',
    './drone telemetry:inspect-current tests/fixtures/px4-current.csv 200000',
    './drone telemetry:inspect-imu tests/fixtures/px4-imu.csv',
    './drone telemetry:inspect-compass tests/fixtures/px4-compass.csv 12040',
    './drone telemetry:inspect-compass tests/fixtures/px4-compass.csv 12093',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2499',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 104999',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000 --gps-publication-limit-us 107500',
    './drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000 --gps-publication-limit-us 107499',
    split, 'sha256sum examples/herd/split-protocol.txt examples/herd/split.csv',
    freeze, freeze + ' --predictions-sha256 "$predictions" --labels examples/herd/labels.csv',
    './drone farming:herd-boxes examples/herd/labels.csv examples/herd/predictions.csv',
    './drone farming:costs examples/farming-x500-costs.csv',
    './drone farming:costs examples/farming-x500-costs.csv --airframes examples/farming-airframes.csv',
    './drone mapping:simulate --sorties --seconds 120 --config examples/survey-strip.json --packs examples/survey-strip-packs.json',
    './drone mapping:simulate --sorties --seconds 120 --config examples/survey-strip-east.json --packs examples/survey-strip-packs.json',
    './drone mapping:simulate --sorties --seconds 120 --field examples/field-simulation.geojson --config examples/field-diagonal.json --output "$install_dir/diagonal"',
  ])
  for (const [name, file] of [['inventory', 'split'], ['predictions', 'predictions']] as const) {
    const bytes = await Bun.file('examples/herd/' + file + '.csv').arrayBuffer()
    expect(section.split('\n')).toContain(name + '=' + createHash('sha256').update(new Uint8Array(bytes)).digest('hex'))
  }
  const north = await Bun.file('examples/survey-strip.json').json()
  expect(north.headingDeg).toBe(0)
  expect(await Bun.file('examples/survey-strip-east.json').json()).toEqual({ ...north, headingDeg: 90 })
  const paths = new Set(commands.flatMap(line => line.split(' ').filter(arg => arg.includes('/') && arg !== './drone')))
  expect(paths.delete('"$install_dir/diagonal"')).toBe(true)
  expect([...paths].sort()).toEqual([...offlineExamples, 'examples/field-simulation.geojson', 'examples/field-diagonal.json'].sort())
  const diagonal = await Bun.file('examples/field-diagonal.json').json()
  expect(diagonal).toEqual({ ...await Bun.file('examples/field-vga.json').json(), altitudeAglM: 2.6, headingDeg: 45, deadlineModel: 'ground-settle' })
  for (const file of paths) expect(await Bun.file(file).exists()).toBe(true)
})

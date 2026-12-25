import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scoutDiagnostic } from '../../resources/functions/drone/agriculture/scout-diagnostics'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'

test('scout reports the failing operation without publishing private inputs or overwriting a review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'private-orchard-'))
  try {
    const fixture = 'tests/fixtures/agriculture/unchanged-stripes'
    const maps = join(root, 'maps'), target = join(root, 'results')
    const { manifestSha256 } = await registerRgbCampaign(fixture + '/route.json', fixture + '/campaign.json', maps)
    const run = (digest: string, ...options: string[]) => spawnSync('./buddy',
      ['farming:scout', maps, digest, '3000', target, ...options], { encoding: 'utf8' })
    const failure = (result: ReturnType<typeof run>, stage: string, reason: string) => {
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('Scouting unavailable [' + stage + '/' + reason + ']')
      expect(result.stderr).not.toContain('private-orchard')
      expect(result.stderr).not.toContain(manifestSha256)
    }
    failure(run('0'.repeat(64)), 'map-replay', 'invalid-data')
    const review = join(root, 'private-orchard.json')
    failure(run(manifestSha256, '--review', review), 'review-input', 'ENOENT')
    writeFileSync(review, 'private-orchard')
    failure(run(manifestSha256, '--review', review), 'assessment', 'invalid-data')
    expect(existsSync(target)).toBe(false)
    const accepted = run(manifestSha256)
    expect(accepted.status).toBe(2)
    expect(accepted.stderr).toBe('')
    const manifest = () => readFileSync(join(target, 'manifest.json'), 'utf8')
    const original = manifest()
    failure(run(manifestSha256), 'publication', 'EEXIST')
    expect(manifest()).toBe(original)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('scouting exposes only known storage and stream error categories', () => {
  const failure = (code: string) => Object.assign(new Error('private-orchard/field.csv'), { code })
  for (const code of ['ENOSPC', 'EDQUOT', 'EIO', 'EROFS', 'EACCES']) {
    const message = scoutDiagnostic('publication', failure(code))
    expect(message).toContain('[publication/' + code + ']')
    expect(message).not.toContain('private-orchard')
  }
  for (const error of [failure('private-orchard'), failure('ENOSPC\nprivate-orchard'), 'private-orchard', null]) {
    const message = scoutDiagnostic('map-replay', error)
    expect(message).toContain('[map-replay/unexpected]')
    expect(message).not.toContain('private-orchard')
  }
})

test.skipIf(process.platform === 'win32')('a closed receipt pipe fails after publishing a complete private review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'private-orchard-'))
  try {
    const fixture = 'tests/fixtures/agriculture/unchanged-stripes'
    const maps = join(root, 'maps'), target = join(root, 'review')
    const { manifestSha256 } = await registerRgbCampaign(fixture + '/route.json', fixture + '/campaign.json', maps)
    const result = spawnSync('bash', ['-o', 'pipefail', '-c', './buddy farming:scout "$@" | head -c 0',
      'scout', maps, manifestSha256, '3000', target], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('[receipt-output/EPIPE]')
    expect(result.stderr).not.toContain(root)
    const manifest = JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8'))
    expect(manifest.profile).toBe('rgb-loss-v1')
    expect(manifest.files.length).toBeGreaterThan(0)
    for (const file of manifest.files) {
      const bytes = readFileSync(join(target, file.path))
      expect(bytes.length).toBe(file.bytes)
      expect(new Bun.CryptoHasher('sha256').update(bytes).digest('hex')).toBe(file.sha256)
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

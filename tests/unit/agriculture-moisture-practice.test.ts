import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moisturePractice } from '../../resources/functions/drone/agriculture/ground-practice'

test('the moisture kit exposes only the synthetic plan and sampler card and refuses altered material', async () => {
  const root = mkdtempSync(join(tmpdir(), 'practice-moisture-'))
  try {
    const directory = join(root, 'issued')
    const plan = readFileSync('examples/harvest/plan.csv', 'utf8')
    const result = await moisturePractice('examples', directory)
    expect(result).toMatchObject({ profile: 'grower-moisture-v1', files: 2, synthetic: true })
    expect(readdirSync(directory).sort()).toEqual(['manifest.json', 'plan.csv', 'practice-card.txt'])
    expect(readFileSync(join(directory, 'plan.csv'), 'utf8')).toBe(plan)
    const card = readFileSync(join(directory, 'practice-card.txt'), 'utf8')
    expect(card).toContain('2026-09-02T11:00:00Z')
    expect(card).toContain('i1 | plot-01 | 500030 | 4100010 | 0.5 | 2026-09-02T09:30:00Z | 72 | 0.5')
    expect(card).not.toMatch(/ready|hold|plot-04|harvested|defer|decision|outcomes/i)
    await expect(moisturePractice('examples', directory)).rejects.toThrow()
    const altered = join(root, 'altered')
    const readings = readFileSync('examples/harvest/independent.csv', 'utf8')
    mkdirSync(join(root, 'harvest'))
    writeFileSync(join(root, 'harvest/plan.csv'), plan)
    writeFileSync(join(root, 'harvest/independent.csv'), readings)
    expect(await moisturePractice(root, join(root, 'isolated'))).toEqual(result)
    writeFileSync(join(root, 'harvest/independent.csv'), readings.replace('7200', '7199'))
    await expect(moisturePractice(root, altered)).rejects.toThrow()
    expect(existsSync(altered)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('a request for sampler and review files together publishes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'practice-mixed-'))
  try {
    const directory = join(root, 'mixed')
    const result = spawnSync('./buddy', ['farming:practice', 'examples', directory, '--moisture', '--review'], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(existsSync(directory)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

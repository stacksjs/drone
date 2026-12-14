import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { registerRgbCampaign } from '../mapping/registered-rgb'
import { readMissionFile } from '../missions/files'
import { writeFenceReview } from './fence-export'
import { writeHerdReview } from './herd-export'
import { scoutRegisteredMaps } from './pests-export'
import { rootWalk } from './root-export'

export const practiceDigest = '51b9b3202e20b9ccaf4c7c8cea9d25c1677669fbb7243165c17dd5e05c2b91db'
const hash = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex')

/** Export the fixed synthetic participant inputs only. Keep all calculated answers in scratch. */
export async function groundPractice(examples: string, directory: string) {
  const scratch = await mkdtemp(join(tmpdir(), 'ground-practice-'))
  try {
    const input = (file: string) => readMissionFile(join(examples, file), { maxBytes: 262144, preserveBom: true })
    const maps = join(scratch, 'maps')
    const campaign = await registerRgbCampaign(join(examples, 'pests/route.json'), join(examples, 'registration/campaign.json'), maps)
    await scoutRegisteredMaps(maps, campaign.manifestSha256, 1796518500000, join(scratch, 'pests'))
    await writeFenceReview(join(scratch, 'fence'), await input('fence/route.json'), await input('fence/prior.json'),
      await input('fence/today.json'), 1796631300000)
    await writeHerdReview(join(scratch, 'herd'), await input('herd/block.json'), await input('herd/complete.json'),
      1796631300000, undefined, undefined, join(examples, 'herd/view.json'))
    await rootWalk(join(examples, 'roots/plan.json'), join(scratch, 'soil'))
    const entries: CompletedArtifactEntry[] = [{ path: 'probe-card.txt', contents: `Fictional probe readings for the practice visit
Cell 0, east 500001 m, north 4100005 m
Position error bound 0.15 m, clock error bound 200 ms
Probe probe-a, calibration meter-a
Water content error 1 percentage point for both readings

Depth 200 mm
Reading ID depth-200
UTC 2026-12-07T11:00:10.000Z
Water content 14.5001%

Depth 450 mm
Reading ID depth-450
UTC 2026-12-07T11:00:40.000Z
Water content 18.5%
` }]
    for (const name of ['plan', 'samples', 'review', 'independent', 'outcomes']) {
      const path = 'harvest/' + name + '.csv'
      entries.push({ path, contents: await input(path) })
    }
    for (const path of ['pests/checks.csv', 'pests/locations.geojson', 'fence/checks.csv', 'fence/locations.geojson',
      'herd/herd-sheet.json', 'herd/view.png', 'soil/200/soil-walk.json', 'soil/450/soil-walk.json']) {
      const split = path.indexOf('/')
      entries.push({ path, contents: await readFile(join(scratch, path.slice(0, split), 'blind', path.slice(split + 1))) })
    }
    const files = entries.map(({ path, contents }) => ({ path, sha256: hash(contents) }))
    const manifest = JSON.stringify({ profile: 'grower-ground-v1', synthetic: true, files }) + '\n'
    const manifestSha256 = hash(manifest)
    // Any change to participant material requires reviewing the matching observer checks.
    if (manifestSha256 !== practiceDigest)
      throw new Error('Unknown ground practice material')
    await writeCompletedArtifact(directory, entries, manifest)
    return { profile: 'grower-ground-v1', synthetic: true, manifestSha256, files: entries.length }
  }
  finally { await rm(scratch, { recursive: true, force: true }) }
}

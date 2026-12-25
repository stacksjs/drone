import type { CompletedArtifactEntry } from '../../artifacts/completed-directory'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { registerRgbCampaign } from '../mapping/registered-rgb'
import { readMissionFile } from '../missions/files'
import { writeFenceReview } from './fence-export'
import { groundWalk, serializeGround } from './ground-client'
import { groundProfile, reviewProfile } from './grower-trial'
import { harvestReadings } from './harvest'
import { writeHerdReview } from './herd-export'
import { scoutRegisteredMaps } from './pests-export'
import { rootWalk } from './root-export'

export const practiceDigest = '51b9b3202e20b9ccaf4c7c8cea9d25c1677669fbb7243165c17dd5e05c2b91db'
const hash = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex')

const reviewDigest = 'd935b1886b35c2dd505fb3d23d76d88a369c58004cdb51be88373c72b48c3b19'

async function reviewInputs(scratch: string, input: (file: string) => Promise<string>) {
  const entries: CompletedArtifactEntry[] = []
  for (const name of ['plan', '200', '450']) {
    const source = name === 'plan' ? 'roots/plan.json' : 'roots/checks/' + name + '.json'
    entries.push({ path: 'irrigation/' + name + '.json', contents: await input(source) })
  }
  let receipts = ''
  for (const task of ['pests', 'fence']) {
    const read = (path: string) => readFile(join(scratch, task, path), 'utf8')
    const manifest = await read('manifest.json')
    const locations = await read('blind/locations.geojson')
    const walk = groundWalk(await read('blind/checks.csv'), locations)
    for (const site of walk.sites) {
      if (site.sample === 'cell-0') Object.assign(site, { finding: 'present', weeds: 'present', damage: 'absent' })
      if (site.sample === 'cell-26') Object.assign(site, { finding: 'absent', weeds: 'absent', damage: 'present' })
      if (site.sample === 'span-01') site.finding = 'present'
      if (site.sample === 'span-02') site.finding = 'absent'
    }
    entries.push({ path: task + '/manifest.json', contents: manifest },
      { path: task + '/survey.csv', contents: await read('survey.csv') },
      { path: task + '/locations.geojson', contents: locations },
      { path: task + '/ground-checks.csv', contents: serializeGround(walk) })
    if (task === 'fence') entries.push({ path: 'fence/report.json', contents: await read('report.json') })
    receipts += task + ' ' + hash(manifest) + '\n'
  }
  await writeHerdReview(join(scratch, 'occluded'), await input('herd/block.json'), await input('herd/occluded.json'), 1796631300000)
  entries.push({ path: 'receipts.txt', contents: receipts },
    { path: 'herd/comparison.svg', contents: await readFile(join(scratch, 'herd/comparison.svg')) },
    { path: 'herd/occluded.svg', contents: await readFile(join(scratch, 'occluded/inspection.svg')) })
  return entries
}

/** Separate completed review inputs from the blind walk. Each version pins every participant byte. */
export async function groundPractice(examples: string, directory: string, review = false) {
  const scratch = await mkdtemp(join(tmpdir(), 'ground-practice-'))
  try {
    const input = (file: string) => readMissionFile(join(examples, file), { maxBytes: 262144, preserveBom: true })
    const maps = join(scratch, 'maps')
    const campaign = await registerRgbCampaign(join(examples, 'pests/route.json'), join(examples, 'registration/campaign.json'), maps)
    await scoutRegisteredMaps(maps, campaign.manifestSha256, 1796518500000, join(scratch, 'pests'))
    await writeFenceReview(join(scratch, 'fence'), await input('fence/route.json'), await input('fence/prior.json'),
      await input('fence/today.json'), 1796631300000)
    await writeHerdReview(join(scratch, 'herd'), await input('herd/block.json'), await input('herd/complete.json'),
      1796631300000, undefined, review ? await input('herd/marks.json') : undefined, join(examples, 'herd/view.json'))
    const entries: CompletedArtifactEntry[] = []
    for (const name of ['plan', 'samples', 'review', 'independent', 'outcomes']) {
      const path = 'harvest/' + name + '.csv'
      entries.push({ path, contents: await input(path) })
    }
    if (review) entries.push(...await reviewInputs(scratch, input))
    else {
      await rootWalk(join(examples, 'roots/plan.json'), join(scratch, 'soil'))
      entries.unshift({ path: 'probe-card.txt', contents: `Fictional probe readings for the practice visit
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
` })
      for (const path of ['pests/checks.csv', 'pests/locations.geojson', 'fence/checks.csv', 'fence/locations.geojson',
        'herd/herd-sheet.json', 'herd/view.png', 'soil/200/soil-walk.json', 'soil/450/soil-walk.json']) {
        const split = path.indexOf('/')
        entries.push({ path, contents: await readFile(join(scratch, path.slice(0, split), 'blind', path.slice(split + 1))) })
      }
    }
    const profile = review ? reviewProfile : groundProfile
    return await publishPractice(directory, profile, entries, review ? reviewDigest : practiceDigest)
  }
  finally { await rm(scratch, { recursive: true, force: true }) }
}

async function publishPractice(directory: string, profile: string, entries: CompletedArtifactEntry[], expected: string) {
  const files = entries.map(({ path, contents }) => ({ path, sha256: hash(contents) }))
  const manifest = JSON.stringify({ profile, synthetic: true, files }) + '\n'
  const manifestSha256 = hash(manifest)
  // Any change to participant material requires reviewing the matching observer checks.
  if (manifestSha256 !== expected)
    throw new Error('Unknown ground practice material')
  await writeCompletedArtifact(directory, entries, manifest)
  return { profile, synthetic: true, manifestSha256, files: entries.length }
}

// Build from two allowlisted inputs only. The ordinary walkthrough includes
// operator files, so never copy that directory to an independent sampler.
export async function moisturePractice(examples: string, directory: string) {
  const read = (name: string) => readMissionFile(join(examples, 'harvest', name), { maxBytes: 4096, preserveBom: true })
  const plan = await read('plan.csv'), independent = await read('independent.csv')
  const cutoff = '2026-09-02T11:00:00Z'
  const { field, standard, samples } = await harvestReadings(plan, cutoff, independent)
  if (field.source !== 'synthetic') throw new Error('Synthetic moisture practice required')
  const card = [
    'Independent harvest moisture walk / Fictional practice only',
    'Open Moisture walk with plan.csv and cutoff ' + cutoff + '.',
    'Check ' + field.crs + ' and method ' + standard.method + '. Enter the following samples in order.',
    '',
    'ID | Zone | East (m) | North (m) | Position error (m) | UTC | Moisture (%) | Error (percentage points)',
    ...samples.slice(2).map(row => {
      const [id, zone, east, north, radius, utc, , value, error] = row.split(',')
      return [id, zone, Number(east) / 1000, Number(north) / 1000, Number(radius) / 1000, utc,
        Number(value) / 100, Number(error) / 100].join(' | ')
    }),
    '',
    'After the first sample, download independent.csv. Clear the walk and enter the same cutoff.',
    'Select plan.csv and your download together to resume. Save after the last sample.',
    'Return only the latest independent.csv. Which zones still need a visit?',
    '',
  ].join('\n')
  return publishPractice(directory, 'grower-moisture-v1', [
    { path: 'plan.csv', contents: plan }, { path: 'practice-card.txt', contents: card },
  ], '3dcbdd939c9a8d121cf34335ed574636f5ed12d437049c840a85cd6a533a0ecd')
}

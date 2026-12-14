import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readMissionFile } from '../missions/files'
import { practiceDigest } from './ground-practice'
import type { reviewTrial } from './grower-trial'
import { herdMarks, herdSheet } from './herd-marks'
import { parseChecks } from './scouting-input'
import { openSoilWalk } from './soil-client'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const read = (root: string, path: string) => readMissionFile(join(root, path), { maxBytes: 65536, preserveBom: true })

function checkWalk(blank: string, saved: string, pests: boolean) {
  const roster = parseChecks(blank), checks = parseChecks(saved)
  if (checks.surveySha256 !== roster.surveySha256 || checks.truth.size !== roster.truth.size || (!pests && checks.context))
    throw new Error('Wrong worksheet')
  const differences: string[] = []
  for (const id of roster.truth.keys()) {
    if (!checks.truth.has(id)) throw new Error('Wrong sample')
    const first = id === (pests ? 'cell-0' : 'span-01')
    const second = id === (pests ? 'cell-26' : 'span-02')
    const finding = first ? 'present' : second ? 'absent' : 'unchecked'
    const damage = first ? 'absent' : second ? 'present' : 'unchecked'
    const context = checks.context?.get(id)
    if (checks.truth.get(id) !== finding || (pests && ((context?.weeds ?? 'unchecked') !== finding
      || (context?.damage ?? 'unchecked') !== damage))) differences.push(id)
  }
  return differences
}

/** Compare only saved answers. Participant identity, verbal interpretation and independence remain unverified. */
export async function reviewGroundReturns(trial: ReturnType<typeof reviewTrial>, kit: string | undefined, directory: string | undefined) {
  if (trial.profile !== 'grower-ground-v1' || !kit || !directory) throw new Error('Ground practice required')
  const manifest = await read(kit, 'manifest.json')
  if (digest(manifest) !== practiceDigest) throw new Error('Wrong practice version')
  const files: { path: string, sha256: string }[] = JSON.parse(manifest).files
  const original = async (path: string) => {
    const text = await read(kit, path)
    if (digest(text) !== files.find(file => file.path === path)?.sha256) throw new Error('Wrong practice input')
    return text
  }
  const compare = async (task: string, path: string, inspect: (text: string) => Promise<string[]>) => {
    const observer = trial.steps.find(step => step.task === task)?.result ?? 'unattempted'
    const saved = await read(directory, path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (saved === null) return { task, path, observer, status: 'missing' }
    const sha256 = digest(saved)
    try {
      const differences = await inspect(saved)
      return { task, path, observer, sha256, status: differences.length ? 'different' : 'matched', differences }
    }
    catch { return { task, path, observer, sha256, status: 'invalid' } }
  }
  const results = []
  for (const task of ['pests', 'fence']) {
    const sheet = await original(task + '/checks.csv')
    results.push(await compare(task, task + '.csv', async saved => checkWalk(sheet, saved, task === 'pests')))
  }
  const sheet = herdSheet(JSON.parse(await original('herd/herd-sheet.json')))
  results.push(await compare('herd', 'herd-marks.json', async saved => {
    const count = herdMarks(sheet, JSON.parse(saved))
    return [
      ...(!count.marks.length ? ['marks'] : []),
      ...(count.observerId !== 'observer-b' ? ['observerId'] : []),
      ...(count.followUpSeconds !== 420 ? ['followUpSeconds'] : []),
    ]
  }))
  for (const depthMm of [200, 450]) {
    const roster = await original('soil/' + depthMm + '/soil-walk.json')
    results.push(await compare('soil', 'soil/' + depthMm + '.json', async saved => {
      const { samples } = await openSoilWalk([new File([roster], 'soil-walk.json'), new File([saved], 'readings.json')])
      const expected = {
        index: 0, readingId: 'depth-' + depthMm, probeId: 'probe-a', calibrationId: 'meter-a', depthMm,
        eastM: 500001, northM: 4100005, positionBoundM: 0.15, clockBoundMs: 200, errorPpm: 10000,
        measuredAtMs: depthMm === 200 ? 1796641210000 : 1796641240000, waterPpm: depthMm === 200 ? 145001 : 185000,
      }
      return isDeepStrictEqual(samples, [expected]) ? [] : ['probe-card']
    }))
  }
  return { results, allFilesMatch: results.every(row => row.status === 'matched'), sessionLinkVerified: false,
    observerOnly: ['harvest', 'herd interpretation and corrections', 'verbal explanations'] }
}

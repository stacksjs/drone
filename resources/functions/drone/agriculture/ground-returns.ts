import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { decode } from 'ts-images'
import { readBytes } from '../mapping/photo'
import type { HerdMark, HerdSheet } from './herd-marks'
import { readMissionFile } from '../missions/files'
import { parseStrictJson } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { practiceDigest } from './ground-practice'
import type { reviewTrial } from './grower-trial'
import { herdMarks, herdSheet } from './herd-marks'
import { parseChecks } from './scouting-input'
import { openSoilWalk } from './soil-client'

const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')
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

// Only for the pinned practice drawing. Each seed identifies one connected
// silhouette in the source artwork, independent of the thermal candidates.
async function practiceAnimals(photo: Uint8Array, sheet: HerdSheet) {
  if (sheet.source !== 'synthetic' || digest(photo) !== sheet.photoSha256) throw new Error('Wrong practice input')
  const { width, height, data } = await decode(photo)
  if (width !== sheet.width || height !== sheet.height) throw new Error('Wrong practice image size')
  const animals = [
    ['northwest', 148, 120], ['northeast', 528, 120], ['center-west', 312, 220],
    ['center-east', 388, 240], ['southwest', 80, 320],
  ] as const
  const labels = new Uint8Array(width * height)
  for (let i = 0; i < labels.length; i++) {
    const rgb = data[i * 4]! * 65536 + data[i * 4 + 1]! * 256 + data[i * 4 + 2]!
    if (rgb === 0x37271b || rgb === 0xefe7d4) labels[i] = 255
  }
  for (const [index, [, x, y]] of animals.entries()) {
    const start = y * width + x
    if (labels[start] !== 255) throw new Error('Wrong practice silhouette')
    labels[start] = index + 1
    const queue = [start]
    for (const pixel of queue) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const column = pixel % width + dx
          const next = pixel + dy * width + dx
          if (column < 0 || column >= width || next < 0 || next >= labels.length || labels[next] !== 255) continue
          labels[next] = index + 1
          queue.push(next)
        }
      }
    }
  }
  if (labels.includes(255)) throw new Error('Unassigned practice silhouette')
  return (marks: HerdMark[]) => {
    const hits = new Uint16Array(animals.length + 1)
    for (const { x, y } of marks) {
      const label = labels[y * width + x]!
      hits[label] = hits[label]! + 1
    }
    const differences: string[] = []
    for (const [index, [name]] of animals.entries()) {
      const taps = hits[index + 1]!
      if (taps !== 1) differences.push((taps ? 'multiple-' : 'missing-') + name)
    }
    if (hits[0]) differences.push('off-animal')
    return differences
  }
}

/** Compare only saved answers. Participant identity, verbal interpretation and independence remain unverified. */
export async function reviewGroundReturns(trial: ReturnType<typeof reviewTrial>, kit: string | undefined, directory: string | undefined) {
  if (trial.profile !== 'grower-ground-v1' || !kit || !directory) throw new Error('Ground practice required')
  return (await prepareGroundReview(kit))(trial, directory)
}

// A group uses the same validated practice materials for each set of saved answers.
export async function prepareGroundReview(kit: string) {
  const kitBefore = await lstat(kit)
  if (kitBefore.isSymbolicLink() || !kitBefore.isDirectory()) throw new Error('Wrong practice input')
  const manifest = await read(kit, 'manifest.json')
  if (digest(manifest) !== practiceDigest) throw new Error('Wrong practice version')
  const parsedManifest = parseStrictJson(manifest)
  if (!isPlainRecord(parsedManifest) || !Array.isArray(parsedManifest.files)) throw new Error('Wrong practice input')
  const files = parsedManifest.files.map((row) => {
    if (!isPlainRecord(row) || typeof row.path !== 'string' || typeof row.sha256 !== 'string') throw new Error('Wrong practice input')
    return { path: row.path, sha256: row.sha256 }
  })
  const inputs = new Map<string, Uint8Array>()
  for (const { path, sha256 } of files) {
    const bytes = await readBytes(join(kit, path), 1024 * 1024, 1)
    if (digest(bytes) !== sha256) throw new Error('Wrong practice input')
    inputs.set(path, bytes)
  }
  const kitAfter = await lstat(kit)
  if (kitAfter.isSymbolicLink() || !kitAfter.isDirectory() || kitAfter.dev !== kitBefore.dev || kitAfter.ino !== kitBefore.ino) throw new Error('Wrong practice input')
  const original = (path: string) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(inputs.get(path)!)
  const sheet = herdSheet(parseStrictJson(original('herd/herd-sheet.json')))
  const checkAnimals = await practiceAnimals(inputs.get('herd/view.png')!, sheet)
  const soil = (depthMm: number, readings: File) => openSoilWalk([
    new File([original('soil/' + depthMm + '/soil-walk.json')], 'soil-walk.json'), readings,
  ])
  return async (trial: ReturnType<typeof reviewTrial>, directory: string) => {
    if (trial.profile !== 'grower-ground-v1') throw new Error('Ground practice required')
    const dirBefore = await lstat(directory)
    if (dirBefore.isSymbolicLink() || !dirBefore.isDirectory()) throw new Error('Ground practice required')
    const compare = async (task: string, path: string, inspect: (text: string) => Promise<string[] | { validatedDepthMm: number }>) => {
      const observer = trial.steps.find(step => step.task === task)?.result ?? 'unattempted'
      const saved = await read(directory, path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (saved === null) return { task, path, observer, status: 'missing' }
      const sha256 = digest(saved)
      try {
        const differences = await inspect(saved)
        if (!Array.isArray(differences)) return { task, path, observer, sha256, status: 'invalid', ...differences }
        return { task, path, observer, sha256, status: differences.length ? 'different' : 'matched', differences }
      }
      catch { return { task, path, observer, sha256, status: 'invalid' } }
    }
    const results = []
    for (const task of ['pests', 'fence']) {
      const sheet = original(task + '/checks.csv')
      results.push(await compare(task, task + '.csv', async saved => checkWalk(sheet, saved, task === 'pests')))
    }
    results.push(await compare('herd', 'herd-marks.json', async saved => {
      const count = herdMarks(sheet, parseStrictJson(saved))
      return [
        ...checkAnimals(count.marks),
        ...(count.observerId !== 'observer-b' ? ['observerId'] : []),
        ...(count.followUpSeconds !== 420 ? ['followUpSeconds'] : []),
      ]
    }))
    for (const depthMm of [200, 450]) {
      results.push(await compare('soil', 'soil/' + depthMm + '.json', async saved => {
        const readings = new File([saved], 'readings.json')
        const submitted = await soil(depthMm, readings).catch(() => null)
        if (!submitted) {
          // Diagnose a misplaced download only. Never score it in the other slot.
          const other = await soil(depthMm === 200 ? 450 : 200, readings)
          if (!other.samples.length) throw new Error('No soil readings')
          return { validatedDepthMm: other.walk.grid.depthMm }
        }
        const expected = {
          index: 0, readingId: 'depth-' + depthMm, probeId: 'probe-a', calibrationId: 'meter-a', depthMm,
          eastM: 500001, northM: 4100005, positionBoundM: 0.15, clockBoundMs: 200, errorPpm: 10000,
          measuredAtMs: depthMm === 200 ? 1796641210000 : 1796641240000, waterPpm: depthMm === 200 ? 145001 : 185000,
        }
        return isDeepStrictEqual(submitted.samples, [expected]) ? [] : ['probe-card']
      }))
    }
    const dirAfter = await lstat(directory)
    if (dirAfter.isSymbolicLink() || !dirAfter.isDirectory() || dirAfter.dev !== dirBefore.dev || dirAfter.ino !== dirBefore.ino) throw new Error('Ground practice directory changed during review')
    return { results, allFilesMatch: results.every(row => row.status === 'matched'), sessionLinkVerified: false,
      observerOnly: ['harvest', 'herd interpretation and corrections', 'verbal explanations'] }
  }
}

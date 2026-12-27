import { lstat, opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readMissionFile } from '../missions/files'
import { groundProfile } from './grower-trial'
import { prepareGroundReview } from './ground-returns'
import { groupLimit, reportBytes, sessionOutcomes, trialGroup } from './trial-summary'

function invalid(): never { throw new Error('Invalid private trial folder') }

async function readDirectoryEntries(path: string) {
  const before = await lstat(path)
  if (before.isSymbolicLink() || !before.isDirectory()) invalid()
  const entries = []
  for await (const entry of await opendir(path)) {
    if (entry.isSymbolicLink()) invalid()
    entries.push(entry)
  }
  const after = await lstat(path)
  if (after.isSymbolicLink() || !after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino) invalid()
  return entries
}

// Each declared session needs its own directory, even when no files were saved.
// Reject stray downloads, including duplicates renamed by the browser.
async function checkDownloads(path: string) {
  for (const entry of await readDirectoryEntries(path)) {
    if (entry.isDirectory() && entry.name === 'soil') {
      for (const item of await readDirectoryEntries(join(path, 'soil'))) {
        if (!item.isFile() || !['200.json', '450.json'].includes(item.name)) invalid()
      }
    }
    else if (!entry.isFile() || !['pests.csv', 'fence.csv', 'herd-marks.json'].includes(entry.name)) invalid()
  }
}

export async function reviewTrialFolder(path: string, kit?: string, returns?: string) {
  const root = resolve(path)
  const fileNames: string[] = []
  for (const file of await readDirectoryEntries(root)) {
    if (!file.isFile() || !file.name.endsWith('.json') || fileNames.length >= groupLimit) invalid()
    fileNames.push(file.name)
  }
  fileNames.sort()
  const texts: string[] = [], names: string[] = []
  for (const fileName of fileNames) {
    names.push(fileName.slice(0, -5))
    texts.push(await readMissionFile(join(root, fileName), { maxBytes: reportBytes, preserveBom: true }))
  }
  const { reports, summary } = trialGroup(texts)
  if (kit === undefined && returns === undefined) return { summary, reviewComplete: summary.complete }
  if (!kit || !returns || summary.profile !== groundProfile) invalid()
  const downloads = resolve(returns)
  const expected = new Set(names)
  for (const entry of await readDirectoryEntries(downloads)) {
    if (!entry.isDirectory() || !expected.delete(entry.name)) invalid()
  }
  if (expected.size) invalid()

  const check = await prepareGroundReview(resolve(kit))
  const reviews: Awaited<ReturnType<typeof check>>[] = []
  for (const [index, report] of reports.entries()) {
    const folder = join(downloads, names[index]!)
    await checkDownloads(folder)
    reviews.push(await check(report, folder))
  }

  // Summarize by work product without exposing filenames chosen by observers,
  // individual report contents, answer hashes or the participant's marks.
  const files = reviews[0]!.results.map(({ task, path }, index) => {
    const rows = reviews.map(review => review.results[index]!)
    const count = (status: string) => rows.filter(row => row.status === status).length
    const otherDepth = rows.filter(row => row.status === 'invalid' && 'validatedDepthMm' in row).length
    return { task, path, matched: count('matched'), missing: count('missing'), different: count('different'), invalid: count('invalid'),
      ...(task === 'soil' ? { otherDepth } : {}) }
  })
  const tasks = [...new Set(files.map(file => file.task))].map((task) => {
    let completedWithMatch = 0, completedWithoutMatch = 0, matchedWithoutCompletion = 0
    for (const review of reviews) {
      const rows = review.results.filter(row => row.task === task)
      const matched = rows.every(row => row.status === 'matched')
      if (rows[0]!.observer === 'completed') {
        if (matched) completedWithMatch++
        else completedWithoutMatch++
      }
      else if (matched) matchedWithoutCompletion++
    }
    return { task, completedWithMatch, completedWithoutMatch, matchedWithoutCompletion }
  })
  const matchedReports = reports.filter((_, index) => reviews[index]!.allFilesMatch)
  const sessionsWithAllFilesMatched = matchedReports.length
  const evidence = {
    sessionsWithAllFilesMatched, taskOutcomesWithAllFilesMatched: sessionOutcomes(matchedReports),
    files, tasks, sessionLinkVerified: false, observerOnly: reviews[0]!.observerOnly,
  }
  return { summary: { ...summary, returns: evidence }, reviewComplete: summary.complete && sessionsWithAllFilesMatched === reports.length }
}

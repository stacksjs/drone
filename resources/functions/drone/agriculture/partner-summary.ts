import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { partnerReview, prompts } from './review-prompts'

function answers(text: string) {
  const parsed = parseJsonSafe(text, () => { throw new TypeError('Invalid discussion JSON') })
  const rows = isPlainRecord(parsed) ? parsed.rows : undefined
  if (!Array.isArray(rows) || rows.length !== prompts.length) throw new TypeError('Incomplete discussion')
  const choices = prompts.map((prompt, i) => {
    const row = rows[i]
    if (!isPlainRecord(row) || typeof row.answer !== 'string') throw new TypeError('Incomplete discussion')
    const choice = [prompt.a, prompt.b, 'Unsure'].indexOf(row.answer)
    if (choice < 0) throw new TypeError('Unexpected discussion answer')
    return choice
  })
  // Regenerate the exact export. Never trust saved labels, explanations,
  // ordering, duplicate keys or additional participant data.
  const review = partnerReview(choices)!
  if (decodeURIComponent(review.download.split(',')[1]!) !== text) throw new TypeError('Unexpected discussion format')
  return choices
}

export async function summarizePartnerFolder(directory: string) {
  const dirBefore = await lstat(directory)
  if (dirBefore.isSymbolicLink() || !dirBefore.isDirectory()) throw new TypeError('Expected a discussion folder')
  const topics = prompts.map(prompt => ({
    scene: prompt.scene, question: prompt.ask, matches: 0, discuss: 0, unsure: 0, revisit: 0,
    example: prompt.key === 0 ? prompt.a : prompt.b, explanation: prompt.why,
  }))
  const patterns = new Map<string, number>()
  let files = 0
  for await (const entry of await opendir(directory)) {
    if (entry.isSymbolicLink()) throw new TypeError('Unexpected folder contents')
    if (entry.name === '.DS_Store' && entry.isFile()) continue
    if (!entry.isFile() || !entry.name.endsWith('.json') || ++files > 256) throw new TypeError('Unexpected folder contents')
    const choices = answers(await readMissionFile(join(directory, entry.name), { maxBytes: 16384, preserveBom: true }))
    const key = choices.join('')
    patterns.set(key, (patterns.get(key) ?? 0) + 1)
    for (const [i, choice] of choices.entries()) {
      const topic = topics[i]!
      if (choice === prompts[i]!.key) topic.matches++
      else {
        topic.revisit++
        if (choice === 2) topic.unsure++
        else topic.discuss++
      }
    }
  }
  const dirAfter = await lstat(directory)
  if (dirAfter.isSymbolicLink() || !dirAfter.isDirectory() || dirAfter.dev !== dirBefore.dev || dirAfter.ino !== dirBefore.ino) throw new TypeError('Discussion folder changed during read')
  if (!files) throw new TypeError('No discussions')
  const repeatedGroups = [...patterns.values()].filter(count => count > 1).sort((a, b) => b - a)
  const replay = topics.filter(topic => topic.revisit).sort((a, b) => b.revisit - a.revisit).map(topic => topic.scene)
  return {
    format: 'partner-topics-v1', evidence: 'Synthetic tour discussions only. No grower or field validation.',
    files, repeatedGroups, counting: 'Each file counts once. Identical answers can come from different people. Check for duplicate downloads.',
    replay, topics,
  }
}

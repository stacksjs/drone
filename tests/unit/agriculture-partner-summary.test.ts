import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { partnerReview, prompts } from '../../resources/functions/drone/agriculture/demo-review'
import { summarizePartnerFolder } from '../../resources/functions/drone/agriculture/partner-summary'

function download(answers: number[]) {
  return decodeURIComponent(partnerReview(answers)!.download.split(',')[1]!)
}
const matches = download(prompts.map(prompt => prompt.key))
const discussion = download([1, 0, 1, 1, 1, 0, 2, 0])

test('private partner folders count files, rank replay topics and keep ties in tour order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'partner-summary-'))
  try {
    writeFileSync(join(root, 'Private Client.json'), discussion)
    writeFileSync(join(root, '2.json'), discussion)
    writeFileSync(join(root, '3.json'), matches)
    writeFileSync(join(root, '4.json'), download([1, 0, 1, 0, 1, 0, 1, 1]))
    const report = await summarizePartnerFolder(root)
    expect(report.files).toBe(4)
    expect(report.repeatedGroups).toEqual([2])
    expect(report.replay).toEqual(['Dry run', 'Pests', 'Costs'])
    expect(report.topics[6]).toMatchObject({ matches: 1, discuss: 1, unsure: 2, revisit: 3 })
    expect(report.topics[3]).toMatchObject({ matches: 2, discuss: 2, unsure: 0 })
    for (const topic of report.topics) expect(topic.matches + topic.discuss + topic.unsure).toBe(4)
    expect(JSON.stringify(report)).not.toContain('Private Client')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('reject the entire folder for stale, edited, oversized, linked and mixed exports', async () => {
  const root = mkdtempSync(join(tmpdir(), 'partner-summary-'))
  const path = join(root, '2.json')
  try {
    await expect(summarizePartnerFolder(root)).rejects.toThrow()
    writeFileSync(join(root, '1.json'), matches)
    expect((await summarizePartnerFolder(root)).replay).toEqual([])
    for (const text of ['{}', 'x'.repeat(16385), discussion.replace('Discuss', 'Matches example'),
      discussion.replace('Pests', 'Harvest'), matches.replace('Mapping', 'Map'), matches.replace('partner-debrief-v1', 'grower'),
      matches.replace('{', '{"private":"notes",'), matches.replace('{', '{"format":"other",'), discussion.replace('Unsure', 'Missing'), matches.slice(0, -1)]) {
      writeFileSync(path, text)
      await expect(summarizePartnerFolder(root)).rejects.toThrow()
    }
    unlinkSync(path)
    symlinkSync(join(root, '1.json'), path)
    await expect(summarizePartnerFolder(root)).rejects.toThrow()
    unlinkSync(path)
    writeFileSync(join(root, 'notes.txt'), 'private')
    await expect(summarizePartnerFolder(root)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('the largest folder includes every response and refuses an extra download', async () => {
  const root = mkdtempSync(join(tmpdir(), 'partner-summary-'))
  try {
    for (let i = 0; i < 256; i++) writeFileSync(join(root, i + '.json'), i < 250 ? matches : discussion)
    const report = await summarizePartnerFolder(root)
    expect(report.files).toBe(256)
    expect(report.repeatedGroups).toEqual([250, 6])
    expect(report.topics[6]).toMatchObject({ matches: 250, discuss: 0, unsure: 6 })
    writeFileSync(join(root, '256.json'), matches)
    await expect(summarizePartnerFolder(root)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

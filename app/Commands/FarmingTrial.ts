import { defineCommand } from '@stacksjs/cli'
import { lstat, opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { groupLimit, reportBytes, summarizeTrials } from '../../resources/functions/drone/agriculture/trial-summary'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewGroundReturns } from '../../resources/functions/drone/agriculture/ground-returns'
import { reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

async function reviewFolder(path: string) {
  const root = resolve(path)
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected report directory')
  const texts: string[] = []
  for await (const file of await opendir(root)) {
    if (!file.isFile() || !file.name.endsWith('.json') || texts.length >= groupLimit)
      throw new Error('Invalid report folder')
    texts.push(await readMissionFile(join(root, file.name), { maxBytes: reportBytes, preserveBom: true }))
  }
  return summarizeTrials(texts)
}

export default defineCommand({
  name: 'farming:trial <report>',
  description: 'Review a private grower walkthrough of synthetic farm tasks',
  options: { '--group': 'Summarize a private folder of matching walkthroughs', '--kit <path>': 'Original ground practice folder', '--returns <path>': 'Private participant downloads' },
  async handle(options, report) {
    try {
      if (options.group) {
        if (options.kit !== undefined || options.returns !== undefined) throw new Error('Unexpected return options')
        const summary = await reviewFolder(report)
        await printAsync(JSON.stringify(summary))
        process.exitCode = summary.complete ? 0 : 2
        return
      }
      const result = reviewTrial(JSON.parse(await readMissionFile(report, { maxBytes: reportBytes, preserveBom: true })))
      const returns = options.kit === undefined && options.returns === undefined
        ? undefined
        : await reviewGroundReturns(result, options.kit, options.returns)
      await printAsync(JSON.stringify({ ...result, returns }))
      process.exitCode = result.complete && (!returns || returns.allFilesMatch) ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync(options.group ? 'Use only 2 to 100 distinct walkthrough JSON files with matching mode, tasks and revision. Omit kit and returns.' : 'Cannot read this walkthrough. Check the report and any paired kit and returns folders.') }
      catch { /* Keep the failure status. */ }
    }
  },
})

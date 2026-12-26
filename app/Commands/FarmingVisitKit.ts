import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { verifyVisitFolder, writeVisitKit } from '../../resources/functions/drone/agriculture/visit-kit'
import { exportObserverPage, participantEntries } from '../../resources/functions/drone/agriculture/workspace-build'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'

function sourceRevision() {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 15000 }).trim()
  const top = git('rev-parse', '--show-toplevel')
  if (realpathSync(top) !== realpathSync(process.cwd()))
    throw new Error('Run farming:visit-kit from the repository root.')
  if (git('status', '--porcelain', '--untracked-files=all', '--', 'app', 'bin', 'resources', 'scripts', 'public',
    'config', 'package.json', 'bun.lock', 'tsconfig.json', 'bunfig.toml', '*.config.ts'))
    throw new Error('Commit pending changes to the visit build inputs first.')
  return git('rev-parse', 'HEAD')
}

export default defineCommand({
  name: 'farming:visit-kit <directory>',
  description: 'Build separate offline grower and observer folders or check one extracted copy',
  options: { '--verify <sha256>': 'Check a single role folder against its saved manifest digest' },
  async handle(options, directory) {
    try {
      if (options.verify !== undefined) {
        const digest = requireStringOption(options.verify, 'Supply a single --verify digest')
        await printAsync(JSON.stringify(await verifyVisitFolder(directory, digest)))
        return
      }
      const revision = sourceRevision()
      const participant = participantEntries(), observer = exportObserverPage()
      if (revision !== sourceRevision()) throw new Error('Build changed during export.')
      await printAsync(JSON.stringify(await writeVisitKit(directory, revision, participant, observer)))
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(options.verify !== undefined ? 'Visit check failed. Check the folder and original role digest.'
        : error instanceof Error ? error.message : 'Use a clean visit build and a new private directory.')
    }
  },
})

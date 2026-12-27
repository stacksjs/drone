import { realpathSync } from 'node:fs'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { verifyVisitFolder, writeVisitKit } from '../../resources/functions/drone/agriculture/visit-kit'
import { exportObserverPage, participantEntries } from '../../resources/functions/drone/agriculture/workspace-build'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'
import { runBoundedHostProcess } from '../../resources/functions/host/process'

async function sourceRevision(): Promise<string> {
  const git = async (...args: string[]) => {
    const result = await runBoundedHostProcess(['git', ...args], {
      timeoutMs: 15000,
      stdoutBytes: 1_000_000,
      stderrBytes: 65536,
      label: 'Visit kit source inspection',
    })
    if (result.timedOut || result.exitCode !== 0) throw new Error('Git inspection failed for visit kit.')
    return result.stdout.trim()
  }
  const top = await git('rev-parse', '--show-toplevel')
  if (realpathSync(top) !== realpathSync(process.cwd()))
    throw new Error('Run farming:visit-kit from the repository root.')
  if (await git('status', '--porcelain', '--untracked-files=all', '--ignored=matching', '--', 'app', 'bin', 'resources', 'scripts', 'public',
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
      const revision = await sourceRevision()
      const participant = participantEntries(), observer = exportObserverPage()
      if (revision !== await sourceRevision()) throw new Error('Build changed during export.')
      await printAsync(JSON.stringify(await writeVisitKit(directory, revision, participant, observer)))
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(options.verify !== undefined ? 'Visit check failed. Check the folder and original role digest.'
        : error instanceof Error ? error.message : 'Use a clean visit build and a new private directory.')
    }
  },
})

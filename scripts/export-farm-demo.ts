import assert from 'node:assert/strict'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import {
  exportFarmDemo,
  exportObserverPage,
  exportParticipantWorkspace,
  participantEntries,
} from '../resources/functions/drone/agriculture/workspace-build'

export { exportFarmDemo, exportObserverPage, exportParticipantWorkspace, participantEntries }

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: bun scripts/export-farm-demo.ts <target.html> [--marking|--mapping|--irrigation|--soil|--harvest|--moisture|--ground|--scouting]\n       bun scripts/export-farm-demo.ts <target-dir> --participant')
    process.exit(0)
  }
  const target = args[0]
  assert(target && !target.startsWith('-'), 'Supply an output path before any options (use --help for usage)')
  if (args.length === 2 && args[1] === '--participant') {
    await exportParticipantWorkspace(target)
  }
  else {
    const options = [['--marking', 'marking'], ['--mapping', 'mapping'], ['--irrigation', 'irrigation'], ['--soil', 'soil'], ['--harvest', 'harvest'], ['--moisture', 'moisture'], ['--ground', 'ground'], ['--scouting', 'scouting']] as const
    const page = args.length === 1 ? 'demo' : options.find(([flag]) => flag === args[1])?.[1]
    assert(target.endsWith('.html') && args.length <= 2 && page,
      'Supply a new .html file and optionally --marking, --mapping, --irrigation, --soil, --harvest, --moisture, --ground or --scouting')
    await writePrivateFile(target, exportFarmDemo(page), { exclusive: true, syncDir: true })
  }
}

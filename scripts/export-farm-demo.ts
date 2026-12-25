import assert from 'node:assert/strict'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import {
  exportFarmDemo,
  exportObserverPage,
  exportParticipantWorkspace,
  participantEntries,
} from '../resources/functions/drone/agriculture/workspace-build'

export { exportFarmDemo, exportObserverPage, exportParticipantWorkspace, participantEntries }

if (import.meta.main && process.argv.length === 4 && process.argv[3] === '--participant') {
  await exportParticipantWorkspace(process.argv[2]!)
}
else if (import.meta.main) {
  const target = process.argv[2]
  const options = [['--marking', 'marking'], ['--mapping', 'mapping'], ['--irrigation', 'irrigation'], ['--soil', 'soil'], ['--harvest', 'harvest'], ['--moisture', 'moisture'], ['--ground', 'ground'], ['--scouting', 'scouting']] as const
  const page = process.argv.length === 3 ? 'demo' : options.find(([flag]) => flag === process.argv[3])?.[1]
  assert(target && target.endsWith('.html') && process.argv.length <= 4 && page,
    'Supply a new .html file and optionally --marking, --mapping, --irrigation, --soil, --harvest, --moisture, --ground or --scouting')
  await writePrivateFile(target, exportFarmDemo(page), { exclusive: true, syncDir: true })
}

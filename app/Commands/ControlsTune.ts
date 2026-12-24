import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseNumberOption } from '@stacksjs/cli/parse'
import { readBoundedTextFile } from '@stacksjs/storage/bounded-text-file'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import type { TuningAxis, TuningRecord } from '../../resources/functions/drone/controls/tuning'
import { createTuningRecord, proposeTuningStep, tuningAxes, verifyTuningRecord } from '../../resources/functions/drone/controls/tuning'

const recordByteLimit = 1048576

export default defineCommand({
  name: 'controls:tune <record>',
  description: 'Propose one gated manual rate gain change and append it to a hash-chained tuning record',
  options: {
    '--axis <axis>': 'roll, pitch or yaw',
    '--to <scale>': 'New rate gain scale for that axis, 0.5..2.5, at most 1.5 times the current one either way',
    '--reason <text>': 'Why the change is made, up to 200 characters',
    '--operator <name>': 'Who made the change, up to 200 characters',
    '--init': 'Create the record if the file does not exist yet',
    '--verify': 'Only replay the record and print its scales',
  },
  async handle(options, path) {
    try {
      if (typeof path !== 'string' || path.length === 0) throw new RangeError('A record path is required')
      let record: TuningRecord
      try {
        record = JSON.parse(await readBoundedTextFile(path, { maxBytes: recordByteLimit })) as TuningRecord
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          if (!options.init) throw new RangeError('No tuning record at that path; pass --init to start one')
          record = await createTuningRecord()
        }
        else throw error
      }
      if (options.verify) {
        await printAsync(JSON.stringify({ scales: await verifyTuningRecord(record), entries: record.entries.length }, null, 2))
        return
      }
      if (!tuningAxes.includes(options.axis as TuningAxis)) throw new RangeError('Unknown tuning axis')
      const to = parseNumberOption(options.to, { name: 'to' })
      const result = await proposeTuningStep(record, { axis: options.axis as TuningAxis, to, reason: String(options.reason ?? ''), operator: String(options.operator ?? '') })
      if (result.accepted) {
        await writePrivateFile(path, `${JSON.stringify(result.record, null, 2)}\n`, { exclusive: false, syncDir: true })
      }
      await printAsync(JSON.stringify({ accepted: result.accepted, scales: await verifyTuningRecord(result.record), check: result.check }, null, 2))
      if (!result.accepted) process.exitCode = 1
    }
    catch (error) { process.exitCode = 1; await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)) }
  },
})

import { open, readFile, rename, stat } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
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
      const exists = await stat(path).then(s => s.isFile(), () => false)
      if (!exists && !options.init) throw new RangeError('No tuning record at that path; pass --init to start one')
      if (exists && (await stat(path)).size > recordByteLimit) throw new RangeError('Tuning record is too large')
      const record: TuningRecord = exists ? JSON.parse(await readFile(path, 'utf8')) : await createTuningRecord()
      if (options.verify) {
        print(JSON.stringify({ scales: await verifyTuningRecord(record), entries: record.entries.length }, null, 2))
        return
      }
      if (!tuningAxes.includes(options.axis as TuningAxis)) throw new RangeError('Unknown tuning axis')
      const result = await proposeTuningStep(record, { axis: options.axis as TuningAxis, to: Number(options.to), reason: String(options.reason ?? ''), operator: String(options.operator ?? '') })
      if (result.accepted) {
        // Write beside the record, then rename over it, so an interrupted write never leaves half a record.
        const temporary = `${path}.${process.pid}.tmp`, file = await open(temporary, 'wx', 0o600)
        try { await file.writeFile(`${JSON.stringify(result.record, null, 2)}\n`); await file.sync() }
        finally { await file.close() }
        await rename(temporary, path)
      }
      print(JSON.stringify({ accepted: result.accepted, scales: await verifyTuningRecord(result.record), check: result.check }, null, 2))
      if (!result.accepted) process.exitCode = 1
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})

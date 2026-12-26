/**
 * Run every cell of the declared VTOL wind envelope through the actual runtime and retain the
 * compact outcome table. Sequential, no retries of a completed cell.
 *
 *   bun scripts/qualify-vtol-wind-envelope.ts [output.json] [--chunk N]
 *
 * Completed cells are appended to `<output>.partial.jsonl` as they finish, so a host that kills the
 * process for memory loses at most the cell in progress. Rerun the same command to continue; with
 * `--chunk N` one process runs at most N cells, keeping its footprint small. The final table is
 * written only once every declared cell has exactly one recorded row.
 */
import { existsSync, rmSync } from 'node:fs'
import { appendFile, rename } from 'node:fs/promises'
import { runVtolWindCell, summarizeVtolWindCell, vtolWindCellKey, vtolWindCells, vtolWindEnvelope } from '../resources/functions/drone/vehicles/vtol/wind-envelope'
import { vtolModel } from '../resources/functions/drone/vehicles/vtol/plant'

const args = process.argv.slice(2)
const chunkIndex = args.indexOf('--chunk')
const chunk = chunkIndex >= 0 ? Number(args[chunkIndex + 1]) : Infinity
if (chunkIndex >= 0 && (!Number.isSafeInteger(chunk) || chunk < 1)) throw new RangeError('--chunk needs a positive integer')
const output = args.find((arg, i) => !arg.startsWith('--') && (chunkIndex < 0 || i !== chunkIndex + 1)) ?? 'docs/vtol-wind-envelope.json'
const partial = `${output}.partial.jsonl`
const cells = vtolWindCells()
const validKeys = new Set(cells.map(vtolWindCellKey))
type Row = ReturnType<typeof summarizeVtolWindCell>
const done = new Map<string, Row>()
if (existsSync(partial)) {
  for (const line of (await Bun.file(partial).text()).split('\n').filter(Boolean)) {
    const row = JSON.parse(line) as Row
    if (typeof row?.key !== 'string' || !validKeys.has(row.key)) {
      throw new Error(`Unknown partial row key ${String(row?.key)} in ${partial}`)
    }
    if (done.has(row.key)) throw new Error(`Duplicate partial row ${row.key}`)
    done.set(row.key, row)
  }
}
const started = performance.now()
let ran = 0
for (const cell of cells) {
  if (ran >= chunk) break
  if (done.has(vtolWindCellKey(cell))) continue
  const row = summarizeVtolWindCell(runVtolWindCell(cell))
  await appendFile(partial, `${JSON.stringify(row)}\n`)
  done.set(row.key, row)
  ran++
  Bun.gc(true)
}
console.error(`${done.size}/${cells.length} cells recorded (${ran} this process, ${Math.round((performance.now() - started) / 1000)} s)`)
if (cells.every(cell => done.has(vtolWindCellKey(cell)))) {
  const rows = cells.map(cell => done.get(vtolWindCellKey(cell))!)
  const counts = rows.reduce<Record<string, number>>((all, row) => ({ ...all, [row.outcome]: (all[row.outcome] ?? 0) + 1 }), {})
  const report = {
    version: vtolWindEnvelope.version,
    evidence: 'modeled-actual-runtime',
    aerodynamicsModel: vtolModel.aerodynamicsModel,
    route: 'vtol-transition-development with electrical model, unchanged budgets and gains',
    declaration: vtolWindEnvelope,
    counts,
    inconsistent: rows.filter(row => !row.consistent).map(row => row.key),
    cells: rows,
    physicalFlightEnabled: false,
  }
  const tmpOutput = `${output}.tmp.${process.pid}`
  await Bun.write(tmpOutput, `${JSON.stringify(report, null, 2)}\n`)
  await rename(tmpOutput, output)
  rmSync(partial, { force: true })
  console.error(`wrote ${output}: ${JSON.stringify(counts)}`)
}

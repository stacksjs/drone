import { canopyByteLimit, id, invalid, numeric, record, time } from './canopy-input'
import { soilCentre, soilDecimal, soilPosition, soilReading } from './soil-reading'
import { teamWalkFiles } from './team-walk'

export type SoilWalk = ReturnType<typeof parseSoilWalk>
export type SoilSample = Omit<ReturnType<typeof soilReading>, 'registered'>

export function parseSoilWalk(input: unknown) {
  const row = record(input, 'version evidence visitId crs planSha256 visitSha256 approvedAtMs westM southM cellSizeM width height depthMm indices')
  const { evidence, crs, planSha256, visitSha256 } = row
  if (row.version !== 1 || (evidence !== 'synthetic' && evidence !== 'operator-imported')
    || typeof crs !== 'string' || !/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(crs)
    || typeof planSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(planSha256)
    || typeof visitSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(visitSha256)
    || !Array.isArray(row.indices) || !row.indices.length || row.indices.length > 10000) invalid()
  const width = numeric(row.width, 1, 4096, true), height = numeric(row.height, 1, 4096, true)
  const indices = row.indices.map(i => numeric(i, 0, width * height - 1, true))
  if (width * height > 327680 || new Set(indices).size !== indices.length) invalid()
  const grid = {
    width, height, approvedAtMs: time(row.approvedAtMs), depthMm: numeric(row.depthMm, 1, 10000, true),
    cellSizeM: numeric(row.cellSizeM, 0.001, 100), westM: numeric(row.westM, -1e8, 1e8), southM: numeric(row.southM, -1e8, 1e8),
  }
  for (const index of indices) {
    const target = soilCentre(grid, index)
    numeric(target.eastM, 100000, 900000)
    numeric(target.northM, 0, 1e7)
  }
  return { visitId: id(row.visitId), evidence, crs, planSha256, visitSha256, grid, indices }
}

function samplesFor(walk: SoilWalk, rows: unknown[]) {
  const planned = new Set(walk.indices), seen = new Set<string>()
  if (rows.length > planned.size) invalid()
  return rows.map(row => {
    const { registered, ...reading } = soilReading(row, walk.grid, planned)
    if (seen.has(reading.readingId)) invalid()
    planned.delete(reading.index)
    seen.add(reading.readingId)
    return reading
  })
}

export async function openSoilWalk(files: File[]) {
  async function read(file: File) {
    if (file.size < 1 || file.size > canopyByteLimit) invalid()
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength !== file.size) invalid()
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  }
  const roster = files.find(file => file.name === 'soil-walk.json')
  if (!roster || files.length > 33) invalid()
  const walk = parseSoilWalk(await read(roster))
  const saved = files.filter(file => file !== roster)
  const combined = files.length > 2
  const sources = combined ? teamWalkFiles(saved, /^readings-[a-z][a-z0-9-]{0,31}\.json$/, canopyByteLimit) : saved
  const teams: { file: string, count: number }[] = []
  const rows: unknown[] = []
  for (const file of sources) {
    const data = record(await read(file), 'version planSha256 visitSha256 readings')
    if (data.version !== 1 || data.planSha256 !== walk.planSha256 || data.visitSha256 !== walk.visitSha256
      || !Array.isArray(data.readings) || data.readings.length + rows.length > walk.indices.length) invalid()
    if (combined) {
      if (!data.readings.length) invalid()
      teams.push({ file: file.name, count: data.readings.length })
    }
    rows.push(...data.readings)
  }
  // Enforce one reading per cell and unique IDs across the entire walk.
  return { walk, samples: samplesFor(walk, rows), teams }
}

function soilFields(form: HTMLFormElement) {
  const fields = new FormData(form)
  function text(key: string) {
    const value = fields.get(key)
    if (typeof value !== 'string' || !value) invalid()
    return value
  }
  function number(key: string) {
    return soilDecimal(text(key))
  }
  function ppm(key: string) {
    const [whole, decimal = ''] = text(key).split('.')
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(text(key))) invalid()
    return Number(whole) * 10000 + Number(decimal.padEnd(4, '0'))
  }
  return { text, number, ppm }
}

export function checkSoilCell(walk: SoilWalk, form: HTMLFormElement) {
  const { number } = soilFields(form)
  const index = number('index')
  if (!walk.indices.includes(index)) invalid()
  const { inside } = soilPosition(walk.grid, index, number('eastM'), number('northM'), number('positionBoundM'))
  return inside
    ? 'Position and error bound fit inside cell ' + index + '. The operator checks map alignment and timing separately.'
    : 'Position or error bound reaches outside cell ' + index + ' or touches its edge. Recheck the cell and receiver readings.'
}

export function recordSoilSample(walk: SoilWalk, samples: SoilSample[], form: HTMLFormElement) {
  const { text, number, ppm } = soilFields(form)
  const utc = text('utc')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(utc)) invalid()
  const measuredAtMs = Date.parse(utc)
  if (!Number.isFinite(measuredAtMs) || new Date(measuredAtMs).toISOString() !== (utc.includes('.') ? utc : utc.replace('Z', '.000Z'))) invalid()
  return samplesFor(walk, [...samples, {
    index: number('index'), readingId: text('readingId'), probeId: text('probeId'), calibrationId: text('calibrationId'),
    depthMm: number('depthMm'), eastM: number('eastM'), northM: number('northM'), positionBoundM: number('positionBoundM'),
    measuredAtMs, clockBoundMs: number('clockBoundMs'), waterPpm: ppm('water'), errorPpm: ppm('error'),
  }])
}

export function releaseSoilDownload(url: string) {
  URL.revokeObjectURL(url)
}

export function soilDownload(walk: SoilWalk, samples: SoilSample[]) {
  const output = new Blob([JSON.stringify({
    version: 1, planSha256: walk.planSha256, visitSha256: walk.visitSha256, readings: samplesFor(walk, samples),
  }) + '\n'], { type: 'application/json' })
  if (output.size > canopyByteLimit) invalid()
  return URL.createObjectURL(output)
}

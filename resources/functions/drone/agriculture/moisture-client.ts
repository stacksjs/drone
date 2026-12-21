import { harvestByteLimit, harvestReadings, olderThanHarvestWindow } from './harvest'

function invalid(): never { throw new TypeError('Invalid independent moisture walk') }

async function load(plan: string, cutoff: string, measurements?: string, teams: { file: string, count: number }[] = []) {
  const { field, standard, zones, samples, planSha256 } = await harvestReadings(plan, cutoff, measurements)
  const csv = samples.join('\n') + '\n'
  if (csv.length > harvestByteLimit) invalid()
  const olderSamples = new Set<string>()
  const plots = Array.from(zones.values(), z => {
    let older = 0
    for (const sample of z.samples) {
      if (!olderThanHarvestWindow(sample.collectedUtc, cutoff, standard.maxAgeMinutes)) continue
      olderSamples.add(sample.sample)
      older++
    }
    const recent = z.samples.length - older
    return {
      name: z.zone, count: z.samples.length, recent, older, shortfall: Math.max(0, standard.minSites - recent),
      bounds: z.westMm / 1000 + ' to ' + z.eastMm / 1000 + ' m E · ' + z.southMm / 1000 + ' to ' + z.northMm / 1000 + ' m N',
    }
  })
  const pending = plots.filter(z => z.older > 0 || z.shortfall > 0)
  const entries = samples.slice(2).map(row => {
    const [sample, zone, east, north, radius, utc, , value, error] = row.split(',')
    return {
      sample: sample!, zone: zone!, utc: utc!, stale: olderSamples.has(sample!),
      reading: Number(value) / 100 + '% ± ' + Number(error) / 100 + ' pp',
      site: Number(east) / 1000 + ' E · ' + Number(north) / 1000 + ' N · ± ' + Number(radius) / 1000 + ' m',
    }
  })
  return {
    plan, planSha256, cutoff, csv, teams, method: standard.method, minSites: standard.minSites,
    field: field.field, visit: field.visit, source: field.source, crs: field.crs, revision: field.revision,
    zones: plots, entries, count: entries.length, pending, met: plots.length - pending.length,
    maxAgeMinutes: standard.maxAgeMinutes, older: olderSamples.size,
  }
}

export type MoistureWalk = Awaited<ReturnType<typeof load>>

export async function openMoistureWalk(files: File[], cutoff: string) {
  const plan = files.find(file => file.name === 'plan.csv')
  const saved = files.find(file => file.name === 'independent.csv')
  if (!plan || files.length > 33) invalid()
  async function read(file: File) {
    if (!file.size || file.size > harvestByteLimit) invalid()
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength !== file.size) invalid()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }
  const text = await read(plan)
  if (files.length === 1 || (files.length === 2 && saved)) return load(text, cutoff, saved ? await read(saved) : undefined)
  const parts = files.filter(file => file !== plan)
  if (parts.length < 2 || new Set(parts.map(file => file.name)).size !== parts.length
    || parts.some(file => !/^independent-[a-z][a-z0-9-]{0,31}\.csv$/.test(file.name))
    || parts.reduce((size, file) => size + file.size, 0) > harvestByteLimit) invalid()
  // File picker order varies by device. Stable source order keeps the
  // downloaded CSV and downstream evidence digest reproducible.
  parts.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const teams = [], rows: string[] = []
  for (const file of parts) {
    const { samples } = await harvestReadings(text, cutoff, await read(file))
    if (samples.length <= 2) invalid()
    teams.push({ file: file.name, count: samples.length - 2 })
    rows.push(...samples.slice(rows.length ? 2 : 0))
  }
  // Recheck across teams, including IDs, uncertainty boxes and zone limits.
  return load(text, cutoff, rows.join('\n') + '\n', teams)
}

export async function addMoisture(walk: MoistureWalk, data: FormData) {
  if (walk.teams.length) invalid()
  function text(key: string) {
    const value = data.get(key)
    if (typeof value !== 'string' || !value || /[,\r\n]/.test(value)) invalid()
    return value
  }
  function units(key: string, digits: number) {
    const value = text(key)
    if (!/^[0-9]{1,8}(\.[0-9]{1,3})?$/.test(value)) invalid()
    const [whole, fraction = ''] = value.split('.')
    if (fraction.length > digits) invalid()
    return Number(whole + fraction.padEnd(digits, '0'))
  }
  const row = [text('sample'), text('zone'), units('east', 3), units('north', 3), units('radius', 3),
    text('utc'), walk.method, units('moisture', 2), units('error', 2)]
  return load(walk.plan, walk.cutoff, walk.csv + row.join(',') + '\n')
}

export async function removeMoisture(walk: MoistureWalk, sample: string) {
  if (walk.teams.length || !walk.entries.some(row => row.sample === sample)) invalid()
  const rows = walk.csv.split('\n').filter((row, index) => index < 2 || !row.startsWith(sample + ','))
  return load(walk.plan, walk.cutoff, rows.join('\n'))
}

export function moistureDownload(walk: MoistureWalk) {
  return URL.createObjectURL(new Blob([walk.csv], { type: 'text/csv' }))
}

export function releaseMoistureDownload(url: string) {
  URL.revokeObjectURL(url)
}

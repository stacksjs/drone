import { harvestByteLimit, harvestReadings } from './harvest'

function invalid(): never { throw new TypeError('Invalid independent moisture walk') }

async function load(plan: string, cutoff: string, measurements?: string) {
  const { field, standard, zones, samples, planSha256 } = await harvestReadings(plan, cutoff, measurements)
  const csv = samples.join('\n') + '\n'
  if (csv.length > harvestByteLimit) invalid()
  const plots = Array.from(zones.values(), z => ({
    name: z.zone, count: z.samples.length,
    bounds: z.westMm / 1000 + ' to ' + z.eastMm / 1000 + ' m E · ' + z.southMm / 1000 + ' to ' + z.northMm / 1000 + ' m N',
  }))
  const entries = samples.slice(2).map(row => {
    const [sample, zone, east, north, radius, utc, , value, error] = row.split(',')
    return {
      sample: sample!, zone: zone!, utc: utc!, stale: Date.parse(cutoff) - Date.parse(utc!) > standard.maxAgeMinutes * 60000,
      reading: Number(value) / 100 + '% ± ' + Number(error) / 100 + ' pp',
      site: Number(east) / 1000 + ' E · ' + Number(north) / 1000 + ' N · ± ' + Number(radius) / 1000 + ' m',
    }
  })
  return {
    plan, planSha256, cutoff, csv, method: standard.method, minSites: standard.minSites,
    field: field.field, visit: field.visit, source: field.source, crs: field.crs, revision: field.revision,
    zones: plots, entries, count: entries.length, met: plots.filter(z => z.count >= standard.minSites).length,
  }
}

export type MoistureWalk = Awaited<ReturnType<typeof load>>

export async function openMoistureWalk(files: File[], cutoff: string) {
  const plan = files.find(file => file.name === 'plan.csv')
  const saved = files.find(file => file.name === 'independent.csv')
  if (!plan || files.length !== (saved ? 2 : 1)) invalid()
  async function read(file: File) {
    if (!file.size || file.size > harvestByteLimit) invalid()
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength !== file.size) invalid()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }
  return load(await read(plan), cutoff, saved ? await read(saved) : undefined)
}

export async function addMoisture(walk: MoistureWalk, data: FormData) {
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
  if (!walk.entries.some(row => row.sample === sample)) invalid()
  const rows = walk.csv.split('\n').filter((row, index) => index < 2 || !row.startsWith(sample + ','))
  return load(walk.plan, walk.cutoff, rows.join('\n'))
}

export function moistureDownload(walk: MoistureWalk) {
  return URL.createObjectURL(new Blob([walk.csv], { type: 'text/csv' }))
}

export function releaseMoistureDownload(url: string) {
  URL.revokeObjectURL(url)
}

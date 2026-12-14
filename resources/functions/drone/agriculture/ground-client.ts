import { utmPoint } from '../mapping/utm'
import { invalid, label, parseChecks, scoutingByteLimit, sources } from './scouting-input'

export type Finding = 'present' | 'absent' | 'unchecked'
export type GroundWalk = Awaited<ReturnType<typeof openGroundWalk>>

function fields(value: unknown, names: string): Record<string, unknown> {
  const keys = names.split(' ')
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length
    || keys.some(key => !Object.hasOwn(value, key))) invalid()
  return value as Record<string, unknown>
}

function point(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)
    || Math.abs(value[0]) > 180 || Math.abs(value[1]) > 90) invalid()
  return [value[0] as number, value[1] as number] as const
}

function describe(type: unknown, coordinates: unknown, properties: Record<string, unknown>) {
  const common = 'sample source surveySha256 '
  if (type === 'Point') {
    const { cellSizeM, utmCrs, eastM, northM } = fields(properties, common + 'cellSizeM utmCrs eastM northM')
    if (typeof utmCrs !== 'string' || typeof eastM !== 'number' || typeof northM !== 'number'
      || typeof cellSizeM !== 'number' || !Number.isFinite(cellSizeM) || cellSizeM <= 0) invalid()
    const [x, y] = point(coordinates)
    const [lon, lat] = utmPoint(utmCrs, eastM, northM)
    if (Math.abs(lon - x) > 1e-8 || Math.abs(lat - y) > 1e-8) invalid()
    return { task: 'Pest inspection', size: cellSizeM + ' m cell', location: lat + ', ' + lon, grid: utmCrs + ' · ' + eastM + ' E / ' + northM + ' N' }
  }
  const { lengthMm } = fields(properties, common + 'lengthMm')
  if (typeof lengthMm !== 'number' || !Number.isSafeInteger(lengthMm) || lengthMm <= 0) invalid()
  const parts = type === 'LineString' ? [coordinates] : type === 'MultiLineString' ? coordinates : invalid()
  if (!Array.isArray(parts) || !parts.length) invalid()
  const paths = parts.map(part => {
    if (!Array.isArray(part) || part.length < 2) invalid()
    return part.map(point)
  })
  const start = paths[0]![0]!, end = paths.at(-1)!.at(-1)!
  return { task: 'Fence damage', size: lengthMm / 1000 + ' m span', location: start[1] + ', ' + start[0] + ' to ' + end[1] + ', ' + end[0], grid: '' }
}

async function read(file: File, limit: number) {
  if (file.size < 1 || file.size > limit) invalid()
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
}

/** The operator retains survey.csv. Accept only its blind point or span export and a complete reference roster. */
export async function openGroundWalk(files: File[]) {
  const map = files.find(f => f.name === 'locations.geojson')
  const sheet = files.find(f => f.name.endsWith('.csv'))
  if (files.length !== 2 || !map || !sheet) invalid()
  const { surveySha256, truth } = parseChecks(await read(sheet, scoutingByteLimit))
  const collection = fields(JSON.parse(await read(map, 8 * 1024 * 1024)), 'type features')
  const features = collection.features
  if (collection.type !== 'FeatureCollection' || !Array.isArray(features) || features.length !== truth.size) invalid()
  const sites = features.map(raw => {
    const feature = fields(raw, 'type id geometry properties')
    const geometry = fields(feature.geometry, 'type coordinates')
    const sample = feature.id
    if (feature.type !== 'Feature' || typeof sample !== 'string' || !feature.properties || typeof feature.properties !== 'object') invalid()
    const props = feature.properties as Record<string, unknown>
    const finding = truth.get(sample)
    if (!finding || props.sample !== sample || props.surveySha256 !== surveySha256 || typeof props.source !== 'string') invalid()
    truth.delete(sample)
    return { sample, finding, source: label(props.source, sources), ...describe(geometry.type, geometry.coordinates, props) }
  })
  if (sites.some(site => site.source !== sites[0]!.source || site.task !== sites[0]!.task)) invalid()
  const walk = { surveySha256, sites }
  // Even a fully answered resumed worksheet must allow every answer to be withdrawn.
  if (serialize(walk, true).length > scoutingByteLimit) invalid()
  return walk
}

function serialize(walk: { surveySha256: string, sites: { sample: string, finding: Finding }[] }, blank = false) {
  const rows = walk.sites.map(site => site.sample + ',' + (blank ? 'unchecked' : site.finding)).sort()
  return ['checks-v1,' + walk.surveySha256, 'sample,reference', ...rows, ''].join('\n')
}

export function groundDownload(walk: GroundWalk) {
  return URL.createObjectURL(new Blob([serialize(walk)], { type: 'text/csv' }))
}

export function releaseGroundDownload(url: string) { URL.revokeObjectURL(url) }

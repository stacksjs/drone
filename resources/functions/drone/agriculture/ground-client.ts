import type { FenceGap } from './fence-gaps'
import { createObjectUrl, parseStrictJson, readBoundedUtf8File, releaseObjectUrl, utf8ByteLengthWithin } from '../shared/browser-files'
import { gapHeader, gapText, measuredGaps, walkChecks } from './fence-gaps'
import { utmPoint } from '../mapping/utm'
import type { CountUnit } from './scouting-input'
import { countFormats, invalid, label, pestChecksColumns, pestChecksLimit, pestCount, scoutingByteLimit, sources } from './scouting-input'
import { teamWalkFiles } from './team-walk'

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
    return { paths: [[[lon, lat] as const]], task: 'Pest inspection', size: cellSizeM + ' m cell', location: lat + ', ' + lon, grid: utmCrs + ' · ' + eastM + ' E / ' + northM + ' N' }
  }
  const { lengthMm } = fields(properties, common + 'lengthMm')
  if (typeof lengthMm !== 'number' || !Number.isSafeInteger(lengthMm) || lengthMm <= 0 || lengthMm > 1000000) invalid()
  const parts = type === 'LineString' ? [coordinates] : type === 'MultiLineString' ? coordinates : invalid()
  if (!Array.isArray(parts) || !parts.length) invalid()
  const paths = parts.map(part => {
    if (!Array.isArray(part) || part.length < 2) invalid()
    return part.map(point)
  })
  const start = paths[0]![0]!, end = paths.at(-1)!.at(-1)!
  return { paths, lengthMm, task: 'Fence damage', size: lengthMm / 1000 + ' m span', location: start[1] + ', ' + start[0] + ' to ' + end[1] + ', ' + end[0], grid: '' }
}

const read = (file: File, limit: number) => readBoundedUtf8File(file, limit, invalid)

/** The operator retains survey.csv. Accept only its blind point or span export and a complete reference roster. */
export async function openGroundWalk(files: File[]) {
  const map = files.find(f => f.name === 'locations.geojson')
  const sheet = files.find(f => f.name.endsWith('.csv'))
  if (files.length !== 2 || !map || !sheet) invalid()
  return groundWalk(await read(sheet, pestChecksLimit), await read(map, 8 * 1024 * 1024))
}

export class GroundOverlap extends Error {}

/** Each team returns the whole roster. An unchecked row with no context
 * leaves the site available. Never splice observations from two people. */
export async function openTeamGroundWalk(files: File[]) {
  const map = files.find(file => file.name === 'locations.geojson')
  if (!map || files.length > 33) invalid()
  const parts = teamWalkFiles(files.filter(file => file !== map), /^checks-[a-z][a-z0-9-]{0,31}\.csv$/, 8 * 1024 * 1024)
  const locations = groundMap(await read(map, 8 * 1024 * 1024))
  const teams = [], owners = new Map<string, string>()
  let merged: GroundWalk | undefined
  for (const file of parts) {
    const current = applyWalk(await read(file, pestChecksLimit), locations)
    merged ??= current
    if (merged.countUnit && current.countUnit && merged.countUnit !== current.countUnit) invalid()
    merged.countUnit ??= current.countUnit
    merged.detailed ||= current.detailed
    let checked = 0, contextOnly = 0
    for (const [index, site] of current.sites.entries()) {
      if (site.finding !== 'unchecked') checked++
      else if (site.weeds !== 'unchecked' || site.damage !== 'unchecked') contextOnly++
      else continue
      const previous = owners.get(site.sample)
      if (previous) throw new GroundOverlap('Both ' + previous + ' and ' + file.name + ' record ' + site.sample + '. Review the original walks before combining.')
      owners.set(site.sample, file.name)
      // Every input was checked against the same ordered map.
      merged.sites[index] = site
    }
    if (!checked && !contextOnly) invalid()
    teams.push({ file: file.name, checked, contextOnly })
  }
  // Reopen the actual output to enforce format and size limits after merging.
  return { walk: applyWalk(serializeGround(merged ?? invalid()), locations), teams }
}

export function groundWalk(csv: string, locations: string) {
  return applyWalk(csv, groundMap(locations))
}

function groundMap(locations: string) {
  if (typeof locations !== 'string' || !utf8ByteLengthWithin(locations, 8 * 1024 * 1024)) invalid()
  let parsed: unknown
  try { parsed = parseStrictJson(locations) }
  catch { invalid() }
  const collection = fields(parsed, 'type features')
  const features = collection.features
  if (collection.type !== 'FeatureCollection' || !Array.isArray(features) || !features.length || features.length > 10000) invalid()
  const sites = features.map(raw => {
    const feature = fields(raw, 'type id geometry properties')
    const geometry = fields(feature.geometry, 'type coordinates')
    const sample = feature.id
    if (feature.type !== 'Feature' || typeof sample !== 'string' || !feature.properties || typeof feature.properties !== 'object') invalid()
    const props = feature.properties as Record<string, unknown>
    if (props.sample !== sample || typeof props.source !== 'string') invalid()
    return { sample, survey: props.surveySha256, source: label(props.source, sources), ...describe(geometry.type, geometry.coordinates, props) }
  })
  if (sites.some(site => site.source !== sites[0]!.source || site.task !== sites[0]!.task)) invalid()
  return sites
}

function applyWalk(csv: string, locations: ReturnType<typeof groundMap>) {
  const { surveySha256, truth, context, counts, countUnit, ranges } = walkChecks(csv)
  if (locations.length !== truth.size) invalid()
  const sites = locations.map(({ sample, survey, ...description }) => {
    const finding = truth.get(sample)
    if (!finding || survey !== surveySha256 || (ranges && !description.lengthMm)) invalid()
    truth.delete(sample)
    const { weeds, damage } = context?.get(sample) ?? { weeds: 'unchecked', damage: 'unchecked' } as const
    const gaps = measuredGaps(ranges?.get(sample) ?? '', description.lengthMm ?? 0, finding)
    return { sample, finding, weeds, damage, gaps, count: counts?.get(sample) ?? null, ...description }
  })
  const crop = sites[0]!.task === 'Pest inspection'
  if (!crop && (context || sites.length > 256)) invalid()
  const walk = { surveySha256, sites, detailed: !!context, countUnit }
  // Even a fully answered resumed worksheet must allow every answer to be withdrawn.
  const sampleNameSum = sites.reduce((sum, s) => sum + s.sample.length, 0)
  if (!context) {
    const basicHeader = ('checks-v1,' + surveySha256 + '\nsample,reference\n').length
    const basicRowSuffix = ',unchecked\n'.length
    if (basicHeader + sampleNameSum + sites.length * basicRowSuffix > scoutingByteLimit) invalid()
  }
  if (crop) {
    const detailedHeader = countUnit
      ? (countFormats[countUnit].version + ',' + surveySha256 + '\n' + countFormats[countUnit].columns + '\n').length
      : ('pest-checks-v2,' + surveySha256 + '\n' + pestChecksColumns + '\n').length
    const detailedRowSuffix = countUnit ? ',unchecked,unchecked,unchecked,,\n'.length : ',unchecked,unchecked,unchecked\n'.length
    if (detailedHeader + sampleNameSum + sites.length * detailedRowSuffix > pestChecksLimit) invalid()
  }
  const longest = ',present,unchecked,unchecked,99999,999999\n'.length
  const formats = countUnit ? [countFormats[countUnit]] : Object.values(countFormats)
  const headerSize = Math.max(...formats.map(f => [f.version + ',' + surveySha256, f.columns, ''].join('\n').length))
  if (crop && headerSize + sampleNameSum + sites.length * longest > pestChecksLimit) invalid()
  return walk
}

/** Whole-span responses only. This is independent of image coverage and GPS travel. */
export function fenceProgress(walk: GroundWalk | null) {
  if (!walk || walk.sites[0]?.task !== 'Fence damage') return null
  let answered = 0, pending = 0
  for (const site of walk.sites) {
    const length = site.lengthMm ?? invalid()
    if (site.finding === 'unchecked') pending += length
    else answered += length
  }
  return { totalM: (answered + pending) / 1000, answeredM: answered / 1000, pendingM: pending / 1000 }
}

export function serializeGround(walk: { surveySha256: string, detailed: boolean, countUnit: CountUnit | null, sites: { sample: string, finding: Finding, weeds: Finding, damage: Finding, lengthMm?: number, gaps?: FenceGap[], count?: ReturnType<typeof pestCount> | null }[] }, blank = false) {
  const counted = walk.countUnit ? countFormats[walk.countUnit] : null
  const detailed = counted || walk.detailed || walk.sites.some(s => s.weeds !== 'unchecked' || s.damage !== 'unchecked')
  const measured = !blank && walk.sites.some(s => s.gaps?.length)
  if (measured && (detailed || walk.sites.length > 256)) invalid()
  const rows = walk.sites.map(site => {
    const values = detailed ? [site.finding, site.weeds, site.damage] : [site.finding]
    const row = [site.sample, ...values.map(v => blank ? 'unchecked' : v)]
    if (measured) {
      const text = gapText(site.gaps ?? [])
      measuredGaps(text, site.lengthMm ?? invalid(), site.finding)
      row.push(text)
    }
    if (site.count && (!counted || site.count.unit !== walk.countUnit)) invalid()
    if (counted) {
      if (site.count && !blank) {
        const { checked, pests } = pestCount(site.count.unit, String(site.count.checked), String(site.count.pests), site.finding)
        row.push(String(checked), String(pests))
      }
      else row.push('', '')
    }
    return row.join(',')
  }).sort()
  if (measured) return ['fence-gaps-v1,' + walk.surveySha256, gapHeader, ...rows, ''].join('\n')
  if (counted) return [counted.version + ',' + walk.surveySha256, counted.columns, ...rows, ''].join('\n')
  const prefix = detailed ? 'pest-checks-v2,' : 'checks-v1,'
  return [prefix + walk.surveySha256, detailed ? pestChecksColumns : 'sample,reference', ...rows, ''].join('\n')
}

export function groundDownload(walk: GroundWalk) {
  return createObjectUrl(new Blob([serializeGround(walk)], { type: 'text/csv' }))
}

export function releaseGroundDownload(url: string) { releaseObjectUrl(url) }

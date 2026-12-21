import { fenceCoverage } from './fence-coverage'
import { fieldPlot } from './field-plot'
import { matchPlan, savedSelection, worksheetReceipt } from './scouting-plan'
import { scoreDraw } from './blind-draw'
import { fenceProgress, groundWalk } from './ground-client'
import { countPests, countScouting } from './scouting-counts'
import { invalid, parseSurvey, pestChecksLimit, scoutingByteLimit } from './scouting-input'

async function hash(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function read(file: File, max: number) {
  if (!file.size || file.size > max) invalid()
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) invalid()
  const sha256 = await hash(bytes)
  return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), sha256 }
}

// Only the baseline and the latest image supply the current loss comparison.
export function pixelReuseBySite(text: string, observations: Map<string, string>, source: string) {
  return supportBySite(JSON.parse(text), observations, source, 'reuse')
}

function supportBySite(registration: Record<string, unknown>, observations: Map<string, string>, source: string, reason: 'reuse' | 'loss') {
  const loss = reason === 'loss'
  const rows = loss ? registration.unsupportedCellsByVisit : registration.reusedCellsByVisit
  const total = loss ? registration.unsupportedLossCells : registration.reusedPixelCells
  if ((registration.profile !== 'plane-registration-v1' && registration.profile !== 'plane-registration-v2' && registration.profile !== 'plane-archive-v1') || registration.source !== source
    || typeof registration.visits !== 'number' || !Number.isSafeInteger(registration.visits) || registration.visits < 2 || registration.visits > 64) invalid()
  // Older receipts may give only a total. Never attribute that total to today's cells.
  if (rows === undefined) {
    if (loss && total !== undefined) invalid()
    return undefined
  }
  if (!Array.isArray(rows) || rows.length !== registration.visits) invalid()
  const affected = new Map<string, string>()
  let count = 0
  for (const [index, cells] of rows.entries()) {
    if (!Array.isArray(cells) || (loss && index === 0 && cells.length)) invalid()
    let previous = -1
    for (const cell of cells) {
      if (!Number.isSafeInteger(cell) || cell <= previous || cell >= observations.size) invalid()
      previous = cell
      count++
      if (index !== 0 && index !== rows.length - 1) continue
      const sample = 'cell-' + cell
      if (observations.get(sample) !== 'unknown') invalid()
      affected.set(sample, index === 0 ? 'baseline' : affected.has(sample) ? 'baseline and latest visit' : 'latest visit')
    }
  }
  if (!count || count !== total) invalid()
  return affected
}

export async function reviewGround(files: File[], expected: string) {
  const byName = new Map(files.map(file => [file.name, file]))
  if (byName.size !== files.length || !/^[0-9a-f]{64}$/.test(expected)) invalid()
  const plan = byName.get('plan.json')
  byName.delete('plan.json')
  if (byName.size !== 4 && byName.size !== 5) invalid()
  const take = (name: string) => byName.get(name) ?? invalid()
  const manifest = await read(take('manifest.json'), 1024 * 1024)
  if (manifest.sha256 !== expected) invalid()
  const receipt = JSON.parse(manifest.text)
  if (!Array.isArray(receipt.files)) invalid()
  async function original(path: string, file: File, limit: number) {
    const matches = receipt.files.filter((row: { path: string }) => row.path === path)
    const source = await read(file, limit)
    if (matches.length !== 1 || matches[0].sha256 !== source.sha256 || matches[0].bytes !== file.size) invalid()
    return source
  }
  const survey = await original('survey.csv', take('survey.csv'), scoutingByteLimit)
  const map = await original('blind/locations.geojson', take('locations.geojson'), 8 * 1024 * 1024)
  const checks = await read(take('ground-checks.csv'), pestChecksLimit)
  const walk = groundWalk(checks.text, map.text)
  const { source, task, observations } = parseSurvey(survey.text, survey.sha256)
  const crop = task === 'pest'
  if (survey.sha256 !== walk.surveySha256 || source !== walk.sites[0]!.source
    || (!crop && task !== 'fence-damage') || crop !== (walk.sites[0]!.task === 'Pest inspection')
    || receipt.profile !== (crop ? 'rgb-loss-v1' : 'rail-contrast-v1')) invalid()
  if (byName.size !== 5 && walk.sites.some(s => s.gaps.length)) invalid()
  const registration = crop && byName.size === 5
    ? JSON.parse((await original('registration.json', take('registration.json'), 1024 * 1024)).text)
    : undefined
  const repeated = registration === undefined ? undefined : supportBySite(registration, observations, source, 'reuse')
  const unsupported = registration === undefined ? undefined : supportBySite(registration, observations, source, 'loss')
  const coverage = !crop && byName.size === 5
    ? fenceCoverage((await original('report.json', take('report.json'), 32 * 1024 * 1024)).text, walk, observations)
    : null
  const totals = countScouting(observations, new Map(walk.sites.map(s => [s.sample, s.finding])))
  const counts = walk.countUnit ? countPests(observations,
    new Map(walk.sites.flatMap(s => s.count ? [[s.sample, s.count] as const] : [])), walk.countUnit) : null
  const paths = fieldPlot(walk.sites)
  const sites = walk.sites.map((site, i) => {
    const prediction = observations.get(site.sample)!
    const present = site.finding === 'present'
    const status = prediction === 'unknown' ? 'Unknown survey'
      : site.finding === 'unchecked' ? 'Unchecked'
        : prediction === 'flagged' ? (present ? 'Found' : 'False alarm') : (present ? 'Miss' : 'Absent')
    const color = { 'Unknown survey': '#a78bfa', Unchecked: '#6b7280', Found: '#fb923c', 'False alarm': '#facc15', Miss: '#fb7185', Absent: '#5eead4' }[status]
    const priority = status === 'Miss' ? 0 : status === 'False alarm' ? 1 : present ? 2 : prediction === 'flagged' ? 3 : 4
    return { ...site, unsupportedLoss: unsupported?.has(site.sample), pixelReuse: repeated?.get(site.sample), prediction, status, color, priority, path: paths[i]!.path, section: coverage?.sections.get(site.sample) }
  })
  sites.sort((a, b) => a.priority - b.priority)
  let saved
  if (plan) {
    const { text } = await read(plan, 1024)
    const content = savedSelection(survey.sha256, [...observations.keys()], text)
    const digest = (value: string) => hash(new TextEncoder().encode(value).buffer)
    saved = matchPlan(text, worksheetReceipt(content, await digest(content.csv), await digest(content.selection)))
  }
  return { saved, source, crop, counts, detailed: walk.detailed, unsupportedLossCells: unsupported?.size, repeatedCells: repeated?.size, progress: fenceProgress(walk), coverage, totals, sites, checksSha256: checks.sha256, surveySha256: survey.sha256 }
}

export type GroundReview = Awaited<ReturnType<typeof reviewGround>>

export function surveyFollowUp(review: GroundReview | null, selected: string) {
  if (!review) return []
  const { totals, sites } = review
  return (['clear', 'flagged', 'unknown'] as const).map((prediction) => {
    const pending = sites.filter(site => site.prediction === prediction && site.finding === 'unchecked')
    const position = pending.findIndex(site => site.sample === selected) + 1
    const next = pending[position] ?? pending[0]
    const label = { clear: 'Clear', flagged: 'Flagged', unknown: 'Unknown' }[prediction]
    const bound = prediction === 'clear' ? totals.errorBounds.misses : totals.errorBounds.falseAlarms
    let detail = 'No predictions in this group'
    if (prediction === 'unknown') {
      detail = totals.unknownCoverage + ' outside both ranges'
    }
    else if (bound) {
      const quantity = bound.min === bound.max ? String(bound.min) : bound.min + ' to ' + bound.max
      detail = (prediction === 'clear' ? 'Misses' : 'False alarms') + ' · ' + quantity + ' of ' + bound.samples
    }
    return { prediction, label, detail, position, pending: pending.length, next: next?.sample ?? '' }
  })
}

export function pestCountRows(review: GroundReview | null) {
  if (!review?.counts) return []
  const { counts, totals } = review
  return (['flagged', 'clear', 'unknown'] as const).map((key) => {
    const group = counts[key], results = totals[key]
    const sites = results.present + results.absent + results.unchecked
    const label = { flagged: 'Flagged', clear: 'Clear', unknown: 'Unknown' }[key]
    const heading = label + ' · ' + group.sites + ' of ' + sites + ' sites counted'
    const zeros = review.sites.filter(site => site.prediction === key && site.count?.pests === 0)
    const zeroUnits = zeros.reduce((sum, site) => sum + site.count!.checked, 0)
    const missing = 'Without counts · ' + (results.present - (group.sites - zeros.length)) + ' present · '
      + (results.absent - zeros.length) + ' absent · ' + results.unchecked + ' unchecked'
    if (!group.sites) return { heading, zeroes: '', missing: sites ? missing : '', detail: sites ? 'No count recorded' : 'No sites in this group' }
    const tillers = group.tillers !== undefined
    const checked = tillers ? group.tillers : group.plants
    const rate = tillers ? group.pestsPerTiller : group.pestsPerPlant
    const unit = tillers ? 'tiller' : 'plant'
    // Keep small positive rates visible even on large worksheets.
    const value = rate === null || rate === undefined ? invalid() : Number(rate.toPrecision(4))
    const pests = group.pests === 1 ? '1 pest' : group.pests + ' pests'
    const inspected = checked + ' ' + unit + (checked === 1 ? '' : 's')
    const zeroes = zeros.length
      ? 'Zero pests at ' + zeros.length + (zeros.length === 1 ? ' site' : ' sites') + ' · ' + zeroUnits + ' of ' + inspected
      : 'No recorded zeroes'
    return { heading, zeroes, missing, detail: pests + ' on ' + inspected + ' · ' + value + ' per ' + unit }
  })
}

export function cropShortcuts(review: GroundReview | null, selected: string) {
  if (!review?.crop) return []
  const { sites } = review
  function group(id: string, label: string, matches: (site: GroundReview['sites'][number]) => boolean) {
    const members = sites.filter(matches)
    const position = members.findIndex(site => site.sample === selected) + 1
    const next = members[position] ?? members[0]
    return { id, label, position, total: members.length, next: next?.sample ?? '' }
  }
  const groups = [group('pests', 'Pest present', site => site.finding === 'present')]
  if (review.detailed) {
    groups.push(group('weeds', 'Weeds present', site => site.weeds === 'present'),
      group('damage', 'Damage present', site => site.damage === 'present'),
      group('context', 'Weeds or damage unchecked', site => site.weeds === 'unchecked' || site.damage === 'unchecked'))
  }
  if (review.counts)
    groups.push(group('zero', 'Recorded zero pests', site => site.count?.pests === 0),
      group('uncounted', 'Finding without count', site => site.finding !== 'unchecked' && !site.count))
  groups.push(group('unchecked', 'Pest unchecked', site => site.finding === 'unchecked'),
    group('unknown', 'Survey unknown', site => site.prediction === 'unknown'))
  return groups
}

export function reviewDraw(report: GroundReview | null, seed: string, size: string) {
  if (report?.saved) return scoreDraw(report.sites, report.saved.walkNumber, String(report.saved.size))
  return report ? scoreDraw(report.sites, seed, size) : null
}

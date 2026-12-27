import { parseJsonSafe, readBoundedBytes } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
import { isPlainRecord } from '../shared/plain-data'
import { fenceCoverage } from './fence-coverage'
import { fieldPlot } from './field-plot'
import { matchPlan, savedSelection, worksheetReceipt } from './scouting-plan'
import { scoreDraw } from './blind-draw'
import { fenceProgress, groundWalk } from './ground-client'
import { countPests, countScouting } from './scouting-counts'
import { invalid, parseSurvey, pestChecksLimit, scoutingByteLimit } from './scouting-input'

async function read(file: File, max: number) {
  const bytes = await readBoundedBytes(file, max, invalid)
  const sha256 = await sha256HexWeb(bytes)
  return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), sha256, bytes: bytes.byteLength }
}

// Only the baseline and the latest image supply the current loss comparison.
export function pixelReuseBySite(text: string, observations: Map<string, string>, source: string) {
  const parsed = parseJsonSafe(text, invalid)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) invalid()
  return supportBySite(parsed as Record<string, unknown>, observations, source, 'reuse')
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
  const receipt = parseJsonSafe(manifest.text, invalid)
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || !Array.isArray((receipt as Record<string, unknown>).files)) invalid()
  const receiptRecord = receipt as { files: unknown[], profile?: unknown }
  const receiptFiles = receiptRecord.files.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid()
    const entry = row as Record<string, unknown>
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || typeof entry.bytes !== 'number') invalid()
    return { path: entry.path, sha256: entry.sha256, bytes: entry.bytes }
  })
  async function original(path: string, file: File, limit: number) {
    const matches = receiptFiles.filter(row => row.path === path)
    const source = await read(file, limit)
    if (matches.length !== 1 || matches[0]!.sha256 !== source.sha256 || matches[0]!.bytes !== source.bytes) invalid()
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
    || receiptRecord.profile !== (crop ? 'rgb-loss-v1' : 'rail-contrast-v1')) invalid()
  if (byName.size !== 5 && walk.sites.some(s => s.gaps.length)) invalid()
  let registration: Record<string, unknown> | undefined
  if (crop && byName.size === 5) {
    const parsedRegistration = parseJsonSafe((await original('registration.json', take('registration.json'), 1024 * 1024)).text, invalid)
    if (!isPlainRecord(parsedRegistration)) invalid()
    registration = parsedRegistration
  }
  const repeated = registration === undefined ? undefined : supportBySite(registration, observations, source, 'reuse')
  const unsupported = registration === undefined ? undefined : supportBySite(registration, observations, source, 'loss')
  const coverage = !crop && byName.size === 5
    ? fenceCoverage((await original('report.json', take('report.json'), 8 * 1024 * 1024)).text, walk, observations)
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
    return { ...site, unsupportedLoss: unsupported?.has(site.sample), pixelReuse: repeated?.get(site.sample), prediction, status, color, priority, path: paths[i]!.path, shape: paths[i]!, section: coverage?.sections.get(site.sample) }
  })
  sites.sort((a, b) => a.priority - b.priority)
  let saved
  if (plan) {
    const { text } = await read(plan, 1024)
    const content = savedSelection(survey.sha256, [...observations.keys()], text)
    const digest = (value: string) => sha256HexWeb(new TextEncoder().encode(value))
    saved = matchPlan(text, worksheetReceipt(content, await digest(content.csv), await digest(content.selection)))
  }
  return { saved, source, crop, counts, detailed: walk.detailed, unsupportedLossCells: unsupported?.size, repeatedCells: repeated?.size, progress: fenceProgress(walk), coverage, totals, sites, checksSha256: checks.sha256, surveySha256: survey.sha256 }
}

export type GroundReview = Awaited<ReturnType<typeof reviewGround>>

type GroundReviewSite = GroundReview['sites'][number]
interface IndexedGroup { id: string, label: string, samples: string[], positions: Map<string, number> }
interface ReviewIndex {
  bySample: Map<string, GroundReviewSite>
  pending: Record<'clear' | 'flagged' | 'unknown', { samples: string[], positions: Map<string, number> }>
  shortcuts: IndexedGroup[]
}

const reviewIndexCache = new WeakMap<GroundReview, ReviewIndex>()

function buildPositions(samples: string[]) {
  const positions = new Map<string, number>()
  for (let i = 0; i < samples.length; i++) positions.set(samples[i]!, i)
  return { samples, positions }
}

function getReviewIndex(review: GroundReview): ReviewIndex {
  const cached = reviewIndexCache.get(review)
  if (cached) return cached
  const bySample = new Map<string, GroundReviewSite>()
  const clearPending: string[] = []
  const flaggedPending: string[] = []
  const unknownPending: string[] = []
  const pests: string[] = []
  const weeds: string[] = []
  const damage: string[] = []
  const context: string[] = []
  const zero: string[] = []
  const uncounted: string[] = []
  const unchecked: string[] = []
  const unknown: string[] = []

  for (const site of review.sites) {
    bySample.set(site.sample, site)
    if (site.finding === 'unchecked') {
      if (site.prediction === 'clear') clearPending.push(site.sample)
      else if (site.prediction === 'flagged') flaggedPending.push(site.sample)
      else unknownPending.push(site.sample)
    }
    if (review.crop) {
      if (site.finding === 'present') pests.push(site.sample)
      if (review.detailed) {
        if (site.weeds === 'present') weeds.push(site.sample)
        if (site.damage === 'present') damage.push(site.sample)
        if (site.weeds === 'unchecked' || site.damage === 'unchecked') context.push(site.sample)
      }
      if (review.counts) {
        if (site.count?.pests === 0) zero.push(site.sample)
        if (site.finding !== 'unchecked' && !site.count) uncounted.push(site.sample)
      }
      if (site.finding === 'unchecked') unchecked.push(site.sample)
      if (site.prediction === 'unknown') unknown.push(site.sample)
    }
  }

  const shortcuts: IndexedGroup[] = []
  if (review.crop) {
    shortcuts.push({ id: 'pests', label: 'Pest present', ...buildPositions(pests) })
    if (review.detailed) {
      shortcuts.push(
        { id: 'weeds', label: 'Weeds present', ...buildPositions(weeds) },
        { id: 'damage', label: 'Damage present', ...buildPositions(damage) },
        { id: 'context', label: 'Weeds or damage unchecked', ...buildPositions(context) },
      )
    }
    if (review.counts) {
      shortcuts.push(
        { id: 'zero', label: 'Recorded zero pests', ...buildPositions(zero) },
        { id: 'uncounted', label: 'Finding without count', ...buildPositions(uncounted) },
      )
    }
    shortcuts.push(
      { id: 'unchecked', label: 'Pest unchecked', ...buildPositions(unchecked) },
      { id: 'unknown', label: 'Survey unknown', ...buildPositions(unknown) },
    )
  }

  const index: ReviewIndex = {
    bySample,
    pending: {
      clear: buildPositions(clearPending),
      flagged: buildPositions(flaggedPending),
      unknown: buildPositions(unknownPending),
    },
    shortcuts,
  }
  reviewIndexCache.set(review, index)
  return index
}

export function findReviewSite(review: GroundReview | null, selected: string) {
  return review ? getReviewIndex(review).bySample.get(selected) : undefined
}

export function surveyFollowUp(review: GroundReview | null, selected: string) {
  if (!review) return []
  const { totals } = review
  const { pending } = getReviewIndex(review)
  return (['clear', 'flagged', 'unknown'] as const).map((prediction) => {
    const group = pending[prediction]
    const idx = group.positions.get(selected)
    const position = idx === undefined ? 0 : idx + 1
    const next = group.samples[position] ?? group.samples[0]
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
    return { prediction, label, detail, position, pending: group.samples.length, next: next ?? '' }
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
  return getReviewIndex(review).shortcuts.map((group) => {
    const idx = group.positions.get(selected)
    const position = idx === undefined ? 0 : idx + 1
    const next = group.samples[position] ?? group.samples[0]
    return { id: group.id, label: group.label, position, total: group.samples.length, next: next ?? '' }
  })
}

export function reviewDraw(report: GroundReview | null, seed: string, size: string) {
  if (report?.saved) return scoreDraw(report.sites, report.saved.walkNumber, String(report.saved.size))
  return report ? scoreDraw(report.sites, seed, size) : null
}

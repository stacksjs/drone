import { createObjectUrl, parseStrictJson, readBoundedUtf8File, releaseObjectUrl } from '../shared/browser-files'
import { landingDwellMs } from './mission-budget'
import { importSurveyField, surveyFieldGaps, surveyFieldPreview } from './field'
import { headingSummary, prepareDirections } from './headings'
import { createSurveyCampaign } from './planner'

export async function planFieldFiles(files: File[]) {
  const field = files.find(f => f.name.endsWith('.geojson'))
  const costs = files.find(f => f.name === 'survey-packs.json')
  const disk = files.find(f => f.name === 'survey-series.json')
  const settings = files.find(f => f !== costs && f !== disk && f.name.endsWith('.json'))
  if (files.length !== 2 + Number(!!costs) + Number(!!disk) || !field || !settings || field.size > 262144 || settings.size > 8 * 1024 * 1024
    || (costs && costs.size > 4096) || (disk && disk.size > 4096))
    throw new TypeError('Select one .geojson field up to 256 KiB, one .json configuration up to 8 MiB and optional survey-packs.json and survey-series.json files up to 4 KiB each.')
  const fail = (): never => {
    throw new TypeError('Select one .geojson field up to 256 KiB, one .json configuration up to 8 MiB and optional survey-packs.json and survey-series.json files up to 4 KiB each.')
  }
  const config = parseStrictJson(await readBoundedUtf8File(settings, 8 * 1024 * 1024, fail))
  const series = disk ? parseStrictJson(await readBoundedUtf8File(disk, 4096, fail)) : undefined
  const packs = costs ? parseStrictJson(await readBoundedUtf8File(costs, 4096, fail)) : undefined
  const input = importSurveyField(config, await readBoundedUtf8File(field, 262144, fail))
  return {
    ...fieldSource(input, series, packs),
    split: (headingDeg: number) => fieldSource({ ...input, headingDeg, simulatorSplit: true }, series, packs),
  }
}

function fieldSource(input: unknown, series: unknown, packs: unknown) {
  const plan = prepareDirections(input, series, packs)
  return {
    original: plan.original && displayField(plan.original, packs),
    rejection: plan.rejection, requested: plan.requested, priced: packs !== undefined,
    compare: plan.compare,
    preview: (headingDeg: number) => displayField(plan.preview(headingDeg), packs),
  }
}

function inventoryShortfall(row: ReturnType<typeof headingSummary>) {
  return row.chargedPackLimit !== undefined && row.minimumPacksInWindow != null && row.minimumPacksInWindow > row.chargedPackLimit
    ? row.minimumPacksInWindow - row.chargedPackLimit : 0
}

function displayField(plan: ReturnType<typeof createSurveyCampaign>, packs: unknown) {
  const { boundary, holes, ...settings } = plan.config
  const north = boundary.map(p => p[0]), east = boundary.map(p => p[1])
  const n = (Math.min(...north) + Math.max(...north)) / 2
  const e = (Math.min(...east) + Math.max(...east)) / 2
  const scale = 288 / Math.max(Math.max(...north) - Math.min(...north), Math.max(...east) - Math.min(...east))
  const point = (p: number[]) => [160 + (p[1]! - e) * scale, 160 - (p[0]! - n) * scale].join(',')
  const summary = headingSummary(plan, packs)
  const { edge, missingCentresM, singleCentresM } = plan.coverage
  const dots = (points: number[][]) => points.map(p => 'M' + point(p) + ' h0').join(' ')
  const gaps = surveyFieldGaps(plan)
  const { totalCents, packs: count, visits } = summary
  const shortage = inventoryShortfall(summary)
  const cost = shortage ? 'The visit needs at least ' + summary.minimumPacksInWindow + (summary.minimumPacksInWindow === 1 ? ' charged pack.' : ' charged packs.') + ' Available at departure · ' + summary.chargedPackLimit
    : totalCents === null ? 'No pack schedule meets the time window.'
    : count + (count === 1 ? ' pack' : ' packs') + ' · $' + (totalCents / 100).toFixed(2)
      + (summary.visit ? ' for packs, travel, crew and supervision across ' : ' for packs and crew across ') + visits + (visits === 1 ? ' visit' : ' visits')
  return {
    ...summary, cost, reservePercent: settings.power.reservePercent,
    simulatorSplit: !!settings.simulatorSplit,
    landingDwellMs: landingDwellMs(settings.deadlineModel),
    canSplit: !settings.simulatorSplit && !plan.series && summary.simulatorBlockers.length > 0
      && summary.simulatorBlockers.every(reason => ['mission-duration', 'task-count', 'task-timeout', 'mission-validation'].includes(reason)),
    flightRows: plan.flights.map((flight, index) => {
      const { firstLane, lastLane, marginAboveReserveWh: margin, estimatedPhotos } = flight
      const lanes = firstLane === lastLane ? firstLane : firstLane + ' to ' + lastLane
      const remaining = margin === 0 ? 'No margin above reserve'
        : (margin < .01 ? 'Under 0.01' : margin.toFixed(2)) + ' Wh above reserve'
      return 'Flight ' + (index + 1) + ' · ' + lanes + ' · ' + estimatedPhotos
        + (estimatedPhotos === 1 ? ' photo' : ' photos') + ' · ' + remaining
    }),
    visitTime: shortage ? 'Short by ' + shortage + (shortage === 1 ? ' pack' : ' packs') + ' within the visit window'
      : summary.visit
      ? summary.visit.onSiteSeconds + ' s on site · ' + summary.visit.totalSeconds + ' s including travel and processing · '
        + (summary.windowSeconds! - summary.visit.totalSeconds) + ' s spare'
      : summary.fastestSeconds ? 'Fastest visit exceeds the window by ' + (summary.fastestSeconds - summary.windowSeconds!) + ' s' : '',
    disk: plan.series ? plan.series.totalBudgetBytes / 1048576 + ' MiB total · ' + plan.series.photoLimit
      + ' photos per flight at most · ' + plan.series.maxCycleMs + ' ms cycle budget' : '',
    outline: [boundary, ...holes].map(r => 'M' + r.map(point).join(' L') + ' Z').join(' '),
    passes: plan.lanes.map(l => 'M' + point(l.fromM) + ' L' + point(l.toM)).join(' '),
    gaps: dots([...missingCentresM, ...edge.missingM]),
    singles: dots([...singleCentresM, ...edge.singleM]),
    gapMap: gaps.features.length ? JSON.stringify(gaps) : null,
    edgeSpacing: Math.ceil(edge.maxSpacingM * 100) / 100,
    area: plan.areaM2.toFixed(1), camera: settings.calibration.evidence, minutes: Math.ceil(plan.estimatedSeconds / 60),
    energy: plan.requiredWh.toFixed(1), covered: plan.coverage.coveredSamples,
    geojson: JSON.stringify(surveyFieldPreview(plan)), settings: JSON.stringify(settings, null, 2),
  }
}

export async function fieldChoices(source: Awaited<ReturnType<typeof planFieldFiles>>, progress: (done: number) => void) {
  const { options, best, rejected, simulatorCandidate } = await source.compare(async done => {
    await new Promise(resolve => setTimeout(resolve, 0))
    progress(done)
  })
  const priced = source.priced
  const choices = options.map(row => {
    const cost = !priced ? '' : inventoryShortfall(row) ? ' · Insufficient packs' : row.totalCents === null ? ' · Outside window' : ' · $' + (row.totalCents / 100).toFixed(2)
    const caption = row.headingDeg === source.requested ? ' · Original' : ''
    const status = row === best ? ' · Best' : row.eligible ? '' : ' · Unranked'
    return {
      angle: String(row.headingDeg),
      label: row.headingDeg + '° · ' + row.flights + (row.flights === 1 ? ' flight' : ' flights')
        + ' · ' + row.requiredWh.toFixed(1) + ' Wh' + cost + caption + status,
    }
  })
  return {
    choices, priced, best: best ? String(best.headingDeg) : '',
    simulation: simulatorCandidate ? String(simulatorCandidate.headingDeg) : '',
    rejected: rejected.map(r => r.headingDeg + '° · ' + r.reason),
  }
}

export function fieldDownloads(plan: ReturnType<typeof displayField>) {
  const map = createObjectUrl(new Blob([plan.geojson], { type: 'application/geo+json' }))
  let gaps: string | null = null
  try {
    if (plan.gapMap) gaps = createObjectUrl(new Blob([plan.gapMap], { type: 'application/geo+json' }))
    const config = createObjectUrl(new Blob([plan.settings], { type: 'application/json' }))
    return { map, config, gaps }
  }
  catch (error) {
    releaseObjectUrl(map)
    releaseObjectUrl(gaps)
    throw error
  }
}

export function releaseField(urls: ReturnType<typeof fieldDownloads> | null) {
  if (!urls) return
  releaseObjectUrl(urls.map)
  releaseObjectUrl(urls.config)
  releaseObjectUrl(urls.gaps)
}

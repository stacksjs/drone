import type { RootTiming } from './root-input'
import { formatUtcIso, maxSupportedUtcMs, parseStrictUtcIso, readBoundedUtf8File } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
import { canopyByteLimit, invalid } from './canopy-input'
import { assessRoots, rootInputs } from './root-input'

const digest = sha256HexWeb
const read = (file: File, limit: number) => readBoundedUtf8File(file, limit, invalid)

const labels: Record<string, string> = {
  'review-irrigation': 'Review irrigation', 'below-trigger': 'Below threshold', recheck: 'Recheck', unavailable: 'Unavailable',
}
const fills: Record<string, string> = {
  'review-irrigation': '#9f3546', 'below-trigger': '#255982', recheck: '#81511b', unavailable: '#414148',
}

const followUp: Record<string, string> = {
  missing: 'Collect the missing reading.',
  registration: 'Repeat closer to the planned centre and check position accuracy.',
  future: 'Check the clock and the assessment time.',
  stale: 'Collect a fresh reading.',
  'time-skew': 'Repeat the profile within the agreed time window.',
  'threshold-overlap': 'Repeat the profile to check the threshold overlap.',
}

function waterRange({ lowMm, highMm }: { lowMm: number, highMm: number }) {
  return (lowMm === highMm ? String(lowMm) : lowMm + ' to ' + highMm) + ' mm'
}

function timingText(window: RootTiming | undefined, reasons: string[], asOfMs: number) {
  if (reasons.includes('registration')) return 'Timing window unavailable until all readings are registered at the planned location.'
  if (reasons.includes('time-skew')) return 'Readings too far apart. Repeat the profile within the allowed time span.'
  if (!window) return 'Timing window unavailable until all depths are recorded.'
  const { startMs, endMs, limitingDepths } = window
  if (startMs > endMs || startMs < 0 || endMs > maxSupportedUtcMs) return 'Timing window outside supported dates.'
  const base = formatUtcIso(startMs) + ' through ' + formatUtcIso(endMs)
    + ' inclusive. First to expire · ' + limitingDepths.join(', ') + ' mm.'
  if (reasons.includes('future') || startMs > asOfMs) return 'Future readings · ' + base
  if (reasons.includes('stale') || endMs < asOfMs) return 'Expired window · ' + base
  return 'Timing only · ' + base
}

export async function irrigationReview(files: File[], utc: string) {
  const asOf = parseStrictUtcIso(utc)
  if (asOf === null || !files.length || files.length > 13) invalid()
  const source = files.find(file => file.name === 'plan.json')
  if (!source || files.filter(file => file.name === 'plan.json').length !== 1) invalid()
  const text = await read(source, 65536)
  const inputs = rootInputs(text, await digest(text))
  const plan = inputs.bind(await Promise.all(inputs.visits.map(digest)))
  const checks = new Map<number, string>()
  for (const file of files) {
    if (file === source) continue
    const depth = plan.layers.find(layer => file.name === layer.sheet.depthMm + '.json')?.sheet.depthMm
    if (!depth || checks.has(depth)) invalid()
    checks.set(depth, await read(file, canopyByteLimit))
  }
  const { comparison, readings, windows } = assessRoots(plan, checks, asOf)
  const { grid, evidence, visitId, crop, stage, crs, soilId } = plan
  const size = 288 / Math.max(grid.width, grid.height)
  const left = (320 - grid.width * size) / 2, top = (320 - grid.height * size) / 2
  const sites = comparison.sites.map(site => ({
    timing: timingText(windows.get(site.index), site.reasons, asOf),
    returnDeadline: site.returnVisit?.latestUpperBoundMs !== null && site.returnVisit?.latestUpperBoundMs !== undefined && site.returnVisit.latestUpperBoundMs >= 0 && site.returnVisit.latestUpperBoundMs <= maxSupportedUtcMs
      ? formatUtcIso(site.returnVisit.latestUpperBoundMs) : null,
    ...site, label: labels[site.decision]!, fill: fills[site.decision]!,
    x: left + site.index % grid.width * size, y: top + Math.floor(site.index / grid.width) * size,
    number: size >= 12 + String(site.index).length * 8 ? String(site.index) : '',
    range: site.interval ? waterRange(site.interval) : 'Unavailable',
    reasonsText: site.reasons.map(reason => reason.replaceAll('-', ' ')).join(', '),
    layers: plan.layers.map(({ sheet, fc, thickness, wilt }, i) => {
      const reading = readings[i]!.get(site.index)
      const issues = site.rechecks.find(check => check.depthMm === sheet.depthMm)
      const contribution = site.contributions?.[i]
      const excess = contribution?.excess
      return {
        thickness: thickness / 10, capacity: fc / 10000, wilting: wilt / 10000,
        depletion: contribution ? waterRange(contribution.depletion) : '',
        excess: !excess || excess.highMm === 0 ? '' : excess.lowMm > 0
          ? 'Above field capacity by ' + waterRange(excess) + '.'
          : 'May exceed field capacity by up to ' + excess.highMm + ' mm.',
        followUp: issues?.reasons.map(reason => followUp[reason]).join(' ') ?? '',
        depth: sheet.depthMm, value: reading ? reading.waterPpm / 10000 + '% ± ' + reading.errorPpm / 10000 + ' pp' : 'Missing',
        time: reading ? formatUtcIso(reading.measuredAtMs) + ' ± ' + reading.clockBoundMs + ' ms' : '',
        location: reading ? reading.eastM + ' E / ' + reading.northM + ' N ± ' + reading.positionBoundM + ' m' : '',
        source: reading ? reading.readingId + ' / ' + reading.probeId + ' / ' + reading.calibrationId : '',
      }
    }),
  }))
  const unresolved = sites.filter(site => site.rechecks.length).map(site => site.index)
  return { comparison, unresolved, evidence, visitId, crop, stage, crs, soilId, size, left, top, sites, cellSizeM: grid.cellSizeM,
    width: grid.width * size, height: grid.height * size, utc }
}

export type IrrigationReview = Awaited<ReturnType<typeof irrigationReview>>

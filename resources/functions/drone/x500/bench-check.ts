import { lstatSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { inspectPx4Compass } from '../drivers/px4-compass'
import { px4CsvLimit } from '../drivers/px4-csv'
import { inspectPx4Current } from '../drivers/px4-current'
import { imuCsvLimit, inspectPx4Imu } from '../drivers/px4-imu'
import { inspectPilotSource } from '../drivers/px4-pilot-source'
import { inspectPx4Position } from '../drivers/px4-position'
import { readMissionFile } from '../missions/files'
import { inspectInstalledMass, massSheetLimit } from '../payloads/installed-mass'
import type { Px4ConcernGuide } from './px4-profile'
import { explainPx4Concerns } from './px4-profile'
import { reviewSerialReceipt } from './receipt-review'

export const installedMassTemplateCsv = [
  'installed-mass-v1,bench',
  'configuration,readingMg,errorBoundMg',
  'before,1554000,2000',
  'module,145000,1000',
  'installed,1699000,2000',
  '',
].join('\n')

export interface BenchCheckItem {
  readonly id: string
  readonly title: string
  readonly file: string | null
  readonly status: 'pass' | 'review' | 'missing' | 'error'
  readonly summary: string
  readonly concerns: readonly string[]
  readonly guidance?: readonly Px4ConcernGuide[]
  readonly report?: unknown
}

export interface X500BenchCheckReport {
  readonly kind: 'x500-bench-check-v1'
  readonly target: string
  readonly mode: 'params-file' | 'single-file' | 'folder'
  readonly overall: 'pass' | 'review' | 'incomplete' | 'error'
  readonly items: readonly BenchCheckItem[]
  readonly physicalFlightEnabled: false
  readonly hardwareVerified: false
}

export interface X500BenchCheckOptions {
  readonly pm02?: boolean
  readonly compassSku?: '12040' | '12093'
  readonly positionLimitUs?: number
  readonly gpsLimitUs?: number
  readonly currentGapLimitUs?: number
}

async function checkParamsFile(filePath: string, pm02: boolean): Promise<BenchCheckItem> {
  try {
    const content = await readMissionFile(filePath, { preserveBom: true, maxBytes: 1024 * 1024 })
    const report = inspectPilotSource(content, pm02)
    const guidance = explainPx4Concerns(report.concerns)
    const status = report.concerns.length === 0 ? 'pass' : 'review'
    return {
      id: 'px4-params',
      title: pm02 ? 'PX4 X500 v2 parameters + PM02 V3' : 'PX4 X500 v2 parameters',
      file: basename(filePath),
      status,
      summary: status === 'pass'
        ? `PX4 ${report.version}, airframe ${report.airframe}, ${report.source}, USB MAVLink ready (SYS_USB_AUTO=${report.usb.autoStart}, USB_MAV_MODE=${report.usb.mavlinkMode}).`
        : `${report.concerns.length} parameter item(s) to review before bench testing.`,
      concerns: report.concerns,
      guidance,
      report,
    }
  }
  catch (error) {
    return {
      id: 'px4-params',
      title: 'PX4 X500 v2 parameters',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to parse PX4 parameter export',
      concerns: ['parse-error'],
    }
  }
}

async function checkImuFile(filePath: string): Promise<BenchCheckItem> {
  try {
    const report = inspectPx4Imu(await readMissionFile(filePath, { maxBytes: imuCsvLimit }))
    const concerns = report.concerns.map(c => `${c.reason} (${c.rows} rows, first row ${c.firstRow})`)
    return {
      id: 'px4-imu',
      title: 'Pixhawk 6C dual IMUs (ICM-42688-P + BMI088)',
      file: basename(filePath),
      status: concerns.length === 0 ? 'pass' : 'review',
      summary: concerns.length === 0
        ? `${report.matchingRows}/${report.rows} rows match healthy ICM-42688-P + BMI088.`
        : `${concerns.length} IMU concern(s) across ${report.rows} rows.`,
      concerns,
      report,
    }
  }
  catch (error) {
    return {
      id: 'px4-imu',
      title: 'Pixhawk 6C dual IMUs (ICM-42688-P + BMI088)',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to inspect sensors_status_imu CSV',
      concerns: ['parse-error'],
    }
  }
}

async function checkCompassFile(filePath: string, sku: '12040' | '12093'): Promise<BenchCheckItem> {
  try {
    const report = inspectPx4Compass(await readMissionFile(filePath, { maxBytes: px4CsvLimit }), sku)
    const concerns = report.concerns.map(c => `${c.reason} (${c.count} rows, first row ${c.firstRow})`)
    return {
      id: 'px4-compass',
      title: `M10 external compass (SKU ${sku})`,
      file: basename(filePath),
      status: concerns.length === 0 ? 'pass' : 'review',
      summary: concerns.length === 0
        ? `${report.matchingIds}/${report.rows} rows match ${report.expected.chip} on GPS1.`
        : `${concerns.length} compass concern(s) across ${report.rows} rows.`,
      concerns,
      report,
    }
  }
  catch (error) {
    return {
      id: 'px4-compass',
      title: `M10 external compass (SKU ${sku})`,
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to inspect sensor_mag CSV',
      concerns: ['parse-error'],
    }
  }
}

async function checkCurrentFile(filePath: string, gapLimitUs: number): Promise<BenchCheckItem> {
  try {
    const report = inspectPx4Current(await readMissionFile(filePath, { maxBytes: px4CsvLimit }), gapLimitUs)
    const concerns = report.concerns.map(c => `${c.reason} (${c.count} rows, first row ${c.firstRow})`)
    const peakText = report.peak ? `${report.peak.currentA} A` : 'n/a'
    return {
      id: 'px4-current',
      title: 'PM02 V3 power and current log',
      file: basename(filePath),
      status: concerns.length === 0 ? 'pass' : 'review',
      summary: concerns.length === 0
        ? `${report.rows} rows within PM02 V3 lead reference (peak ${peakText}).`
        : `${concerns.length} current/battery concern(s) found (peak ${peakText}).`,
      concerns,
      report,
    }
  }
  catch (error) {
    return {
      id: 'px4-current',
      title: 'PM02 V3 power and current log',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to inspect battery_status CSV',
      concerns: ['parse-error'],
    }
  }
}

async function checkPositionFile(filePath: string, limitUs: number, gpsFilePath?: string, gpsLimitUs = 105000): Promise<BenchCheckItem> {
  try {
    const gps = gpsFilePath
      ? { csv: await readMissionFile(gpsFilePath, { maxBytes: px4CsvLimit }), limitUs: gpsLimitUs }
      : undefined
    const report = inspectPx4Position(await readMissionFile(filePath, { maxBytes: 16 * 1024 * 1024 }), limitUs, gps)
    const concerns = report.concerns.map(c => `${c.reason} (${c.rows} rows, first row ${c.firstRow})`)
    if (report.gps?.needsReview) {
      concerns.push(`gps-timing-review (${report.gps.flaggedRows} flagged, ${report.gps.updates.overLimit} over ${gpsLimitUs} us)`)
    }
    const flagged = report.flaggedRows > 0 || Boolean(report.gps?.needsReview)
    return {
      id: 'px4-position',
      title: gpsFilePath ? 'Local position + GPS timing and validity' : 'Local position timing and validity',
      file: gpsFilePath ? `${basename(filePath)} + ${basename(gpsFilePath)}` : basename(filePath),
      status: flagged ? 'review' : 'pass',
      summary: flagged
        ? `${report.flaggedRows}/${report.rows} rows flagged (max lag ${report.sampleToPublication.maxObservedUs} us${report.gps?.needsReview ? '; GPS timing needs review' : ''}).`
        : `${report.rows} rows within ${limitUs} us lag limit with valid flags${report.gps ? ` and ${report.gps.rows} GPS rows verified` : ''}.`,
      concerns,
      report,
    }
  }
  catch (error) {
    return {
      id: 'px4-position',
      title: 'Local position timing and validity',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to inspect vehicle_local_position CSV',
      concerns: ['parse-error'],
    }
  }
}

async function checkMassFile(filePath: string): Promise<BenchCheckItem> {
  try {
    const report = inspectInstalledMass(await readMissionFile(filePath, { maxBytes: massSheetLimit }))
    const span = report.increase ? `${report.increase.minMg / 1000} to ${report.increase.maxMg / 1000} g` : 'unconfirmed'
    return {
      id: 'installed-mass',
      title: 'Pi 5 + camera installed mass cross-check',
      file: basename(filePath),
      status: report.concerns.length === 0 ? 'pass' : 'review',
      summary: report.concerns.length === 0
        ? `Mass increase (${span}) is consistent with weighed module.`
        : `${report.concerns.length} mass consistency concern(s): ${report.concerns.join(', ')}.`,
      concerns: report.concerns,
      report,
    }
  }
  catch (error) {
    return {
      id: 'installed-mass',
      title: 'Pi 5 + camera installed mass cross-check',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to inspect installed mass CSV',
      concerns: ['parse-error'],
    }
  }
}

async function checkSerialReceiptFile(filePath: string): Promise<BenchCheckItem> {
  try {
    const content = await readMissionFile(filePath, { maxBytes: 2 * 1024 * 1024 })
    const review = reviewSerialReceipt(content)
    const status: BenchCheckItem['status'] = review.verdict === 'healthy' ? 'pass' : review.verdict === 'failed' ? 'error' : 'review'
    const concerns = review.findings
      .filter(f => f.severity !== 'ok')
      .map(f => f.action ? `${f.message} (${f.action})` : f.message)
    return {
      id: 'serial-receipt',
      title: 'Receive-only Pi 5 serial telemetry receipt',
      file: basename(filePath),
      status,
      summary: `${review.verdict.toUpperCase()}: ${review.counts.heartbeats} heartbeats, ${review.counts.knownBatteries} battery, ${review.counts.positions} positions (${review.freshness.overallPercent}% jointly fresh).`,
      concerns,
      report: review,
    }
  }
  catch (error) {
    return {
      id: 'serial-receipt',
      title: 'Receive-only Pi 5 serial telemetry receipt',
      file: basename(filePath),
      status: 'error',
      summary: error instanceof Error ? error.message : 'Unable to parse serial-receipt-v1 JSON/JSONL',
      concerns: ['parse-error'],
    }
  }
}

/** Run all matching X500 / Pixhawk offline bench checks on a single .params file or export folder. */
export async function runX500BenchCheck(targetPath: string, options: X500BenchCheckOptions = {}): Promise<X500BenchCheckReport> {
  const resolved = resolve(targetPath)
  const stat = lstatSync(resolved)
  if (stat.isSymbolicLink()) throw new Error('Supply a direct file or folder path, not a symlink')

  const pm02 = Boolean(options.pm02)
  const compassSku = options.compassSku ?? '12040'
  const positionLimitUs = options.positionLimitUs ?? 2500
  const gpsLimitUs = options.gpsLimitUs ?? 105000
  const currentGapLimitUs = options.currentGapLimitUs ?? 200000

  if (stat.isFile()) {
    const fileName = basename(resolved)
    let item: BenchCheckItem
    let mode: 'params-file' | 'single-file' = 'single-file'
    if (/(?:^|_)sensors_status_imu(?:_\d+)?\.csv$/i.test(fileName) || /px4-imu.*\.csv$/i.test(fileName)) item = await checkImuFile(resolved)
    else if (/(?:^|_)sensor_mag(?:_\d+)?\.csv$/i.test(fileName) || /px4-compass.*\.csv$/i.test(fileName)) item = await checkCompassFile(resolved, compassSku)
    else if (/(?:^|_)battery_status(?:_\d+)?\.csv$/i.test(fileName) || /px4-current.*\.csv$/i.test(fileName)) item = await checkCurrentFile(resolved, currentGapLimitUs)
    else if (/(?:^|_)vehicle_local_position(?:_\d+)?\.csv$/i.test(fileName) || /px4-position.*\.csv$/i.test(fileName)) item = await checkPositionFile(resolved, positionLimitUs)
    else if (/(?:^|_)vehicle_gps_position(?:_\d+)?\.csv$/i.test(fileName)) {
      item = {
        id: 'px4-position',
        title: 'Unpaired GPS position CSV',
        file: fileName,
        status: 'review',
        summary: `Pass the folder containing both ${fileName} and its matching vehicle_local_position CSV so timing alignment can be verified.`,
        concerns: ['Standalone vehicle_gps_position CSV cannot be checked without its paired vehicle_local_position CSV.'],
      }
    }
    else if (/installed[-_]mass.*\.csv$/i.test(fileName)) item = await checkMassFile(resolved)
    else if (/\.(json|jsonl)$/i.test(fileName)) item = await checkSerialReceiptFile(resolved)
    else {
      mode = 'params-file'
      item = await checkParamsFile(resolved, pm02)
    }
    const overall = item.status === 'pass' ? 'pass' : item.status === 'error' ? 'error' : 'review'
    return {
      kind: 'x500-bench-check-v1',
      target: fileName,
      mode,
      overall,
      items: [item],
      physicalFlightEnabled: false,
      hardwareVerified: false,
    }
  }

  if (!stat.isDirectory()) throw new Error('Target must be a .params file or a bench export directory')

  const entries = readdirSync(resolved)
    .filter((name) => {
      try { return lstatSync(join(resolved, name)).isFile() }
      catch { return false }
    })
    .sort()

  const pickAll = (pattern: RegExp) => entries.filter(entry => pattern.test(entry)).map(entry => join(resolved, entry))

  const pickUnion = (...patterns: RegExp[]) => [...new Set(patterns.flatMap(pattern => pickAll(pattern)))].sort()
  const paramsFiles = pickAll(/\.params$/i)
  const imuFiles = pickUnion(/(?:^|_)sensors_status_imu(?:_\d+)?\.csv$/i, /px4-imu.*\.csv$/i)
  const magFiles = pickUnion(/(?:^|_)sensor_mag(?:_\d+)?\.csv$/i, /px4-compass.*\.csv$/i)
  const currentFiles = pickUnion(/(?:^|_)battery_status(?:_\d+)?\.csv$/i, /px4-current.*\.csv$/i)
  const posFiles = pickUnion(/(?:^|_)vehicle_local_position(?:_\d+)?\.csv$/i, /px4-position.*\.csv$/i)
  const gpsFiles = pickAll(/(?:^|_)vehicle_gps_position(?:_\d+)?\.csv$/i)
  const massFiles = pickAll(/installed[-_]mass.*\.csv$/i)
  const receiptFiles = pickAll(/(serial[-_]?receipt|telemetry[-_]?receipt|connected).*\.(json|jsonl)$/i)

  const mapSequential = async <T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> => {
    const out: R[] = []
    for (const item of items) out.push(await fn(item))
    return out
  }
  const maxCategoryFiles = 32
  const bounded = (files: string[]) => files.slice(0, maxCategoryFiles)
  const truncationItems: BenchCheckItem[] = []
  const noteTruncation = (id: BenchCheckItem['id'], label: string, files: string[]) => {
    if (files.length > maxCategoryFiles) {
      truncationItems.push({
        id,
        title: `${label} file limit exceeded`,
        file: null,
        status: 'review',
        summary: `Found ${files.length} ${label} files; only the first ${maxCategoryFiles} were checked.`,
        concerns: [`Split exports into folders of at most ${maxCategoryFiles} ${label} files so every file is verified.`],
      })
    }
  }
  noteTruncation('px4-params', '.params', paramsFiles)
  noteTruncation('px4-imu', 'IMU CSV', imuFiles)
  noteTruncation('px4-compass', 'compass CSV', magFiles)
  noteTruncation('px4-current', 'battery CSV', currentFiles)
  noteTruncation('px4-position', 'position CSV', posFiles)
  noteTruncation('px4-position', 'GPS CSV', gpsFiles)
  noteTruncation('installed-mass', 'installed-mass CSV', massFiles)
  noteTruncation('serial-receipt', 'serial receipt', receiptFiles)

  const paramsItems: BenchCheckItem[] = paramsFiles.length > 0
    ? await mapSequential(bounded(paramsFiles), file => checkParamsFile(file, pm02))
    : [{ id: 'px4-params', title: 'PX4 X500 v2 parameters', file: null, status: 'missing', summary: 'No .params export found in folder (export from QGroundControl).', concerns: [] }]
  const imuItems: BenchCheckItem[] = imuFiles.length > 0
    ? await mapSequential(bounded(imuFiles), file => checkImuFile(file))
    : [{ id: 'px4-imu', title: 'Pixhawk 6C dual IMUs (ICM-42688-P + BMI088)', file: null, status: 'missing', summary: 'No sensors_status_imu CSV found (optional: ulog2csv -m sensors_status_imu).', concerns: [] }]
  const compassItems: BenchCheckItem[] = magFiles.length > 0
    ? await mapSequential(bounded(magFiles), file => checkCompassFile(file, compassSku))
    : [{ id: 'px4-compass', title: `M10 external compass (SKU ${compassSku})`, file: null, status: 'missing', summary: 'No sensor_mag CSV found (optional: ulog2csv -m sensor_mag).', concerns: [] }]
  const currentItems: BenchCheckItem[] = currentFiles.length > 0
    ? await mapSequential(bounded(currentFiles), file => checkCurrentFile(file, currentGapLimitUs))
    : [{ id: 'px4-current', title: 'PM02 V3 power and current log', file: null, status: 'missing', summary: 'No battery_status CSV found (optional: ulog2csv -m battery_status).', concerns: [] }]
  const ulogKey = (filePath: string, topic: string): { stem: string, instance: string | null } | null => {
    const name = basename(filePath).toLowerCase()
    const match = new RegExp(`^(?:(.+)_)?${topic}(?:_(\\d+))?\\.csv$`).exec(name)
    if (!match) return null
    return { stem: match[1] ?? '', instance: match[2] ?? null }
  }
  const gpsByExact = new Map<string, string>()
  const gpsByStem = new Map<string, string[]>()
  for (const gpsFile of bounded(gpsFiles)) {
    const key = ulogKey(gpsFile, 'vehicle_gps_position')
    if (!key) continue
    if (key.instance !== null) {
      const exact = `${key.stem}#${key.instance}`
      if (!gpsByExact.has(exact)) gpsByExact.set(exact, gpsFile)
    }
    const bucket = gpsByStem.get(key.stem)
    if (bucket) bucket.push(gpsFile)
    else gpsByStem.set(key.stem, [gpsFile])
  }
  const matchedGps = new Set<string>()
  const matchGpsFile = (posFile: string): string | undefined => {
    const key = ulogKey(posFile, 'vehicle_local_position')
    let hit: string | undefined
    if (key) {
      if (key.instance !== null) hit = gpsByExact.get(`${key.stem}#${key.instance}`)
      if (!hit) {
        const candidates = gpsByStem.get(key.stem)
        if (candidates?.length === 1) hit = candidates[0]
      }
    }
    else if (posFiles.length === 1 && gpsFiles.length === 1) {
      hit = gpsFiles[0]
    }
    if (hit) matchedGps.add(hit)
    return hit
  }
  const posItems: BenchCheckItem[] = posFiles.length > 0
    ? await mapSequential(bounded(posFiles), file => checkPositionFile(file, positionLimitUs, matchGpsFile(file), gpsLimitUs))
    : [{ id: 'px4-position', title: 'Local position timing and validity', file: null, status: 'missing', summary: 'No vehicle_local_position CSV found (optional: ulog2csv -m vehicle_local_position).', concerns: [] }]
  const unmatchedGpsItems: BenchCheckItem[] = bounded(gpsFiles)
    .filter(file => !matchedGps.has(file))
    .map(file => ({
      id: 'px4-position',
      title: 'Unpaired GPS position CSV',
      file: basename(file),
      status: 'review' as const,
      summary: `Found ${basename(file)} without a matching vehicle_local_position CSV stem.`,
      concerns: ['Export matching vehicle_local_position and vehicle_gps_position CSVs from the same ULog so timing alignment can be verified.'],
    }))
  const massItems: BenchCheckItem[] = massFiles.length > 0
    ? await mapSequential(bounded(massFiles), file => checkMassFile(file))
    : [{ id: 'installed-mass', title: 'Pi 5 + camera installed mass cross-check', file: null, status: 'missing', summary: 'No installed-mass CSV found (optional bench weighing worksheet).', concerns: [] }]
  const receiptItems: BenchCheckItem[] = receiptFiles.length > 0
    ? await mapSequential(bounded(receiptFiles), file => checkSerialReceiptFile(file))
    : []

  const items: BenchCheckItem[] = [
    ...paramsItems,
    ...imuItems,
    ...compassItems,
    ...currentItems,
    ...posItems,
    ...unmatchedGpsItems,
    ...massItems,
    ...receiptItems,
    ...truncationItems,
  ]

  const hasError = items.some(i => i.status === 'error')
  const hasReview = items.some(i => i.status === 'review')
  const hasPass = items.some(i => i.status === 'pass')
  const overall: X500BenchCheckReport['overall'] = hasError ? 'error' : hasReview ? 'review' : hasPass ? 'pass' : 'incomplete'

  return {
    kind: 'x500-bench-check-v1',
    target: basename(resolved),
    mode: 'folder',
    overall,
    items,
    physicalFlightEnabled: false,
    hardwareVerified: false,
  }
}

const badge: Readonly<Record<BenchCheckItem['status'], string>> = Object.freeze({
  pass: '[OK]     ',
  review: '[REVIEW] ',
  missing: '[SKIP]   ',
  error: '[ERROR]  ',
})

export function formatX500BenchCheck(report: X500BenchCheckReport): string {
  const lines = [
    `X500 Bench Evidence Check (${report.target})`,
    `Overall: ${report.overall.toUpperCase()} | physicalFlightEnabled: false | hardwareVerified: false`,
    '',
  ]
  for (const item of report.items) {
    lines.push(`${badge[item.status]}${item.title}${item.file ? ` (${item.file})` : ''}`)
    lines.push(`         ${item.summary}`)
    if (item.guidance?.length) {
      for (const guide of item.guidance) {
        const param = guide.parameter && guide.recommendedValue ? ` [${guide.parameter} = ${guide.recommendedValue}]` : ''
        lines.push(`         - ${guide.title}${param}`)
        lines.push(`           Action: ${guide.action}`)
      }
    }
    else if (item.concerns.length && item.status !== 'error') {
      for (const concern of item.concerns) lines.push(`         - ${concern}`)
    }
  }
  return lines.join('\n')
}

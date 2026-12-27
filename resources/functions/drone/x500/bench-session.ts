import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import type { AutopilotDriverId } from '../drivers/profiles'
import { openSerialTelemetry, telemetrySerialRates } from '../serial'
import { createSimulator } from '../simulator'
import { estimateX500Budget } from './budget'
import { formatX500DoctorReport, publicX500Readiness, runX500DoctorAsync } from './doctor'
import type { SerialReceiptReview } from './receipt-review'
import { reviewSerialReceipt } from './receipt-review'

export interface X500BenchSnapshotOptions {
  readonly outputDir: string
  readonly rootDir?: string
  readonly telemetrySeconds?: number
  readonly serialDevice?: string
  readonly driver?: AutopilotDriverId
  readonly baud?: number
  readonly signal?: AbortSignal
}

export interface X500BenchSnapshotResult {
  readonly kind: 'x500-bench-snapshot-v1'
  readonly outputDir: string
  readonly createdAtIso: string
  readonly doctor: ReturnType<typeof publicX500Readiness>
  readonly simulationSmoke: {
    readonly steps: number
    readonly nominalDecision: string
    readonly targetLossDecision: string
    readonly lowBatteryDecision: string
    readonly passed: boolean
  }
  readonly telemetry: {
    readonly captured: boolean
    readonly secondsRequested: number
    readonly receiptFile: string | null
    readonly review: SerialReceiptReview | null
    readonly note: string
  }
  readonly files: readonly string[]
  readonly overall: 'ready' | 'review' | 'action-required'
  readonly physicalFlightEnabled: false
}

function runSimulationSmoke() {
  const sim = createSimulator()
  sim.command('start')
  let snap = sim.snapshot()
  for (let i = 0; i < 10; i++) snap = sim.step(200)
  const nominalDecision = snap.decision.kind

  sim.command('lose-target')
  const lostSnap = sim.step(200)
  const targetLossDecision = lostSnap.decision.kind

  sim.command('restore-target')
  sim.command('low-battery')
  const lowBattSnap = sim.step(200)
  const lowBatteryDecision = lowBattSnap.decision.kind

  const passed = nominalDecision === 'velocity' && targetLossDecision === 'hold' && lowBatteryDecision === 'release'
  return { steps: 12, nominalDecision, targetLossDecision, lowBatteryDecision, passed }
}

function buildBenchMarkdown(result: X500BenchSnapshotResult): string {
  const budget = estimateX500Budget()
  const lines = [
    '# X500 + Raspberry Pi 5 Bench Snapshot',
    '',
    `- Created: ${result.createdAtIso}`,
    `- Host: ${result.doctor.host.boardModel ?? `${result.doctor.host.platform}/${result.doctor.host.arch}`} (Bun ${result.doctor.host.bunVersion})`,
    `- Overall status: **${result.overall.toUpperCase()}**`,
    '- Physical flight commands: **disabled (`physicalFlightEnabled: false`)**',
    '',
    '## 1. Host Readiness',
    '',
    '```text',
    formatX500DoctorReport(result.doctor),
    '```',
    '',
    '## 2. Autonomy & Safety Gate Smoke Check',
    '',
    `- Nominal follow decision: \`${result.simulationSmoke.nominalDecision}\``,
    `- Target loss decision: \`${result.simulationSmoke.targetLossDecision}\``,
    `- Low battery decision: \`${result.simulationSmoke.lowBatteryDecision}\``,
    `- Result: **${result.simulationSmoke.passed ? 'PASS' : 'FAIL'}**`,
    '',
    '## 3. Receive-Only Serial Telemetry',
    '',
    `- Captured: ${result.telemetry.captured ? 'yes' : 'no'} (${result.telemetry.note})`,
  ]
  if (result.telemetry.review) {
    const r = result.telemetry.review
    lines.push(
      `- Verdict: **${r.verdict.toUpperCase()}** (${r.driver}, reason=${r.reason}, ${r.durationSeconds} s)`,
      `- Counts: ${r.counts.heartbeats} heartbeats, ${r.counts.knownBatteries} battery, ${r.counts.positions} positions, ${r.counts.bytes} bytes`,
      `- Joint freshness: ${r.freshness.overallPercent}% overall (${r.freshness.recoveredGaps} recovered gaps)`,
    )
  }
  lines.push(
    '',
    '## 4. Reference X500 + Pi 5 Weight & Energy Baseline',
    '',
    `- Reference AUW: ${budget.mass.totalGrams} g (${budget.propulsion.thrustToWeight}:1 thrust-to-weight, ~${budget.power.estimatedHoverMinutes} min modeled hover at ${budget.inputs.reservePercent}% reserve)`,
    '- Replace with weighed aircraft numbers using `./buddy x500:budget` and `installed-mass.csv`.',
    '',
  )
  return lines.join('\n')
}

/** Collect a private, secret-free, coordinate-free X500 + Pi 5 bench bundle in one new directory. */
export async function runX500BenchSnapshot(options: X500BenchSnapshotOptions): Promise<X500BenchSnapshotResult> {
  const outDir = resolve(options.outputDir)

  const telemetrySeconds = options.telemetrySeconds ?? 0
  if (!Number.isInteger(telemetrySeconds) || telemetrySeconds < 0 || telemetrySeconds > 120) {
    throw new RangeError('telemetrySeconds must be an integer from 0 to 120')
  }
  const baud = options.baud ?? 115200
  if (!telemetrySerialRates.some(rate => rate === baud)) {
    throw new RangeError(`Unsupported serial baud rate (expected one of ${telemetrySerialRates.join(', ')})`)
  }

  if (options.signal?.aborted) {
    throw new Error('Bench snapshot cancelled before creating output directory')
  }

  try {
    mkdirSync(outDir, { mode: 0o700 })
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new Error('Output directory already exists; supply a new unused directory path')
    if (code === 'ENOENT') throw new Error('Parent directory does not exist')
    throw error
  }

  try {
    const fullDoctor = await runX500DoctorAsync({ rootDir: options.rootDir })
    if (options.signal?.aborted) {
      throw new Error('Bench snapshot cancelled after host readiness check')
    }
    const pubDoctor = publicX500Readiness(fullDoctor)
    const simulationSmoke = runSimulationSmoke()

    let captured = false
    let receiptFile: string | null = null
    let review: SerialReceiptReview | null = null
    let note = 'Skipped (pass --telemetry-seconds 10 on Pi 5 with Pixhawk plugged in to record a receive-only receipt).'

    const files: string[] = []

    const writePrivate = async (name: string, content: string) => {
      await writePrivateFile(join(outDir, name), content, { exclusive: true, syncDir: true })
      files.push(name)
    }

    await writePrivate('doctor.json', JSON.stringify(pubDoctor, null, 2) + '\n')
    await writePrivate('simulation-smoke.json', JSON.stringify(simulationSmoke, null, 2) + '\n')

    if (telemetrySeconds > 0) {
      const controller = fullDoctor.usb.uniqueController
      const matchedController = options.serialDevice
        ? fullDoctor.usb.controllers.find(c =>
            options.serialDevice === c.preferredPath
            || options.serialDevice === c.devPath
            || c.byIdPaths.includes(options.serialDevice!)
            || c.byPathPaths.includes(options.serialDevice!)) ?? null
        : controller
      const device = options.serialDevice ?? (controller?.readable ? controller.preferredPath : undefined)
      const driver: AutopilotDriverId = options.driver ?? matchedController?.recognized?.suggestedDriver ?? 'px4'
      if (process.platform !== 'linux') {
        note = 'Skipped serial capture (direct serial telemetry requires Linux on Raspberry Pi 5).'
      }
      else if (!device) {
        note = fullDoctor.usb.ambiguous
          ? 'Skipped serial capture (multiple controllers connected; pass --serial explicitly).'
          : controller && !controller.readable
            ? `Skipped serial capture (${controller.devPath} is not readable; check dialout group permissions).`
            : 'Skipped serial capture (no Pixhawk USB controller detected).'
      }
      else if (options.signal?.aborted) {
        note = 'Skipped serial capture (cancelled before opening serial port).'
      }
      else {
        const reader = openSerialTelemetry({ device, driver, baud })
        let closeErrorNote = ''
        try {
          const deadline = performance.now() + telemetrySeconds * 1000
          while (performance.now() < deadline && !options.signal?.aborted) {
            if (!reader.active()) break
            try { await delay(Math.min(200, Math.max(1, deadline - performance.now())), undefined, { signal: options.signal }) }
            catch { break }
          }
        }
        finally {
          try { reader.close() }
          catch (closeError) {
            closeErrorNote = ` (tty close warning: ${closeError instanceof Error ? closeError.message : 'failed to restore serial port'})`
          }
        }
        const receipt = reader.report()
        await writePrivate('serial-receipt.json', JSON.stringify(receipt, null, 2) + '\n')
        receiptFile = 'serial-receipt.json'
        review = reviewSerialReceipt(receipt)
        captured = true
        note = (options.signal?.aborted
          ? `Recorded receive-only ${driver.toUpperCase()} session (stopped early by signal).`
          : receipt.reason === 'transport-ended'
            ? `Recorded receive-only ${driver.toUpperCase()} session (serial transport ended early).`
            : `Recorded ${telemetrySeconds} s receive-only ${driver.toUpperCase()} session.`) + closeErrorNote
      }
    }

    const hasFail = !simulationSmoke.passed || pubDoctor.overall === 'action-required' || review?.verdict === 'failed'
    const hasReview = pubDoctor.overall === 'review' || review?.verdict === 'degraded' || review?.verdict === 'no-telemetry'
    const overall: X500BenchSnapshotResult['overall'] = hasFail ? 'action-required' : hasReview ? 'review' : 'ready'

    const result: X500BenchSnapshotResult = {
      kind: 'x500-bench-snapshot-v1',
      outputDir: outDir,
      createdAtIso: new Date().toISOString(),
      doctor: pubDoctor,
      simulationSmoke,
      telemetry: { captured, secondsRequested: telemetrySeconds, receiptFile, review, note },
      files: [...files, 'BENCH-REPORT.md', 'summary.json'],
      overall,
      physicalFlightEnabled: false,
    }

    await writePrivate('BENCH-REPORT.md', buildBenchMarkdown(result))
    await writePrivate('summary.json', JSON.stringify(result, null, 2) + '\n')
    return result
  }
  catch (error) {
    try { rmSync(outDir, { recursive: true, force: true }) }
    catch { /* preserve original error */ }
    throw error
  }
}

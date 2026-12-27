import { describe, expect, test } from 'bun:test'
import {
  closeFarmDemoPanel,
  getFarmDemoBus,
  openFarmDemoPanel,
  requestFarmDemoPause,
  requestFarmDemoRevisit,
  resetFarmDemoBus,
  setFarmDemoCostScene,
  setFarmDemoDebriefAnswers,
  setFarmDemoDetailMm,
  subscribeFarmDemoBus,
  triggerFarmDemoReset,
} from '../../resources/functions/drone/agriculture/demo-panel-bus'
import { getIncidentWorkspaceModel, resetIncidentWorkspaceModel } from '../../resources/functions/drone/public-safety/workspace/bus'
import { formatQuantity, formatVector, parseStrictNumber } from '../../resources/functions/drone/shared/workspace-format'
import { overallTextClass, severityLabel, statusBadgeClass, statusLabel } from '../../resources/functions/drone/x500/status-ui'
import { createBrowserStartupObserver } from '../helpers/browser-startup-process'
import { hasExecutableTestDeclaration, matchesExactPassingTestOutput } from '../../scripts/parity'

describe('Wave 7 UI helper modules and test harness guards', () => {
  test('workspace-format formats finite values, rejects non-finite inputs and parses strict numbers', () => {
    expect(formatQuantity(1.23456, 2, 'm')).toBe('1.23 m')
    expect(formatQuantity(null, 2, 'm')).toBe('unavailable')
    expect(formatQuantity(Number.NaN, 2, 'm', 'n/a')).toBe('n/a')
    expect(formatQuantity(Number.POSITIVE_INFINITY)).toBe('unavailable')
    expect(formatVector([1, 2.345, -0.5], 1)).toBe('1.0, 2.3, -0.5')
    expect(formatVector([1, Number.NaN])).toBe('1.00, n/a')
    expect(formatVector([])).toBe('unavailable')
    expect(formatVector(null, 2, 'released')).toBe('released')

    expect(parseStrictNumber('42.5')).toBe(42.5)
    expect(parseStrictNumber(' -1e3 ')).toBe(-1000)
    expect(Number.isNaN(parseStrictNumber(''))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('   '))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('12px'))).toBe(true)
    expect(Number.isNaN(parseStrictNumber('Infinity'))).toBe(true)
  })

  test('status-ui maps readiness verdicts, badges and severity labels cleanly', () => {
    expect(overallTextClass('ready')).toBe('text-emerald-200')
    expect(overallTextClass('failed')).toBe('text-red-200')
    expect(overallTextClass('degraded')).toBe('text-amber-200')
    expect(overallTextClass(undefined)).toBe('text-neutral-300')

    expect(statusBadgeClass('pass')).toContain('emerald')
    expect(statusBadgeClass('over-limit')).toContain('red')
    expect(statusBadgeClass('no-telemetry')).toContain('amber')
    expect(statusBadgeClass('unknown')).toContain('neutral')

    expect(statusLabel('pass')).toBe('OK')
    expect(statusLabel('fail')).toBe('FIX')
    expect(statusLabel('warn')).toBe('REVIEW')
    expect(statusLabel('skip')).toBe('SKIP')

    expect(severityLabel('failed')).toBe('FAIL')
    expect(severityLabel('review')).toBe('WARN')
    expect(severityLabel('healthy')).toBe('OK')
    expect(severityLabel('note')).toBe('INFO')
  })

  test('incident workspace bus returns singleton and cleanly resets', () => {
    resetIncidentWorkspaceModel()
    const first = getIncidentWorkspaceModel()
    const second = getIncidentWorkspaceModel()
    expect(first).toBe(second)
    expect(first.get().status).toBe('disconnected')
    resetIncidentWorkspaceModel()
    const third = getIncidentWorkspaceModel()
    expect(third).not.toBe(first)
    resetIncidentWorkspaceModel()
  })

  test('farm demo panel bus publishes transitions and notifies subscribers on reset', () => {
    resetFarmDemoBus()
    const events: Array<{ panel: string, costScene: boolean, detailMm: number }> = []
    const unsub = subscribeFarmDemoBus(state => events.push({ panel: state.panel, costScene: state.costScene, detailMm: state.detailMm }))
    try {
      openFarmDemoPanel('maize')
      setFarmDemoCostScene(true)
      setFarmDemoDetailMm(50)
      setFarmDemoDebriefAnswers([0, 1])
      requestFarmDemoPause()
      requestFarmDemoRevisit(2)
      triggerFarmDemoReset()
      closeFarmDemoPanel()
      expect(getFarmDemoBus().panel).toBe('tour')
      expect(getFarmDemoBus().debriefAnswers).toEqual([0, 1])
      expect(getFarmDemoBus().revisitRequest?.index).toBe(2)

      resetFarmDemoBus()
      expect(getFarmDemoBus().panel).toBe('tour')
      expect(getFarmDemoBus().costScene).toBe(false)
      expect(getFarmDemoBus().detailMm).toBe(25)
      expect(events.at(-1)).toEqual({ panel: 'tour', costScene: false, detailMm: 25 })
    }
    finally {
      unsub()
      resetFarmDemoBus()
    }
  })

  test('createBrowserStartupObserver treats pid <= 0 as missing instead of probing caller process group', async () => {
    const observer = createBrowserStartupObserver(0, performance.now(), null)
    observer.tick()
    await observer.finishDiscovery()
    const evidence = observer.evidence()
    expect(evidence.snapshots.length).toBeGreaterThan(0)
    for (const snapshot of evidence.snapshots) {
      expect(snapshot.root.pid).toBe(0)
      expect(snapshot.root.probe).toBe('missing')
    }
  })

  test('hasExecutableTestDeclaration accepts executable tests and rejects test.skip / test.todo / test.failing', () => {
    const source = [
      "import { test } from 'bun:test'",
      "test.skip('skipped evidence case', () => {})",
      "test.todo('todo evidence case')",
      "test.failing('failing evidence case', () => {})",
      "test.skipIf(true)('conditional skip', () => {})",
      "test('real single-quoted case', () => {})",
      'test("real double-quoted case", () => {})',
      "test.concurrent('concurrent case', () => {})",
      "test.serial('serial case', () => {})",
    ].join('\n')

    expect(hasExecutableTestDeclaration(source, 'real single-quoted case')).toBe(true)
    expect(hasExecutableTestDeclaration(source, 'real double-quoted case')).toBe(true)
    expect(hasExecutableTestDeclaration(source, 'concurrent case')).toBe(true)
    expect(hasExecutableTestDeclaration(source, 'serial case')).toBe(true)
    expect(hasExecutableTestDeclaration(source, 'skipped evidence case')).toBe(false)
    expect(hasExecutableTestDeclaration(source, 'todo evidence case')).toBe(false)
    expect(hasExecutableTestDeclaration(source, 'failing evidence case')).toBe(false)
    expect(hasExecutableTestDeclaration(source, 'conditional skip')).toBe(false)
  })

  test('matchesExactPassingTestOutput accepts top-level and describe-scoped passes while rejecting suffix collisions', () => {
    expect(matchesExactPassingTestOutput('(pass) Pi bench > clock reversal [1.2ms]\n', 'clock reversal')).toBe(true)
    expect(matchesExactPassingTestOutput('✓ top-level test [0.5ms]\n', 'top-level test')).toBe(true)
    expect(matchesExactPassingTestOutput('(pass) prefixed clock reversal [1.2ms]\n', 'clock reversal')).toBe(false)
    expect(matchesExactPassingTestOutput('(pass) suite > prefixed clock reversal [1.2ms]\n', 'clock reversal')).toBe(false)
  })
})

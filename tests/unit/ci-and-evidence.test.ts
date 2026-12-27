import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { authorityPolicy } from '../../resources/functions/drone/authority/supervisor'
import { authorityScenarios } from '../../resources/functions/drone/authority/harness'
import { verifyCliJsonOutput } from '../../scripts/ci/verify-cli-outputs'

const root = resolve(import.meta.dir, '../..')
const transpiler = new Bun.Transpiler({ loader: 'ts' })

function traceLocalImports(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  const queue = entries.map(entry => resolve(root, entry))
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file) || !existsSync(file)) continue
    seen.add(file)
    if (!file.endsWith('.ts')) continue
    const source = readFileSync(file, 'utf8')
    const specifiers = new Set(transpiler.scanImports(source).map(item => item.path))
    for (const match of source.matchAll(/(?:import|export)\s+type\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
      if (match[1]) specifiers.add(match[1])
    }
    for (const path of specifiers) {
      if (!path.startsWith('.')) continue
      const target = resolve(dirname(file), path)
      const resolved = [target, `${target}.ts`, join(target, 'index.ts')].find(
        candidate => (candidate.endsWith('.ts') || candidate.endsWith('.json')) && existsSync(candidate) && statSync(candidate).isFile(),
      )
      if (resolved && !seen.has(resolved)) queue.push(resolved)
    }
  }
  return Array.from(seen, file => relative(root, file).replaceAll('\\', '/')).sort()
}

function extractWorkflowPaths(workflowRelPath: string): string[] {
  const text = readFileSync(join(root, workflowRelPath), 'utf8')
  const match = text.match(/^\s*paths:\n((?:[ \t]+-[ \t]+.+\n)+)/m)
  if (!match) return []
  return match[1]!
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('- '))
    .map(line => line.slice(2).trim().replace(/^['"]|['"]$/g, ''))
}

function globMatches(pattern: string, filePath: string): boolean {
  return new Bun.Glob(pattern).match(filePath)
}

describe('CI workflow integrity, evidence snapshots and CLI output verifier', () => {
  test('path-filtered qualification workflows cover 100% of their transitive local imports', () => {
    const workflows: ReadonlyArray<[string, readonly string[]]> = [
      ['.github/workflows/survey-arm64.yml', [
        'scripts/qualify-distinct-visit.ts',
        'scripts/qualify-archive-map.ts',
        'scripts/qualify-farm-optics.ts',
        'scripts/qualify-full-still.ts',
        'scripts/qualify-strip-map.ts',
        'scripts/qualify-visit-archive.ts',
      ]],
      ['.github/workflows/arducopter-services.yml', ['scripts/qualify-arducopter.ts']],
      ['.github/workflows/px4-services.yml', ['scripts/qualify-px4.ts']],
    ]
    for (const [workflow, entries] of workflows) {
      const patterns = extractWorkflowPaths(workflow)
      expect(patterns.length, `${workflow} paths`).toBeGreaterThan(0)
      const uncovered = traceLocalImports(entries).filter(file => !patterns.some(pattern => globMatches(pattern, file)))
      expect(uncovered, `${workflow} missing transitive imports`).toEqual([])
    }
  })

  test('buddy-bot workflow never interpolates workflow inputs directly into shell run scripts', () => {
    const text = readFileSync(join(root, '.github/workflows/buddy-bot.yml'), 'utf8')
    const runBlocks = Array.from(text.matchAll(/run:\s*\|\n((?:[ \t]+.*\n)+)/g), match => match[1]!)
    expect(runBlocks.length).toBeGreaterThan(0)
    for (const block of runBlocks) {
      expect(block).not.toMatch(/\$\{\{\s*inputs\./)
    }
  })

  test('ci.yml compiles pico2-watchdog, enforces tightened symbol gate, and runs purge-namespace steps independently', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).not.toContain('ubuntu-latest')
    expect(ci).toContain('host-runtime-ubuntu-24.04-')
    expect(ci).toContain('firmware-ccache-ubuntu-24.04-')
    expect(ci).toContain('-DDRONE_WATCHDOG_TEST=ON')
    expect(ci).toContain('for target in pico2 pico2-sensors pico2-deltas pico2-watchdog;')
    expect(ci).toContain('name: pico2-watchdog-bench')
    expect(ci).toContain('xargs -0 "$PICO_TOOLCHAIN_PATH/bin/arm-none-eabi-nm" -u')
    expect(ci).toContain('__aeabi_f2d')
    expect(ci).toContain('_malloc_r')
    expect(ci).toContain('aligned_alloc')
    expect(ci).toContain('python3 -B -m py_compile')
    expect(ci).toContain('python3 -B -m unittest discover -s tests/hardware')
    const buddyBot = readFileSync(join(root, '.github/workflows/buddy-bot.yml'), 'utf8')
    expect(buddyBot).not.toContain('ubuntu-latest')
    expect(buddyBot).toContain('buddy-dashboard:')
    expect(buddyBot).toContain('needs: [buddy-bot]')
    expect(buddyBot).toContain('bun install --frozen-lockfile --ignore-scripts')
    expect(buddyBot).not.toContain('bun add --no-save')
    expect(existsSync(join(root, '.github/buddy-bot/package.json'))).toBe(true)
    expect(existsSync(join(root, '.github/buddy-bot/bun.lock'))).toBe(true)
    const dashboardSection = buddyBot.slice(buddyBot.indexOf('buddy-dashboard:'))
    expect(dashboardSection).toContain('BUDDY_BOT_TOKEN')
    expect(ci).toContain('workspace-browser-evidence/incidents')
    expect(ci).toContain('workspace-browser-evidence/patrols')
    expect(ci).toContain("hashFiles('firmware/runtime/toolchain-lock.json')")
    expect(ci).toContain('Exercise all ten grower tools')
    const arducopter = readFileSync(join(root, '.github/workflows/arducopter-services.yml'), 'utf8')
    expect(arducopter).toContain('--require-hashes')
    expect(arducopter).toContain('arducopter-sitl-ubuntu-24.04-')
    expect(existsSync(join(root, '.github/workflows/arducopter-requirements.txt'))).toBe(true)
    const purgeSection = ci.slice(ci.indexOf('purge-namespace:'), ci.indexOf('\n  firmware:'))
    expect(purgeSection).toContain('id: setup')
    expect(Array.from(purgeSection.matchAll(/steps\.setup\.outcome == 'success'/g)).length).toBeGreaterThanOrEqual(2)
  })

  test('checked-in software evidence snapshots keep receive-only safety invariants and current authority policy', () => {
    const authority = JSON.parse(readFileSync(join(root, 'docs/authority-evidence.json'), 'utf8')) as {
      evidence: string
      physicalFlightEnabled: boolean
      boardOutputsInhibited: boolean
      hardwareInLoop: boolean
      policy: typeof authorityPolicy
      scenarios: Array<{ scenario: string }>
    }
    expect(authority.physicalFlightEnabled).toBe(false)
    expect(authority.boardOutputsInhibited).toBe(true)
    expect(authority.hardwareInLoop).toBe(false)
    expect(authority.policy).toEqual(authorityPolicy)
    expect(authority.scenarios.map(item => item.scenario)).toEqual([...authorityScenarios])

    const driver = JSON.parse(readFileSync(join(root, 'docs/driver-protocol-evidence.json'), 'utf8')) as {
      firmwareSitlValidated: boolean
      hardwareValidated: boolean
      results: Array<{ driver: string, transport: string, signed: boolean }>
    }
    expect(driver.firmwareSitlValidated).toBe(false)
    expect(driver.hardwareValidated).toBe(false)
    expect(driver.results.length).toBe(8)

    const runtime = JSON.parse(readFileSync(join(root, 'docs/runtime-evidence.json'), 'utf8')) as {
      nativeHost: { physicalMeasurements: boolean }
      pico2CrossBuild: { boardFlashed: boolean, gpioTimingMeasured: boolean, watchdogResetMeasured: boolean }
      scope: string
    }
    expect(runtime.nativeHost.physicalMeasurements).toBe(false)
    expect(runtime.pico2CrossBuild.boardFlashed).toBe(false)
    expect(runtime.pico2CrossBuild.gpioTimingMeasured).toBe(false)
    expect(runtime.pico2CrossBuild.watchdogResetMeasured).toBe(false)
    expect(runtime.scope).toContain('Historical')

    const sensor = JSON.parse(readFileSync(join(root, 'docs/sensor-evidence.json'), 'utf8')) as {
      pico2CrossBuild: { boardFlashed: boolean, sensorCaptureMeasured: boolean, gpioTimingMeasured: boolean }
      dataset: { actualDeviceCapture: boolean, actualCalibration: boolean, measurementEpochAligned: boolean }
    }
    expect(sensor.pico2CrossBuild.boardFlashed).toBe(false)
    expect(sensor.pico2CrossBuild.sensorCaptureMeasured).toBe(false)
    expect(sensor.pico2CrossBuild.gpioTimingMeasured).toBe(false)
    expect(sensor.dataset.actualDeviceCapture).toBe(false)
    expect(sensor.dataset.actualCalibration).toBe(false)

    const controls = JSON.parse(readFileSync(join(root, 'docs/controls-evidence.json'), 'utf8')) as {
      hardwareValidated: boolean
      physicalFlightEnabled: boolean
      boardOutputsInhibited: boolean
      scenarios: unknown[]
    }
    expect(controls.hardwareValidated).toBe(false)
    expect(controls.physicalFlightEnabled).toBe(false)
    expect(controls.boardOutputsInhibited).toBe(true)
    expect(controls.scenarios.length).toBeGreaterThanOrEqual(5)

    const estimator = JSON.parse(readFileSync(join(root, 'docs/estimator-evidence.json'), 'utf8')) as {
      absoluteHeadingObserved: boolean
      hardwareValidated: boolean
    }
    expect(estimator.absoluteHeadingObserved).toBe(false)
    expect(estimator.hardwareValidated).toBe(false)

    const navigation = JSON.parse(readFileSync(join(root, 'docs/navigation-evidence.json'), 'utf8')) as {
      physicalLatencyMeasured: boolean
      physicalFlightEnabled: boolean
      scenarios: Array<{ modeledOutputsNeutral: boolean }>
    }
    expect(navigation.physicalLatencyMeasured).toBe(false)
    expect(navigation.physicalFlightEnabled).toBe(false)
    expect(navigation.scenarios.every(item => item.modeledOutputsNeutral)).toBe(true)
  })

  test('verifyCliJsonOutput enforces valid JSON objects and physicalFlightEnabled === false', () => {
    expect(verifyCliJsonOutput('{"ok":true,"physicalFlightEnabled":false}\n', { requirePhysicalDisabled: true })).toEqual({ ok: true, physicalFlightEnabled: false })
    expect(() => verifyCliJsonOutput('')).toThrow('empty')
    expect(() => verifyCliJsonOutput('not-json')).toThrow('not valid JSON')
    expect(() => verifyCliJsonOutput('[]')).toThrow('must be an object')
    expect(() => verifyCliJsonOutput('{"physicalFlightEnabled":true}')).toThrow('physicalFlightEnabled !== false')
    expect(() => verifyCliJsonOutput('{"ok":true}', { requirePhysicalDisabled: true })).toThrow('omitted required')
  })
})

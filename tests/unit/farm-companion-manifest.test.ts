import { describe, expect, it } from 'bun:test'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FARM_BROWSER_SUITES, parseFarmBrowserArgs, resolveFarmBrowserSuites } from '../../scripts/farm-browser/context'
import { EXPECTED_BUN_VERSION, expectedBunVersion } from '../../scripts/lib/bun-version'
import { FARM_COMPANION_FILES } from '../../scripts/lib/farm-companion-manifest'
import { reapPidGroup } from '../../scripts/reap-process'

const projectRoot = resolve(import.meta.dir, '../..')

describe('farm companion manifest and qualification harness helpers', () => {
  it('lists only unique existing repository files in FARM_COMPANION_FILES', () => {
    expect(FARM_COMPANION_FILES.length).toBeGreaterThan(50)
    const seen = new Set<string>()
    const duplicates: string[] = []
    const missing: string[] = []
    for (const relPath of FARM_COMPANION_FILES) {
      if (seen.has(relPath)) duplicates.push(relPath)
      seen.add(relPath)
      try {
        if (!lstatSync(resolve(projectRoot, relPath)).isFile())
          missing.push(relPath)
      }
      catch {
        missing.push(relPath)
      }
    }
    expect(duplicates).toEqual([])
    expect(missing).toEqual([])
  })

  it('derives EXPECTED_BUN_VERSION from package.json engines.bun', () => {
    const pkg = JSON.parse(readFileSync(resolve(projectRoot, 'package.json'), 'utf8')) as { engines: { bun: string } }
    const normalized = pkg.engines.bun.replace(/^(?:>=|<=|[~^=])\s*/, '')
    expect(EXPECTED_BUN_VERSION).toBe(normalized)
    expect(expectedBunVersion(projectRoot)).toBe(normalized)
  })

  it('parses farm-browser CLI flags and expands suite prerequisites cleanly', () => {
    const full = parseFarmBrowserArgs(['http://localhost:3000'])
    expect(full.isFullRun).toBe(true)
    expect(full.suites).toEqual([...FARM_BROWSER_SUITES])

    const single = parseFarmBrowserArgs(['--suite', 'application', 'http://localhost:3000'])
    expect(single.isFullRun).toBe(false)
    expect(single.suites).toEqual(['application'])

    const irrigation = parseFarmBrowserArgs(['http://localhost:3000', '--suite=irrigation'])
    expect(irrigation.suites).toEqual(['soil', 'irrigation'])

    const ground = resolveFarmBrowserSuites(['ground'])
    expect(ground).toEqual(['observer', 'herd', 'soil', 'ground'])

    expect(() => resolveFarmBrowserSuites(['nonexistent'])).toThrow(/Unknown farm browser suite/)
    expect(() => parseFarmBrowserArgs(['--suite', 'moisture', 'http://localhost:3000', '/tmp/out', 'a'.repeat(40)])).toThrow(/Rehearsal export requires running all suites/)
  })

  it('handles non-positive or missing PIDs safely in canonical reapPidGroup', () => {
    expect(reapPidGroup(undefined)).toBe(false)
    expect(reapPidGroup(0)).toBe(false)
    expect(reapPidGroup(-1)).toBe(false)
  })
})

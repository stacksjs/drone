import assert from 'node:assert/strict'
import { checkFarmExit, farmCommandResult } from '../farm-command-result'
import { runSpawnSync as spawnSync } from '../lib/bounded-spawn'
import type { CdpPage } from '../lib/cdp-browser'

export const FARM_BROWSER_SUITES = [
  'moisture',
  'observer',
  'herd',
  'mapping',
  'agriculture',
  'harvest',
  'soil',
  'irrigation',
  'ground',
  'application',
] as const

export type FarmBrowserSuite = (typeof FARM_BROWSER_SUITES)[number]

const SUITE_SET = new Set<string>(FARM_BROWSER_SUITES)

const SUITE_PREREQUISITES: Partial<Record<FarmBrowserSuite, readonly FarmBrowserSuite[]>> = {
  irrigation: ['soil'],
  ground: ['observer', 'herd', 'soil'],
}

export interface ParsedFarmBrowserArgs {
  visit?: string
  input?: string
  exportDirectory?: string
  suppliedRevision?: string
  requestedSuites: string[]
  suites: FarmBrowserSuite[]
  isFullRun: boolean
}

export function resolveFarmBrowserSuites(requested: readonly string[]): FarmBrowserSuite[] {
  const names = requested.length === 0 ? ['all'] : requested
  if (names.includes('all')) {
    for (const name of names) {
      if (name !== 'all' && !SUITE_SET.has(name))
        throw new Error(`Unknown farm browser suite "${name}". Expected one of: all, ${FARM_BROWSER_SUITES.join(', ')}`)
    }
    return [...FARM_BROWSER_SUITES]
  }
  const selected = new Set<FarmBrowserSuite>()
  const addWithDeps = (suite: FarmBrowserSuite) => {
    if (selected.has(suite)) return
    for (const dep of SUITE_PREREQUISITES[suite] ?? [])
      addWithDeps(dep)
    selected.add(suite)
  }
  for (const name of names) {
    if (!SUITE_SET.has(name))
      throw new Error(`Unknown farm browser suite "${name}". Expected one of: all, ${FARM_BROWSER_SUITES.join(', ')}`)
    addWithDeps(name as FarmBrowserSuite)
  }
  return FARM_BROWSER_SUITES.filter(suite => selected.has(suite))
}

export function parseFarmBrowserArgs(argv: readonly string[]): ParsedFarmBrowserArgs {
  const requestedSuites: string[] = []
  const positional: string[] = []
  let visitFlag = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--suite') {
      const value = argv[++i]
      assert(value, 'Missing value after --suite')
      const tokens = value.split(',').map(part => part.trim()).filter(Boolean)
      assert(tokens.length > 0, 'Empty value after --suite')
      requestedSuites.push(...tokens)
      continue
    }
    if (arg.startsWith('--suite=')) {
      const value = arg.slice('--suite='.length)
      assert(value, 'Missing value after --suite=')
      const tokens = value.split(',').map(part => part.trim()).filter(Boolean)
      assert(tokens.length > 0, 'Empty value after --suite=')
      requestedSuites.push(...tokens)
      continue
    }
    if (arg === '--visit' && positional.length === 0 && !visitFlag) {
      visitFlag = true
      continue
    }
    assert(!arg.startsWith('--'), `Unknown option "${arg}"`)
    positional.push(arg)
  }
  const suites = resolveFarmBrowserSuites(requestedSuites)
  const isFullRun = suites.length === FARM_BROWSER_SUITES.length
  if (visitFlag) {
    const [visit, exportDirectory] = positional
    assert(visit && exportDirectory && positional.length === 2, 'Supply --visit, the private kit and a fresh rehearsal destination')
    assert(isFullRun, 'Rehearsal export requires running all suites (omit --suite or pass --suite all)')
    return { visit, exportDirectory, requestedSuites, suites, isFullRun }
  }
  const [input, exportDirectory, suppliedRevision] = positional
  assert(
    input && (positional.length === 1 || (positional.length === 3 && exportDirectory && suppliedRevision && /^[a-f0-9]{40}$/.test(suppliedRevision))),
    'Supply the frontend URL and optionally a new private directory and full source revision',
  )
  if (exportDirectory)
    assert(isFullRun, 'Rehearsal export requires running all suites (omit --suite or pass --suite all)')
  return { input, exportDirectory, suppliedRevision, requestedSuites, suites, isFullRun }
}

export interface VisitReceipt {
  profile: string
  revision: string
  label: string
  participant: string
  observer: string
}

export interface FarmBrowserContext {
  cdp: CdpPage
  base: URL
  portable: boolean
  observerUrl: string
  visit?: string
  receipt?: VisitReceipt
  revision?: string
  practiceRoot: string
  practice: string
  reviewKit: string
  returns: string
  observer: string
  participantUrl: (page: string) => string
  restoreNetwork: () => Promise<void>
  visibleText: (selector: string) => Promise<string | null>
  saveDownload: (path: string, text: string) => Promise<void>
  waitForText: (selector: string, expected: string) => Promise<void>
  setField: (selector: string, value: string) => Promise<void>
  checkPage: () => Promise<void>
  retain: (path: string, contents: string | Buffer) => void
  trialResult: (expected: 0 | 1 | 2, args: string[], timeout?: number) => ReturnType<typeof spawnSync>
}

export function trialResult(expected: 0 | 1 | 2, args: string[], timeout?: number) {
  const start = performance.now()
  const result = spawnSync('./buddy', ['farming:trial', ...args], { encoding: 'utf8', timeout })
  const elapsed = performance.now() - start
  if (expected === 1) checkFarmExit('buddy', 'farming:trial', expected, result, elapsed)
  else farmCommandResult('buddy', 'farming:trial', expected, result, elapsed)
  return result
}

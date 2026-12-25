import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const projectRoot = resolve(import.meta.dir, '..', '..')

/**
 * Reads the expected Bun version from `package.json` `engines.bun`,
 * stripping any leading semver comparator (`>=`, `^`, `~`, `=`).
 */
export function expectedBunVersion(root = projectRoot): string {
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    engines?: { bun?: string }
  }
  const raw = manifest.engines?.bun?.trim()
  if (!raw) throw new Error('package.json engines.bun is missing')
  const normalized = raw.replace(/^(?:>=|<=|[~^=])\s*/, '')
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(normalized))
    throw new Error(`Invalid package.json engines.bun version: ${raw}`)
  return normalized
}

export const EXPECTED_BUN_VERSION = expectedBunVersion()

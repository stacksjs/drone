import { lstatSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

export const farmGuides = [
  'docs/partner-walkthrough.md', 'docs/x500-supplier-request.md',
  'docs/farm-companion.md', 'docs/open-farming.md', 'docs/raspberry-pi.md',
  'docs/camera-tracking.md', 'docs/payloads.md', 'docs/cinema.md',
  'docs/agriculture.md', 'docs/mapping.md', 'docs/hardware.md', 'docs/application.md',
]

const repository = 'https://github.com/stacksjs/drone/'

// Only the explicit package list grants offline access. References to source
// code and other repository files stay on the exact tested revision.
export function farmGuide(path: string, files: ReadonlySet<string>, revision: string) {
  if (!farmGuides.includes(path) || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid farm guide or revision')
  const directory = posix.dirname(path)
  return readFileSync(path, 'utf8').replace(/\]\(([^)\s#]+)(#[^)\s]*)?\)/g, (link, url: string, anchor = '') => {
    const source = repository + 'blob/main/'
    if (!url.startsWith(source) && /^[a-z]+:/i.test(url)) return link
    const target = posix.normalize(url.startsWith(source) ? url.slice(source.length) : posix.join(directory, url))
    if (target.startsWith('../') || target === '..' || posix.isAbsolute(target)) throw new Error('Invalid guide link')
    if (files.has(target)) return '](' + posix.relative(directory, target) + anchor + ')'
    const kind = lstatSync(target).isDirectory() ? 'tree' : 'blob'
    return '](' + repository + kind + '/' + revision + '/' + target + anchor + ')'
  })
}

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { participantPages } from '../../resources/functions/drone/agriculture/workspace'
import { exportParticipantWorkspace } from '../../scripts/export-farm-demo'

test('offline grower folder links only the participant pages and preserves the completed copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'farm kit '))
  const directory = join(root, 'Participant')
  try {
    await exportParticipantWorkspace(directory)
    const paths = ['index', ...participantPages].map(page => page + '.html')
    expect(readdirSync(directory).sort()).toEqual([...paths, 'manifest.json'].sort())
    const files = paths.map((path) => {
      const html = readFileSync(join(directory, path), 'utf8')
      if (path === 'agriculture.html') expect(html.match(/href="#agriculture-map"/g)).toHaveLength(2)
      const links = new Set<string>()
      new HTMLRewriter().on('a[href]', {
        element(node) {
          const href = node.getAttribute('href')!
          if (!href.startsWith('#')) links.add(href)
        },
      }).transform(html)
      expect([...links].sort()).toEqual(paths.filter(file => path !== 'index.html' || file !== path).sort())
      expect(html).not.toMatch(/(?:src|href)="\/_stx\/|Open task cards|Play tour/)
      return { path, sha256: createHash('sha256').update(html).digest('hex') }
    })
    const manifest = join(directory, 'manifest.json')
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({ profile: 'farm-participant-v1', files })
    await expect(exportParticipantWorkspace(directory)).rejects.toThrow()
    expect(JSON.parse(readFileSync(manifest, 'utf8')).files).toEqual(files)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

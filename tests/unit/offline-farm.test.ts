import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { participantPages } from '../../resources/functions/drone/agriculture/workspace'
import { verifyVisitFolder, writeVisitKit } from '../../resources/functions/drone/agriculture/visit-kit'
import { exportFarmDemo, exportObserverPage, exportParticipantWorkspace, participantEntries } from '../../scripts/export-farm-demo'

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

test('a single offline page drops the site menu and keeps its own title and notices', () => {
  const tour = exportFarmDemo('demo'), cards = exportObserverPage()
  expect(tour).toContain('id="farm-start"')
  expect(cards).toContain('Keep this screen private.')
  for (const page of [tour, cards, exportFarmDemo('mapping')]) {
    expect(page).not.toMatch(/aria-label="(?:Farm workspace|Main navigation)"/)
    expect(page).not.toMatch(/<a[^>]*href="\/[^"]*"/)
  }
}, 30000)

test('pair private task cards with the correct participant build and verify each copy independently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'paired visit '))
  const directory = join(root, 'visit')
  const revision = 'bead'.repeat(10)
  const participant = join(directory, 'participant'), observer = join(directory, 'observer')
  try {
    const pages = participantEntries(), cards = exportObserverPage()
    await expect(writeVisitKit(directory, 'bad', pages, cards)).rejects.toThrow()
    await expect(writeVisitKit(directory, revision, pages.slice(1), cards)).rejects.toThrow()
    await expect(writeVisitKit(directory, revision, pages, pages[0]!.contents)).rejects.toThrow()
    const receipt = await writeVisitKit(directory, revision, pages, cards)
    expect(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))).toEqual(receipt)
    expect(receipt.label).toMatch(/^[a-f0-9]{12}$/)
    for (const role of ['observer', 'participant'] as const) {
      const folder = join(directory, role)
      expect(await verifyVisitFolder(folder, receipt[role])).toEqual({
        revision, profile: 'grower-visit-v1', label: receipt.label, role, pages: role === 'observer' ? 1 : 11,
      })
      const home = readFileSync(join(folder, 'index.html'), 'utf8')
      expect(home).toContain('Visit ' + receipt.label)
      if (role === 'observer') {
        expect(home).toContain('value="' + revision + '"')
        expect(home).toContain('Open task cards')
      }
      else {
        for (const file of readdirSync(folder)) {
          const contents = readFileSync(join(folder, file), 'utf8')
          expect(contents).not.toMatch(/Open task cards|Play tour|trial-revision|\.\.\/observer|Partner debrief/)
        }
      }
    }
    await expect(writeVisitKit(directory, revision, pages, cards)).rejects.toThrow()
    await expect(verifyVisitFolder(participant, receipt.observer)).rejects.toThrow()
    const verify = () => verifyVisitFolder(participant, receipt.participant)
    const extra = join(participant, 'private.html')
    writeFileSync(extra, cards)
    await expect(verify()).rejects.toThrow()
    rmSync(extra)
    const page = join(participant, 'ground.html')
    const original = readFileSync(page)
    writeFileSync(page, Buffer.concat([Buffer.from([239, 187, 191]), original]))
    await expect(verify()).rejects.toThrow()
    rmSync(page)
    await expect(verify()).rejects.toThrow()
    const outside = join(root, 'original.html')
    writeFileSync(outside, original)
    symlinkSync(outside, page)
    await expect(verify()).rejects.toThrow()
    rmSync(page)
    writeFileSync(page, original)
    expect((await verify()).role).toBe('participant')
    writeFileSync(join(participant, 'manifest.json'), '{}')
    await expect(verify()).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

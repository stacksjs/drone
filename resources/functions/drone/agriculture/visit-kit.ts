import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { sha256Hex } from '../shared/digest'
import { isPlainRecord } from '../shared/plain-data'
import { participantPages } from './workspace'

type Page = { path: string, contents: string }
type Role = 'participant' | 'observer'
const digest = sha256Hex
const profile = 'grower-visit-v1'
function paths(role: Role) {
  return role === 'observer' ? ['index.html'] : ['index.html', ...participantPages.map(name => name + '.html')]
}
function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('Invalid visit workspace')
}
function inventory(pages: Page[]) {
  return pages.map(({ path, contents }) => ({ path, sha256: digest(contents) }))
}

// The pairing label is a visual cross-check, not authentication. It covers
// both unlabelled builds. Each role gets its own digest of the final files.
export async function writeVisitKit(directory: string, revision: string, participant: Page[], observer: string) {
  check(/^[a-f0-9]{40}$/.test(revision))
  const label = digest(JSON.stringify([revision, inventory(participant), digest(observer)])).slice(0, 12)
  function stamp(html: string, role: Role) {
    let titles = 0, fields = 0
    const output = new HTMLRewriter().on('main h1', { element(node) {
      titles++
      node.after('<p data-visit-label class="font-mono text-sm">Visit ' + label + '</p>', { html: true })
    } }).on('#trial-revision', { element(node) {
      fields++
      node.setAttribute('value', revision)
      node.setAttribute('readonly', '')
    } }).transform(html)
    check(titles === 1 && fields === Number(role === 'observer'))
    return output
  }
  const entries: Page[] = []
  function pack(role: Role, pages: Page[]) {
    const names = paths(role)
    check(pages.length === names.length && pages.every((p, i) => p.path === names[i]))
    const files = pages.map(p => ({ path: p.path, contents: p.path === 'index.html' ? stamp(p.contents, role) : p.contents }))
    const manifest = JSON.stringify({ profile, role, revision, label, files: inventory(files) }) + '\n'
    for (const file of [...files, { path: 'manifest.json', contents: manifest }])
      entries.push({ path: role + '/' + file.path, contents: file.contents })
    return digest(manifest)
  }
  const receipt = { profile, revision, label, participant: pack('participant', participant),
    observer: pack('observer', [{ path: 'index.html', contents: observer }]) }
  await writeCompletedArtifact(directory, entries, JSON.stringify(receipt) + '\n')
  return receipt
}

export async function verifyVisitFolder(directory: string, expected: string) {
  check(/^[a-f0-9]{64}$/.test(expected))
  const dirBefore = await lstat(directory)
  check(!dirBefore.isSymbolicLink() && dirBefore.isDirectory())
  const read = (name: string, maxBytes: number) => readMissionFile(join(directory, name), { maxBytes, preserveBom: true })
  const raw = await read('manifest.json', 16384)
  check(digest(raw) === expected)
  const invalid = (): never => { throw new Error('Invalid visit workspace') }
  const parsed = parseJsonSafe(raw, invalid)
  check(isPlainRecord(parsed))
  const { role, revision, label, files } = parsed
  check((role === 'participant' || role === 'observer') && typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision)
    && typeof label === 'string' && /^[a-f0-9]{12}$/.test(label) && Array.isArray(files))
  const names = paths(role)
  const items = await readdir(directory, { withFileTypes: true })
  check(files.length === names.length && items.length === names.length + 1 && items.every(item => !item.isSymbolicLink() && item.isFile()))
  const pages = []
  for (const name of names) pages.push({ path: name, contents: await read(name, 8388608) })
  const dirAfter = await lstat(directory)
  check(!dirAfter.isSymbolicLink() && dirAfter.isDirectory() && dirAfter.dev === dirBefore.dev && dirAfter.ino === dirBefore.ino)
  check(raw === JSON.stringify({ profile, role, revision, label, files: inventory(pages) }) + '\n')
  return { profile, role, revision, label, pages: pages.length }
}

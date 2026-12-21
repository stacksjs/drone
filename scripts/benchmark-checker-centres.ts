import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { decode } from 'ts-images'
import { checkerCentres } from '../resources/functions/drone/mapping/checker-centres'

assert(process.argv.length === 3, 'Supply the pinned Helenenschacht source directory')
const root = resolve(process.argv[2]!)
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const table = readFileSync(join(root, 'GCP', 'gcp_list.txt'))
assert.equal(hash(table), '79af7a75181a22348f0539b7776f8955f530c748c7b6db7259c649e69b26be8d')
const marks = table.toString().trim().split(/\r?\n/).slice(1).map((line) => {
  const [, , , x, y, name, target] = line.split(/\s+/)
  assert(name && target)
  return { name, x: Number(x), y: Number(y), target }
})
const names = marks.map(m => m.name).sort()
assert.equal(new Set(names).size, 35)
const photo = (name: string) => readFileSync(join(root, 'images', name))
const digests = names.map(name => hash(photo(name)))
const inventory = hash(names.map((name, i) => digests[i] + '  ' + name + '\n').join(''))
assert.equal(inventory, '4db723b4c42c5a37fb67975fed11128009a9ddcda00a497ae846b80568d9a775')

async function scan(name: string, digest: string) {
  const bytes = photo(name)
  assert.equal(hash(bytes), digest)
  const image = await decode(bytes)
  assert(image.width === 5472 && image.height === 3648 && image.bitDepth === 8)
  return checkerCentres(image)
}

// No annotation, target ID, scale estimate from a mark or crop enters the search.
const scans = new Map<string, Awaited<ReturnType<typeof scan>>>()
for (const [i, name] of names.entries()) scans.set(name, await scan(name, digests[i]!))
const rows = marks.map(({ name, target, x, y }) => {
  const { status, candidates } = scans.get(name)!
  const errors = candidates.map(p => Math.hypot(p.x - x, p.y - y))
  return { name, target, status, candidates: candidates.length, nearestPx: errors.length ? Math.min(...errors) : null,
    strongestPx: errors[0] ?? null, within10: errors.filter(e => e <= 10).length }
})
function report(development: boolean) {
  const group = rows.filter(row => (row.target === '1') === development)
  return {
    images: group.length, overloaded: group.filter(r => r.status === 'overloaded').length,
    candidates: group.reduce((n, r) => n + r.candidates, 0),
    multiple: group.filter(r => r.candidates > 1).length,
    singleOutside10: group.filter(r => r.candidates === 1 && !r.within10).length,
    radii: [3, 6, 10].map(px => ({ px,
      any: group.filter(r => r.nearestPx !== null && r.nearestPx <= px).length,
      strongest: group.filter(r => r.strongestPx !== null && r.strongestPx <= px).length })),
  }
}
console.log(JSON.stringify({ source: 'Helenenschacht', inventory, registrationAllowed: false,
  development: report(true), heldOut: report(false), rows }, null, 2))

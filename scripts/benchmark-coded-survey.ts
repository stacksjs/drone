import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { decode } from 'ts-images'
import { codedSurvey } from '../resources/functions/drone/mapping/coded-survey'

assert(process.argv.length === 3, 'Supply the pinned Find-GCP checkout')
const root = resolve(process.argv[2]!)
const revision = '7763b73b0e1b0ed924a322df611b9c7549e88927'
function checked(path: string, expected: string) {
  const bytes = readFileSync(join(root, path))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected)
  return bytes
}
const files = [
  ['DJI_0172.JPG', '230e9d9c2946ff7cc2e681e85007c302ed000b6461d25979e39aa625867b7383'],
  ['DJI_0173.JPG', '1da6b32d36f0c1868d3fe1a95f6f68a3224a41139c7967b32bf23cf8f9107daf'],
  ['DJI_0174.JPG', '56fd567ba02588d362e3bdc422c079c38de5ce26f1635b3b65f46d1fd55f25c8'],
  ['bme/DJI_0180.jpg', '46ed1df16251d65860e078abf0a2815de70e9f49e1ede4017cf01c3b91752872'],
  ['bme/DJI_0181.jpg', '6870ad8b57e1213c39199eb2a8439ff1661c94ecc9d714e2058faacb1fb443bc'],
] as const
async function scanPhoto(path: string, digest: string) {
  const image = await decode(checked(join('samples', path), digest))
  assert(image.bitDepth === 8)
  return { name: path.split('/').pop()!, scan: codedSurvey(image), foreign: codedSurvey(image, 'field-6-v1') }
}

const results = []
for (const [path, digest] of files) {
  results.push(await scanPhoto(path, digest))
  // Release the decoded sensor frame before starting the next JPEG.
  Bun.gc(true)
}

// Compare with the other detector only after all images have been scanned.
// Its authors explicitly identify one false match in sample 4.
const lines = checked('README.md', '3098d632af8d07fb3d415049fb6ecdccb282728f7b70bbd6f421456f885d7192').toString().split('\n')
const rows = results.map(({ name, scan, foreign }, i) => {
  const published = lines.slice(i < 3 ? 394 : 457, i < 3 ? 412 : 479).flatMap((line) => {
    const [x, y, photo, code] = line.trim().split(/\s+/).slice(-4)
    if (photo !== name) return []
    return [{ x: Number(x), y: Number(y), code: Number(code) }]
  })
  assert.equal(published.length, [6, 5, 7, 10, 12][i])
  const negative = (p: { x: number, y: number }) => i === 3 && p.x === 2584 && p.y === 64
  const references = published.filter(p => !negative(p))
  const unused = new Set(scan.readings)
  const unmatched = [], distances = []
  for (const p of references) {
    const near = [...unused].filter(r => r.code === p.code && Math.hypot(r.x - p.x, r.y - p.y) <= 3)
    if (near.length !== 1) unmatched.push(p.code)
    else {
      const r = near[0]!
      unused.delete(r)
      distances.push(Math.hypot(r.x - p.x, r.y - p.y))
    }
  }
  return { name, foreignStatus: foreign.status, foreignReadings: foreign.readings.length, development: i === 0, status: scan.status, published: references.length, found: scan.readings.length,
    matched: distances.length, maxMatchedPx: distances.length ? Math.max(...distances) : null,
    ambiguousByOneCell: scan.readings.filter(r => r.oneCellAlternatives.length).map(r => r.code),
    unmatched, extra: [...unused].map(r => r.code), duplicates: scan.duplicates,
    knownFalseLocationDetected: published.filter(negative).some(p => scan.readings.some(r => Math.hypot(r.x - p.x, r.y - p.y) <= 3)) }
})
console.log(JSON.stringify({ revision, registrationAllowed: false, rows }, null, 2))

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'

// These two specific STEP exports use local Y as the through-plate axis.
// Include all cylindrical centres, even fillets and slot ends, for a conservative negative screen.
type Point = { x: number, z: number, radius: number, faces: number[] }

function patterns(points: Point[]) {
  const matches = new Map<string, Point[]>()
  const near = (p: Point, x: number, z: number) => Math.hypot(p.x - x, p.z - z) < 0.01
  for (const a of points) {
    for (const b of points) {
      const dx = b.x - a.x, dz = b.z - a.z
      const length = Math.hypot(dx, dz)
      if (Math.abs(length - 58) >= 0.01) continue
      for (const side of [-49, 49]) {
        const u = -dz * side / length, v = dx * side / length
        const c = points.find(p => near(p, a.x + u, a.z + v))
        const d = points.find(p => near(p, b.x + u, b.z + v))
        if (!c || !d) continue
        const group = [a, b, d, c]
        matches.set(group.map(p => p.faces[0]).sort().join(','), group)
      }
    }
  }
  return Array.from(matches.values())
}
const rotated = ([[0, 0], [58, 0], [58, 49], [0, 49]] as const).map(([x, z], i) => ({
  x: 4 + 0.6 * x - 0.8 * z, z: -10 + 0.8 * x + 0.6 * z, radius: 1.3, faces: [i],
}))
assert.equal(patterns(rotated).length, 1)
assert.equal(patterns(rotated.slice(0, 3)).length, 0)
assert.equal(patterns(rotated.map(p => ({ ...p, z: p.z * 1.01 }))).length, 0)

const MAX_STEP_BYTES = 32 * 1024 * 1024

function readRegularStepFile(path: string): Uint8Array {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const fd = openSync(path, flags)
  try {
    const info = fstatSync(fd)
    assert(info.isFile() && info.size > 0 && info.size <= MAX_STEP_BYTES, 'Expected a regular local STEP model up to 32 MiB')
    const chunks: Buffer[] = []
    let total = 0
    const scratch = Buffer.allocUnsafe(256 * 1024)
    for (;;) {
      const bytesRead = readSync(fd, scratch, 0, scratch.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      assert(total <= MAX_STEP_BYTES, 'Expected a regular local STEP model up to 32 MiB')
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
    }
    assert(total > 0, 'Expected a non-empty STEP model')
    return Buffer.concat(chunks, total)
  }
  finally {
    closeSync(fd)
  }
}

async function check(path: string, digest: string, plates: [string, number][], inspectRails = false) {
  const data = readRegularStepFile(path)
  assert.equal(createHash('sha256').update(data).digest('hex'), digest, 'Different model. Review its revision and geometry independently.')
  const text = new TextDecoder().decode(data).replace(/[\r\n]/g, '')
  assert(text.includes('SI_UNIT(.MILLI.,.METRE.)'))
  const entities = new Map<number, string>()
  for (const row of text.matchAll(/#(\d+)\s*=\s*([^;]+);/g)) entities.set(Number(row[1]), row[2]!)
  function get(n: number) {
    const entry = entities.get(n)
    assert(entry, 'Missing STEP entry ' + n)
    return entry
  }
  const refs = (n: number) => [...get(n).matchAll(/#(\d+)/g)].map(r => Number(r[1]))
  const vector = (n: number) => get(n).split('(').at(-1)!.split(')')[0]!.split(',').map(Number)
  let rails = null
  if (inspectRails) {
    // Check the local bases before relying on the simple axis transforms below.
    const unit = (n: number) => vector(n).map(v => Object.is(v, -0) ? 0 : v)
    for (const [transform, placement] of [[20810, 15], [63835, 55], [63841, 59]])
      assert.deepEqual(refs(transform!), [11, placement])
    assert.deepEqual([12, 13, 14, 16, 17, 18].map(unit), [[0, 0, 0], [0, 0, 1], [1, 0, 0], [0, 0, 0], [0, 0, 1], [-1, 0, 0]])
    assert.deepEqual([56, 57, 58, 60, 61, 62].map(unit), [[0, -15, 29.5], [-1, 0, 0], [0, -1, 0], [0, -15, -29.5], [-1, 0, 0], [0, -1, 0]])
    for (const n of [63811, 63823]) assert(get(n).endsWith(',5.)'))
    assert.deepEqual([63679, 63775].map(unit), [[0, 0, -124], [0, 0, 124]])
    for (const [i, n] of [1112, 1172, 1232, 1292].entries()) {
      const x = i % 2 ? 24 : -24, z = i > 1 ? 29.5 : -29.5
      assert.deepEqual(unit(n), [x, 0,z])
      assert.deepEqual(unit(n + 5210), [x, 2,z])
    }
    // Plate placement 15 reverses Y. Tube placements 55 and 59 run along assembly X.
    const railRadius = Number(get(63811).split(',').at(-1)!.slice(0, -1))
    const plateUnderside = -vector(6322)[1]!
    const railY = vector(56)[1]!
    const spacing = vector(56)[2]! - vector(60)[2]!
    rails = {
      railGapMm: spacing - 2 * railRadius,
      plateToRailMm: plateUnderside - (railY + railRadius),
      railLengthMm: vector(63775)[2]! - vector(63679)[2]!,
    }
    assert.deepEqual(rails, { railGapMm: 49, plateToRailMm: 8, railLengthMm: 248 })
  }
  const results = plates.map(([name, shell]) => {
    assert(get(shell).startsWith('CLOSED_SHELL('))
    const axes: Point[] = []
    let count = 0
    for (const face of refs(shell)) {
      assert(get(face).startsWith('ADVANCED_FACE('))
      const surface = refs(face).at(-1)!
      if (!get(surface).startsWith('CYLINDRICAL_SURFACE(')) continue
      count++
      const [origin, axis] = refs(refs(surface)[0]!)
      assert(Math.abs(vector(axis!)[1]!) > 0.999999)
      const [x, , z] = vector(origin!)
      const radius = Number(get(surface).split(',').at(-1)!.slice(0, -1))
      assert(Number.isFinite(x) && Number.isFinite(z) && radius > 0)
      const old = axes.find(a => Math.hypot(a.x - x!, a.z - z!) < 0.00001 && Math.abs(radius - a.radius) < 0.00001)
      if (old) old.faces.push(face)
      else axes.push({x: x!, z: z!, radius, faces: [face]})
    }
    const groups = patterns(axes)
    return { name, shell, count, groups, axes }
  })
  return { results, rails }
}

assert(process.argv.length === 4, 'Supply S500-C1_ASM.step and x500v2-frame.step in that order')
const s500 = await check(process.argv[2]!, 'c8d3bc53168bbfe29d7c49cfe49f8523844c5c12d6431a4ea0c30e8b2d851c36',
  [['S500 bottom', 178], ['S500 top', 20823], ['S500 battery', 92925]], true)
const x500 = await check(process.argv[3]!, 'e7ccd422cf7825b61ad8270a98d8fbbbc12aced102cc6a20ed17ee66b816c360',
  [['X500 platform', 69799]])
const plates = [...s500.results, ...x500.results]
assert.deepEqual(plates.map(p => [p.count, p.axes.length, p.groups.length]), [[138, 94, 0], [97, 85, 0], [24, 20, 0], [53, 53, 2]])
const near = plates[0]!.axes.filter(p => Math.abs(p.x) === 24 && Math.abs(p.z) === 29.5)
assert.equal(near.length, 4)
for (const p of near) assert.equal(p.radius, 2.5)
for (const group of plates[3]!.groups) {
  for (const p of group) assert.equal(p.radius, 1.3)
}
const offsetMm = Math.hypot(Math.abs(near[0]!.x) - 49 / 2, Math.abs(near[0]!.z) - 58 / 2)
console.log(JSON.stringify({
  plates, s500: { offsetMm, ...s500.rails, near },
  limitations: 'Nominal CAD centres only. No load, retention or assembled clearance qualification.',
}, null, 2))

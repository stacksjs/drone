import { expect, test } from 'bun:test'
import { herdTiles, scanHerdPixels } from '../../resources/functions/drone/agriculture/herd-tiles'

const empty = () => new Float32Array(8400 * 85)
function cow(cx: number, cy: number, confidence = .75) {
  const output = empty()
  output[0] = cx / 8
  output[1] = cy / 8
  output[4] = confidence
  output[24] = 1
  return output
}
const photo = (width: number, height: number) => new Uint8ClampedArray(width * height * 4)

test('tile prefixes count the exact union including last strips and a one-pixel extension', () => {
  for (const [w, h] of [[640, 640], [641, 640], [1201, 1453], [4000, 3000]] as const) {
    const seen = new Uint8Array(w * h)
    let total = 0
    for (const { x, y, newPixels } of herdTiles(w, h)) {
      let added = 0
      for (let r = y; r < y + 640; r++) {
        for (let c = x; c < x + 640; c++) {
          const i = r * w + c
          if (!seen[i]) added++
          seen[i] = 1
        }
      }
      expect(newPixels).toBe(added)
      total += added
    }
    expect(total).toBe(w * h)
  }
  expect(herdTiles(4000, 3000)).toHaveLength(48)
  expect(() => herdTiles(639, 640)).toThrow()
  expect(() => herdTiles(8000, 5000)).toThrow()
})

test('BGR crops overlap, duplicate cattle merge across tiles and strongest source survives', async () => {
  const image = photo(1152, 640)
  image.set([3, 8, 10, 255], 512 * 4)
  let calls = 0
  const result = await scanHerdPixels(1152, 640, image, async input => {
    const offset = calls ? 0 : 512
    expect([input[offset], input[offset + 409600], input[offset + 819200]]).toEqual([10, 8, 3])
    return calls++ ? cow(48, 10, .875) : cow(560, 10)
  })
  expect(result.completed.map(tile => tile.proposals)).toEqual([1, 1])
  expect(result.proposals).toEqual([{ tile: 1, score: .875, box: [556000, 6000, 564000, 14000] }])
  expect(result.unknownPixels).toBe(0)
})

test('an animal cut by the tile edge may be centred just outside it', async () => {
  const result = await scanHerdPixels(640, 640, photo(640, 640), async () => cow(-3, 300))
  expect(result.unknownPixels).toBe(0)
  expect(result.proposals).toHaveLength(1)
  expect(result.proposals![0]!.box[0]).toBe(0)
  await expect(scanHerdPixels(640, 640, photo(640, 640), async () => cow(-40, 300))).rejects.toThrow('Invalid detector box')
})

test('interrupted tiles withhold all suggestions and preserve unknown area even after inference', async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController()
    let calls = 0
    const result = await scanHerdPixels(1152, 640, photo(1152, 640), async () => {
      if (!calls++) return cow(200, 300)
      if (!abort) throw new Error('inference interrupted')
      controller.abort()
      return empty()
    }, controller.signal)
    expect(result.proposals).toBeNull()
    expect(result.unknownPixels).toBe(512 * 640)
    expect(result.remaining).toEqual([{ x: 512, y: 0, newPixels: 512 * 640 }])
  }
})

test('zero suggestions cannot clear a field, and corrupt results cannot pass as empty', async () => {
  const image = photo(640, 640)
  const run = (data: Float32Array) => scanHerdPixels(640, 640, image, async () => data)
  const other = cow(320, 320)
  other[6] = 1
  for (const output of [empty(), other, cow(50, 50, .099)]) {
    expect(await run(output)).toMatchObject({ unknownPixels: 0, proposals: [], absenceVerified: false, individualCountVerified: false })
  }
  const nan = empty()
  nan[nan.length - 1] = NaN
  for (const bad of [nan, empty().slice(1), cow(-20, -20), cow(300, 300, 1.1)])
    await expect(run(bad)).rejects.toThrow()
  // Border-touching animals clamp cleanly to the photo bounds rather than aborting the scan.
  expect((await run(cow(2, 2))).proposals).toEqual([{ tile: 0, score: .75, box: [0, 0, 6000, 6000] }])
  await expect(scanHerdPixels(640, 640, image.slice(1), async () => empty())).rejects.toThrow()
})

test('suppression keeps an exact 45 percent overlap and never truncates a crowded return', async () => {
  const run = (data: Float32Array) => scanHerdPixels(640, 640, photo(640, 640), async () => data)
  function pair(shift: number) {
    const output = empty()
    for (const [i, x] of [100, 100 + shift].entries()) {
      output[i * 85] = x / 8 - i
      output[i * 85 + 1] = 10
      output[i * 85 + 2] = Math.log(29 / 8)
      output[i * 85 + 4] = .75
      output[i * 85 + 24] = 1
    }
    return output
  }
  expect((await run(pair(11))).proposals).toHaveLength(2)
  expect((await run(pair(10))).proposals?.map(p => p.box)).toEqual([[85500, 76000, 114500, 84000]])
  const crowded = empty()
  for (let i = 0; i < 129; i++) {
    crowded[i * 85] = .5
    crowded[i * 85 + 1] = .5
    crowded[i * 85 + 4] = .75
    crowded[i * 85 + 24] = 1
  }
  await expect(run(crowded)).rejects.toThrow('Too many cattle proposals')
})

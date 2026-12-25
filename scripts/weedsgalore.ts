// Celikkan et al., WeedsGalore (CC BY 4.0). See docs/agriculture.md for the data and limits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { decode } from 'ts-images'
import { runSpawnSyncBuffer } from './lib/bounded-spawn'

export async function weedsGalore(path: string) {
  const archive = resolve(path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  const digest = hash.digest('hex')
  assert.equal(digest, '5d8395c274d990cd8fbfa728445f65c398be2b5d777bd5145eb9ae5ca4d9b68c', 'Expected the pinned GFZ dataset')

  function entry(name: string) {
    const out = runSpawnSyncBuffer('unzip', ['-p', archive, 'weedsgalore-dataset/' + name], { maxBuffer: 2 ** 20, timeout: 60000 })
    if (out.error) throw out.error
    assert.equal(out.status, 0, name)
    return out.stdout
  }

  async function plane(path: string, depth: 8 | 16) {
    const bytes = entry(path)
    assert.equal(bytes.readUInt32BE(16), 600)
    assert.equal(bytes.readUInt32BE(20), 600)
    assert.equal(bytes[24], depth)
    assert.equal(bytes[25], 0, 'Expected grayscale')
    const { data, bitDepth, width, height } = await decode(bytes)
    assert(width === 600 && height === 600 && bitDepth === 8 && data.length === 4 * width * height)
    const values = new Uint8Array(width * height)
    for (let i = 0; i < values.length; i++) {
      const j = 4 * i
      assert(data[j] === data[j + 1] && data[j] === data[j + 2] && data[j + 3] === 255)
      values[i] = data[j]!
    }
    return values
  }

  return { digest, entry, plane }
}

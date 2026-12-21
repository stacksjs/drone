import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { decode } from 'ts-images'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { campaignPhotos, checkPng } from '../../resources/functions/drone/mapping/photo'

function chunk(type: string, body: Buffer) {
  const part = Buffer.alloc(body.length + 12)
  part.writeUInt32BE(body.length)
  part.write(type, 4)
  body.copy(part, 8)
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4)
  return part
}

const width = 119, height = 101
function fixture(channels: number, first: number, split: boolean, extra = 0) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = channels === 3 ? 2 : 6
  const stride = 1 + width * channels
  const raw = Buffer.alloc(stride * height + extra)
  // Vary the residuals directly. The reference decoder supplies the pixels.
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 137 + (i >> 5)) & 255
  for (let y = 0; y < height; y++) raw[y * stride] = (y + first) % 5
  raw[0] = first
  const compressed = deflateSync(raw)
  const parts = split ? [compressed.subarray(0, 1), compressed.subarray(1)] : [compressed]
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    ...parts.map(part => chunk('IDAT', part)), chunk('IEND', Buffer.alloc(0))])
}

test('registered RGB and RGBA match the image codec across all first-row and interior filters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'registered-photo-'))
  try {
    const plan = JSON.parse(readFileSync('examples/registration/campaign.json', 'utf8'))
    const read = campaignPhotos(join(root, 'campaign.json'), plan.toleranceMm)
    for (const channels of [3, 4]) {
      for (let first = 0; first < 5; first++) {
        const bytes = fixture(channels, first, first % 2 === 0)
        writeFileSync(join(root, 'frame.png'), bytes)
        const reference = await decode(bytes)
        const photo = await read('frame.png', pestHash(bytes), plan.visits[0].images[0].registration)
        expect(photo.bytes.equals(bytes)).toBe(true)
        expect(photo.channels).toBe(channels)
        const expected = reference.data.length === width * height * channels
          ? reference.data : reference.data.filter((_, index) => index % 4 < channels)
        expect(photo.raster.data.equals(Buffer.from(expected))).toBe(true)
      }
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('invalid filters and short or oversized inflated rows are refused even with valid CRCs', () => {
  expect(() => checkPng(fixture(3, 5, true))).toThrow()
  expect(() => checkPng(fixture(4, 3, false, -1))).toThrow()
  expect(() => checkPng(fixture(3, 4, true, 1))).toThrow()
})

test('a tiny PNG uses the minimum decoder chunk without accepting padding or truncated rows', () => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(2)
  header.writeUInt32BE(2, 4)
  header[8] = 8
  header[9] = 2
  const make = (length: number) => Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(length))), chunk('IEND', Buffer.alloc(0)),
  ])
  expect(checkPng(make(14))).toEqual({ width: 2, height: 2 })
  for (const size of [13, 15, 64, 65]) expect(() => checkPng(make(size))).toThrow()
})

import { crc32 } from 'node:zlib'

/**
 * Unpacks one complete `.xz` file, as vehicles use for their descriptions of parameters and events.
 * Bun has no decoder for this format. Only plain LZMA2 blocks are accepted, output never exceeds
 * `maximumBytes`, and every checksum in the file has to match.
 */
export function unpackXz(input: Uint8Array, maximumBytes: number, options?: { requireCheck?: boolean }): Uint8Array {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 64 * 1024 * 1024) throw new RangeError('Unpacked size must be bounded by 1 byte to 64 MiB')
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength), end = input.length
  const bad = (what: string): never => { throw new Error(`Invalid xz file: ${what}`) }
  if (end < 32 || end % 4 || [0xFD, 0x37, 0x7A, 0x58, 0x5A, 0].some((byte, i) => input[i] !== byte)) bad('not an xz file')
  if (input[6] !== 0 || crc32(input.subarray(6, 8)) !== view.getUint32(8, true)) bad('damaged header')
  const check = input[7]!, checkBytes = ({ 0: 0, 1: 4, 4: 8 } as Record<number, number>)[check]
  if (checkBytes === undefined || (options?.requireCheck && check === 0)) return bad(`unsupported check ${check}`)
  if (input[end - 2] !== 0x59 || input[end - 1] !== 0x5A || crc32(input.subarray(end - 8, end - 2)) !== view.getUint32(end - 12, true) || input[end - 4] !== 0 || input[end - 3] !== check) bad('damaged footer')
  const indexAt = end - 12 - (view.getUint32(end - 8, true) + 1) * 4
  if (indexAt < 12) bad('index is out of place')

  let at = 12
  const integer = (limit: number) => {
    let value = 0
    for (let i = 0; i < 8; i++) {
      if (at >= limit) return bad('cut short')
      const byte = input[at++]!
      value += (byte & 0x7F) * 2 ** (7 * i)
      if (byte < 0x80) { if (!byte && i || !Number.isSafeInteger(value)) return bad('bad integer'); return value }
    }
    return bad('integer is too long')
  }
  const output = createOutput(maximumBytes), records: { unpadded: number, unpacked: number }[] = []
  while (at < indexAt) {
    const start = at, headerEnd = start + (input[at]! + 1) * 4
    if (input[at] === 0 || headerEnd > indexAt || crc32(input.subarray(start, headerEnd - 4)) !== view.getUint32(headerEnd - 4, true)) bad('damaged block header')
    const flags = input[at + 1]!
    at += 2
    if (flags & 0x3F) bad('unsupported filters')
    const packed = flags & 0x40 ? integer(headerEnd - 4) : null, unpacked = flags & 0x80 ? integer(headerEnd - 4) : null
    if (integer(headerEnd - 4) !== 0x21 || integer(headerEnd - 4) !== 1) bad('unsupported filters')
    if (at >= headerEnd - 4) bad('cut short')
    const dictProp = input[at++]!
    if (dictProp > 40) bad('unsupported filters')
    const dictionarySize = dictProp === 40 ? 0xFFFFFFFF : (2 | (dictProp & 1)) * 2 ** (Math.floor(dictProp / 2) + 11)
    while (at < headerEnd - 4) if (input[at++] !== 0) bad('block header padding')
    at = headerEnd
    const first = output.length
    at = unpackLzma2(input, at, indexAt, output, dictionarySize)
    const size = output.length - first
    if (packed !== null && packed !== at - headerEnd || unpacked !== null && unpacked !== size) bad('block size does not match')
    records.push({ unpadded: at - start + checkBytes, unpacked: size })
    while ((at - start) % 4) if (at >= indexAt || input[at++] !== 0) bad('block padding')
    if (at + checkBytes > indexAt) bad('cut short')
    const block = output.bytes().subarray(first)
    if (check === 1 && crc32(block) !== view.getUint32(at, true) || check === 4 && crc64(block) !== view.getBigUint64(at, true)) bad('contents do not match their checksum')
    at += checkBytes
  }
  const indexEnd = end - 12 - 4
  if (input[at++] !== 0 || integer(indexEnd) !== records.length) bad('index does not match')
  for (const record of records) if (integer(indexEnd) !== record.unpadded || integer(indexEnd) !== record.unpacked) bad('index does not match')
  if (indexEnd - at > 3) bad('index padding')
  while (at < indexEnd) if (input[at++] !== 0) bad('index padding')
  if (at !== indexEnd || crc32(input.subarray(indexAt, indexEnd)) !== view.getUint32(indexEnd, true)) bad('damaged index')
  return output.bytes().slice()
}

const crc64Table = Array.from({ length: 256 }, (_, i) => {
  let value = BigInt(i)
  for (let bit = 0; bit < 8; bit++) value = value & 1n ? value >> 1n ^ 0xC96C5795D7870F42n : value >> 1n
  return [Number(value & 0xFFFFFFFFn), Number(value >> 32n)] as const
})
function crc64(bytes: Uint8Array): bigint {
  let low = 0xFFFFFFFF, high = 0xFFFFFFFF
  for (const byte of bytes) {
    const [tableLow, tableHigh] = crc64Table[(low ^ byte) & 0xFF]!
    low = ((low >>> 8 | high << 24) ^ tableLow) >>> 0
    high = (high >>> 8 ^ tableHigh) >>> 0
  }
  return (BigInt(~high >>> 0) << 32n) | BigInt(~low >>> 0)
}

/** Grows up to its limit and doubles as the dictionary that repeats are copied from. */
function createOutput(maximumBytes: number) {
  let data = new Uint8Array(Math.min(maximumBytes, 65_536)), length = 0
  return {
    get length() { return length },
    bytes: () => data.subarray(0, length),
    at: (back: number) => data[length - back]!,
    push(byte: number) {
      if (length === data.length) {
        if (length >= maximumBytes) throw new RangeError('Unpacked file exceeds its size limit')
        const grown = new Uint8Array(Math.min(maximumBytes, length * 2))
        grown.set(data); data = grown
      }
      data[length++] = byte
    },
  }
}
type Output = ReturnType<typeof createOutput>

const probabilities = (size: number) => new Uint16Array(size).fill(1024)
const lengthModel = () => ({ choice: probabilities(2), low: probabilities(16 * 8), mid: probabilities(16 * 8), high: probabilities(256) })
const model = (lc: number, lp: number) => ({
  isMatch: probabilities(12 * 16), isRep: probabilities(12), isRep0: probabilities(12), isRep1: probabilities(12), isRep2: probabilities(12), isRep0Long: probabilities(12 * 16),
  slot: probabilities(4 * 64), special: probabilities(128), align: probabilities(16), matchLength: lengthModel(), repeatLength: lengthModel(), literal: probabilities(0x300 << (lc + lp)),
  state: 0, reps: [0, 0, 0, 0] as [number, number, number, number],
})

function unpackLzma2(input: Uint8Array, from: number, limit: number, output: Output, dictionarySize: number): number {
  const bad = (what: string): never => { throw new Error(`Invalid xz file: ${what}`) }
  let at = from, properties: { lc: number, lp: number, pb: number } | null = null, coder: ReturnType<typeof model> | null = null, dictionaryStart = -1
  const need = (count: number) => { if (at + count > limit) bad('cut short') }
  for (;;) {
    need(1)
    const control = input[at++]!
    if (control === 0) return at
    if (control === 1 || control >= 0xE0) dictionaryStart = output.length
    else if (dictionaryStart < 0) bad('first chunk needs a new dictionary')
    if (control < 0x80) {
      if (control > 2) bad('unknown chunk')
      need(2)
      const size = (input[at]! << 8 | input[at + 1]!) + 1
      at += 2; need(size)
      for (let i = 0; i < size; i++) output.push(input[at++]!)
      // The next packed chunk has to say how it continues.
      if (control === 1) coder = null
      continue
    }
    need(4)
    const unpacked = ((control & 0x1F) << 16 | input[at]! << 8 | input[at + 1]!) + 1, packed = (input[at + 2]! << 8 | input[at + 3]!) + 1, reset = control >> 5 & 3
    at += 4
    if (reset >= 2) {
      need(1)
      const byte = input[at++]!, pb = Math.floor(byte / 45), lp = Math.floor(byte % 45 / 9), lc = byte % 9
      if (byte >= 225 || lc + lp > 4) bad('unsupported properties')
      properties = { lc, lp, pb }
    }
    if (reset >= 1) { if (!properties) return bad('chunk has no properties'); coder = model(properties.lc, properties.lp) }
    if (!coder || !properties) return bad('chunk continues nothing')
    need(packed)
    unpackChunk(input.subarray(at, at + packed), unpacked, coder, properties, output, dictionaryStart, dictionarySize)
    at += packed
  }
}

function unpackChunk(input: Uint8Array, unpacked: number, m: ReturnType<typeof model>, { lc, lp, pb }: { lc: number, lp: number, pb: number }, output: Output, dictionaryStart: number, dictionarySize: number) {
  const bad = (what: string): never => { throw new Error(`Invalid xz file: ${what}`) }
  if (input.length < 5 || input[0] !== 0) bad('damaged data')
  let range = 0xFFFFFFFF, code = (input[1]! << 24 | input[2]! << 16 | input[3]! << 8 | input[4]!) >>> 0, at = 5
  const normalize = () => {
    if (range >= 0x1000000) return
    if (at >= input.length) bad('cut short')
    range = range << 8 >>> 0; code = (code << 8 | input[at++]!) >>> 0
  }
  const bit = (table: Uint16Array, index: number) => {
    normalize()
    const probability = table[index]!, bound = (range >>> 11) * probability
    if (code < bound) { range = bound; table[index] = probability + (2048 - probability >> 5); return 0 }
    range -= bound; code -= bound; table[index] = probability - (probability >> 5)
    return 1
  }
  const tree = (table: Uint16Array, offset: number, bits: number) => {
    let node = 1
    for (let i = 0; i < bits; i++) node = node << 1 | bit(table, offset + node)
    return node - (1 << bits)
  }
  const reverseTree = (table: Uint16Array, offset: number, bits: number) => {
    let node = 1, value = 0
    for (let i = 0; i < bits; i++) { const next = bit(table, offset + node); node = node << 1 | next; value |= next << i }
    return value
  }
  const direct = (bits: number) => {
    let value = 0
    for (let i = 0; i < bits; i++) {
      normalize()
      range >>>= 1
      const next = code >= range ? 1 : 0
      if (next) code -= range
      value = value * 2 + next
    }
    return value
  }
  const matchLength = (table: ReturnType<typeof lengthModel>, position: number) => bit(table.choice, 0) === 0 ? 2 + tree(table.low, position * 8, 3)
    : bit(table.choice, 1) === 0 ? 10 + tree(table.mid, position * 8, 3) : 18 + tree(table.high, 0, 8)

  const target = output.length + unpacked, reps = m.reps
  while (output.length < target) {
    // Positions count from the start of the dictionary, not of the file.
    const written = output.length - dictionaryStart, position = written & (1 << pb) - 1, state = m.state
    if (bit(m.isMatch, state * 16 + position) === 0) {
      const previous = written ? output.at(1) : 0, base = 0x300 * (((written & (1 << lp) - 1) << lc) + (previous >> 8 - lc))
      let symbol = 1
      if (state >= 7) {
        let match = output.at(reps[0] + 1)
        while (symbol < 0x100) {
          const matchBit = match >> 7 & 1, next = bit(m.literal, base + (1 + matchBit << 8) + symbol)
          match <<= 1; symbol = symbol << 1 | next
          if (matchBit !== next) break
        }
      }
      while (symbol < 0x100) symbol = symbol << 1 | bit(m.literal, base + symbol)
      output.push(symbol & 0xFF)
      m.state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6
      continue
    }
    let length: number
    if (bit(m.isRep, state) === 0) {
      reps[3] = reps[2]; reps[2] = reps[1]; reps[1] = reps[0]
      length = matchLength(m.matchLength, position)
      const slot = tree(m.slot, Math.min(length - 2, 3) * 64, 6)
      if (slot < 4) reps[0] = slot
      else {
        const bits = (slot >> 1) - 1, high = (2 | slot & 1) * 2 ** bits
        reps[0] = high + (slot < 14 ? reverseTree(m.special, high - slot, bits) : direct(bits - 4) * 16 + reverseTree(m.align, 0, 4))
      }
      m.state = state < 7 ? 7 : 10
    }
    else {
      if (bit(m.isRep0, state) === 0) {
        if (bit(m.isRep0Long, state * 16 + position) === 0) {
          if (reps[0] >= written || reps[0] >= dictionarySize) bad('repeats data it does not have')
          m.state = state < 7 ? 9 : 11
          output.push(output.at(reps[0] + 1))
          continue
        }
      }
      else {
        const which = bit(m.isRep1, state) === 0 ? 1 : 2 + bit(m.isRep2, state), distance = reps[which]!
        for (let i = which; i > 0; i--) reps[i] = reps[i - 1]!
        reps[0] = distance
      }
      length = matchLength(m.repeatLength, position)
      m.state = state < 7 ? 8 : 11
    }
    if (reps[0] >= written || reps[0] >= dictionarySize) bad('repeats data it does not have')
    if (output.length + length > target) bad('chunk is longer than declared')
    for (let i = 0; i < length; i++) output.push(output.at(reps[0] + 1))
  }
  normalize()
  if (at !== input.length || code !== 0) bad('chunk does not end cleanly')
}

// Field 6 v1. A face has 36 interior cells, in row order with white as 1.
// Keep the sequence stable. A change to any face requires a new family.
const counts = new Uint8Array(4096)
for (let i = 1; i < counts.length; i++) counts[i] = counts[i >>> 1]! + (i & 1)

function distance(a: number, b: number) {
  // JS bitwise operators truncate to 32 bits. Compare three 12-bit slices.
  return counts[(a ^ b) & 4095]! + counts[((a ^ b) >>> 12) & 4095]!
    + counts[Math.floor(a / 16777216) ^ Math.floor(b / 16777216)]!
}

export function rotateFieldWord(word: string) {
  let rotated = ''
  for (let y = 0; y < 6; y++) for (let x = 5; x >= 0; x--) rotated += word[x * 6 + y]
  return rotated
}

function mixedLines(word: string) {
  for (let i = 0; i < 36; i += 6) {
    const row = word.slice(i, i + 6)
    if (row === '000000' || row === '111111') return false
  }
  return true
}

function generate() {
  let state = 357
  function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  const prior: number[] = [], words: string[] = []
  for (let i = 0; i < 42000; i++) {
    const bits = next() * 16 + (next() >>> 28)
    if (distance(bits, 0) !== 18) continue
    const word = bits.toString(2).padStart(36, '0')
    const right = rotateFieldWord(word)
    if (!mixedLines(word) || !mixedLines(right)) continue
    const back = rotateFieldWord(right)
    const turns = [bits, ...[right, back, rotateFieldWord(back)].map(s => Number.parseInt(s, 2))]
    const mirror = Number.parseInt(word.match(/.{6}/g)!.reverse().join(''), 2)
    // Rotation preserves distance, so compare only the original and its
    // reflection against all orientations already accepted.
    if (turns.slice(1).some(x => distance(bits, x) < 10) || turns.some(x => distance(mirror, x) < 6)
      || prior.some(x => distance(bits, x) < 10 || distance(mirror, x) < 6)) continue
    prior.push(...turns)
    words.push(word)
    if (words.length === 608) return Object.freeze(words)
  }
  throw new Error('Incomplete field marker family')
}

let cached: readonly string[] | undefined
export function fieldMarkerWords() {
  return cached ??= generate()
}

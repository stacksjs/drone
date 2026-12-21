import { countScouting } from './scouting-counts'
import type { predictions, references } from './scouting-input'

// Blind draw v1. Sort neutral ASCII IDs before a partial Fisher-Yates shuffle.
// Neither the survey digest (which binds predictions) nor answers seed the draw.
export function blindDraw(sites: readonly { sample: string }[], seed: string, size: string) {
  if (!/^[1-9]\d{0,9}$/.test(seed) || Number(seed) > 0xffffffff
    || !/^[1-9]\d{0,4}$/.test(size) || Number(size) > sites.length) return null
  const order = sites.map((_, i) => i).sort((a, b) => {
    const x = sites[a]!.sample, y = sites[b]!.sample
    return x < y ? -1 : x > y ? 1 : 0
  })
  let state = Number(seed)
  // Mulberry32 with rejection sampling to avoid modulo bias.
  function draw(limit: number) {
    const ceiling = Math.floor(2 ** 32 / limit) * limit
    while (true) {
      state = (state + 0x6D2B79F5) >>> 0
      let t = Math.imul(state ^ state >>> 15, 1 | state)
      t ^= t + Math.imul(t ^ t >>> 7, 61 | t)
      const value = (t ^ t >>> 14) >>> 0
      if (value < ceiling) return value % limit
    }
  }
  for (let i = 0; i < Number(size); i++) {
    const j = i + draw(order.length - i)
    const tmp = order[i]!
    order[i] = order[j]!
    order[j] = tmp
  }
  return order.slice(0, Number(size))
}

export interface DrawSite {
  sample: string
  prediction: typeof predictions[number]
  finding: typeof references[number]
}

export function scoreDraw(roster: readonly DrawSite[], seed: string, size: string) {
  const order = blindDraw(roster, seed, size)
  if (!order) return null
  const sites = order.map(i => roster[i]!)
  const totals = countScouting(new Map(sites.map(s => [s.sample, s.prediction])),
    new Map(sites.map(s => [s.sample, s.finding])))
  const extra = roster.filter(s => s.finding !== 'unchecked').length - (totals.samples - totals.unchecked)
  return { totals, extra, samples: sites.map(s => s.sample), pending: sites.find(s => s.finding === 'unchecked')?.sample }
}

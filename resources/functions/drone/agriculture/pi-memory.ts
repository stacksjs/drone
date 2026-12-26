import { int, record } from './patrol-input'

function invalid(): never { throw new TypeError('Invalid Pi memory evidence') }

export function memoryReading(input: unknown) {
  const raw = record(input, 'totalKiB availableKiB swapTotalKiB swapFreeKiB cmaTotalKiB cmaFreeKiB')
  const totalKiB = int(raw.totalKiB, 1, Number.MAX_SAFE_INTEGER)
  const swapTotalKiB = int(raw.swapTotalKiB, 0, Number.MAX_SAFE_INTEGER)
  const cmaTotalKiB = raw.cmaTotalKiB === null ? null : int(raw.cmaTotalKiB, 0, totalKiB)
  if (cmaTotalKiB === null && raw.cmaFreeKiB !== null) invalid()
  return {
    totalKiB, availableKiB: int(raw.availableKiB, 0, totalKiB),
    swapTotalKiB, swapFreeKiB: int(raw.swapFreeKiB, 0, swapTotalKiB),
    cmaTotalKiB, cmaFreeKiB: cmaTotalKiB === null ? null : int(raw.cmaFreeKiB, 0, cmaTotalKiB),
  }
}

// Linux exposes system-wide counters. CMA is optional and overlaps other memory.
export function piMemory(source: string) {
  const fields = new Map<string, number>()
  for (const line of source.split('\n')) {
    if (!/^(MemTotal|MemAvailable|SwapTotal|SwapFree|CmaTotal|CmaFree)\b/.test(line)) continue
    const match = /^(\w+):[ \t]+(\d+) kB\r?$/.exec(line)
    if (!match || fields.has(match[1]!)) invalid()
    fields.set(match[1]!, Number(match[2]))
  }
  const cmaTotalKiB = fields.get('CmaTotal') ?? null, cmaFreeKiB = fields.get('CmaFree') ?? null
  // A kernel that reports one CMA counter must report both.
  if ((cmaTotalKiB === null) !== (cmaFreeKiB === null)) invalid()
  // Without a reserved pool the free counter measures nothing in one, and real kernels
  // still report gigabytes there. Record that there is no pool, not a pool of that size.
  const pool = cmaTotalKiB !== null && cmaTotalKiB > 0
  return memoryReading({
    totalKiB: fields.get('MemTotal'), availableKiB: fields.get('MemAvailable'),
    swapTotalKiB: fields.get('SwapTotal'), swapFreeKiB: fields.get('SwapFree'),
    cmaTotalKiB: pool ? cmaTotalKiB : null, cmaFreeKiB: pool ? cmaFreeKiB : null,
  })
}

export type PiMemory = ReturnType<typeof memoryReading>

export function memorySummary(samples: { memory?: PiMemory }[]) {
  const first = samples[0]?.memory
  if (!first) invalid()
  let lowestAvailableKiB = first.availableKiB, lowestAvailableIndex = 0
  let highestSwapUsedKiB = 0, lowestCmaFreeKiB = first.cmaFreeKiB
  for (const [i, sample] of samples.entries()) {
    const m = memoryReading(sample.memory)
    if (m.totalKiB !== first.totalKiB || m.swapTotalKiB !== first.swapTotalKiB || m.cmaTotalKiB !== first.cmaTotalKiB) invalid()
    if (m.availableKiB < lowestAvailableKiB) {
      lowestAvailableKiB = m.availableKiB
      lowestAvailableIndex = i
    }
    highestSwapUsedKiB = Math.max(highestSwapUsedKiB, m.swapTotalKiB - m.swapFreeKiB)
    if (lowestCmaFreeKiB !== null && m.cmaFreeKiB !== null) lowestCmaFreeKiB = Math.min(lowestCmaFreeKiB, m.cmaFreeKiB)
  }
  return { lowestAvailableKiB, lowestAvailableIndex, highestSwapUsedKiB, lowestCmaFreeKiB }
}

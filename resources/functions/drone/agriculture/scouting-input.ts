export const scoutingByteLimit = 262144
export const tasks = ['pest', 'animal-presence', 'fence-damage', 'irrigation-need', 'harvest-ready'] as const
export const sources = ['synthetic', 'benchmark', 'field'] as const
export const predictions = ['flagged', 'clear', 'unknown'] as const
export const references = ['present', 'absent', 'unchecked'] as const

export function invalid(): never { throw new TypeError('Invalid scouting comparison') }
export function label<T extends string>(value: string | undefined, allowed: readonly T[]): T {
  return allowed.find(option => option === value) ?? invalid()
}

export function lines(text: string, limit = scoutingByteLimit) {
  if (typeof text !== 'string' || text.length > limit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (rows.length < 3 || rows.length > 10002) invalid()
  return rows
}

// Restrict both tables to opaque IDs and fixed labels. No location or free text fields.
export function samples<T extends string>(rows: string[], header: string, allowed: readonly T[]) {
  if (rows[1] !== header) invalid()
  const result = new Map<string, T>()
  for (const row of rows.slice(2)) {
    const parts = row.split(',')
    const id = parts[0]
    if (parts.length !== 2 || !id || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || result.has(id)) invalid()
    result.set(id, label(parts[1], allowed))
  }
  return result
}

export const pestChecksLimit = 512 * 1024
export const pestChecksColumns = 'sample,reference,weeds,damage'
export type Reference = typeof references[number]

export function parseChecks(text: string) {
  const rows = lines(text, pestChecksLimit)
  const header = /^(checks-v1|pest-checks-v2),([0-9a-f]{64})$/.exec(rows[0]!)
  if (!header) invalid()
  const surveySha256 = header[2]!
  if (header[1] === 'checks-v1') {
    if (text.length > scoutingByteLimit) invalid()
    return { surveySha256, truth: samples(rows, 'sample,reference', references), context: null }
  }
  if (rows[1] !== pestChecksColumns) invalid()
  const context = new Map<string, { weeds: Reference, damage: Reference }>()
  const truth = new Map<string, Reference>()
  for (const row of rows.slice(2)) {
    const parts = row.split(',')
    const id = parts[0]
    if (parts.length !== 4 || !id || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || truth.has(id)) invalid()
    truth.set(id, label(parts[1], references))
    context.set(id, { weeds: label(parts[2], references), damage: label(parts[3], references) })
  }
  return { surveySha256, truth, context }
}

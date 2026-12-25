/** RFC 4180 CSV serialization with spreadsheet formula-injection neutralization. */
export interface CsvCellOptions {
  /** Neutralize leading spreadsheet formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) on non-numeric strings. Defaults to `true`. */
  neutralizeFormula?: boolean
}

const numericLiteral = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const formulaTrigger = /^[\s\r\n]*[=+\-@\t\r]/

export function csvCell(value: string | number | boolean | null | undefined, options: CsvCellOptions = {}): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  const neutralize = options.neutralizeFormula ?? true
  const safe = neutralize && value.length > 0 && formulaTrigger.test(value) && !numericLiteral.test(value)
    ? `'${value}`
    : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function csvRow(values: readonly (string | number | boolean | null | undefined)[], options: CsvCellOptions = {}): string {
  return values.map(value => csvCell(value, options)).join(',')
}

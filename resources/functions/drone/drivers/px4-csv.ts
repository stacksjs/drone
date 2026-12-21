export const px4CsvLimit = 16 * 1024 * 1024
function invalid(): never { throw new TypeError('Invalid PX4 numeric CSV') }
export function uint(text: string, max = Number.MAX_SAFE_INTEGER) {
  if (!/^(0|[1-9]\d{0,15})$/.test(text) || Number(text) > max) invalid()
  return Number(text)
}

export function numericRows(csv: string, required: string[]) {
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > px4CsvLimit || /[^\x20-\x7e\r\n]/.test(csv)) invalid()
  const [header, ...rows] = csv.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n', 100002)
  const fields = header!.split(',', 129)
  const index = new Map(fields.map((field, i) => [field, i]))
  if (fields.length > 128 || fields.length !== index.size || fields.some(field => !/^[a-z][a-z0-9_]*(\[\d+\])?$/.test(field))
    || required.some(field => !index.has(field)) || !rows.length || rows.length > 100000) invalid()

  function read(line: string) {
    const values = line.split(',', fields.length + 1)
    if (values.length !== fields.length || values.some(value => value.length > 64 || !/^(?:-?(?:inf|(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|nan)$/.test(value))) invalid()
    return (field: string) => values[index.get(field)!]!
  }
  return { rows, read, columnCount: fields.length, has: (field: string) => index.has(field) }
}

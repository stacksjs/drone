// Team labels are local file labels only. Sort before combining so file
// picker order cannot change the exported evidence or its digest.
export function teamWalkFiles(files: File[], pattern: RegExp, byteLimit: number) {
  if (files.length < 2 || files.length > 32 || new Set(files.map(file => file.name)).size !== files.length
    || files.some(file => !pattern.test(file.name))
    || files.reduce((size, file) => size + file.size, 0) > byteLimit)
    throw new TypeError('Invalid team files')
  return files.toSorted((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

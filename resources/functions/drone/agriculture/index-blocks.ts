import { utmRectangle } from '../mapping/utm'
import { escapeXml } from '../shared/browser-files'

interface IndexGrid {
  source: string
  visit: string
  crs: string
  width: number
  height: number
  westM: number
  northM: number
  pitchM: number
  rowPitchM?: number
  change?: { baselineVisit: string, baselineSha256: string, observed: number, mean: number }
  inputSha256: string
}

/** Partition the actual exported Float32 values. Never fill holes or pad edge blocks. */
export function indexBlocks(raw: string, values: Uint8Array, grid: IndexGrid) {
  const { width, height, pitchM, crs, source, visit, inputSha256 } = grid
  const rowPitch = grid.rowPitchM ?? pitchM
  if (!Number.isSafeInteger(width) || width < 1 || width > 16384
    || !Number.isSafeInteger(height) || height < 1 || height > 16384
    || !Number.isFinite(pitchM) || pitchM <= 0
    || !Number.isFinite(rowPitch) || rowPitch <= 0
    || !Number.isFinite(grid.westM) || !Number.isFinite(grid.northM)
    || !(values instanceof Uint8Array)
    || (typeof SharedArrayBuffer !== 'undefined' && values.buffer instanceof SharedArrayBuffer)
    || values.length !== width * height * 4)
    throw new RangeError('Invalid index grid')
  const view = new DataView(values.buffer, values.byteOffset, values.byteLength)
  if (typeof raw !== 'string' || !/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 16384)
    throw new RangeError('Invalid block size')
  const pixels = Number(raw), columns = Math.ceil(width / pixels), rows = Math.ceil(height / pixels)
  if (columns * rows > 10000) throw new RangeError('Too many index blocks')
  const summary = { pixels, rows, columns, complete: 0, partial: 0, missing: 0 }
  const features = []
  let vertices = 0
  for (let y = 0; y < height; y += pixels) {
    const bottom = Math.min(y + pixels, height)
    const northM = grid.northM - y * rowPitch, southM = grid.northM - bottom * rowPitch
    for (let x = 0; x < width; x += pixels) {
      const right = Math.min(x + pixels, width)
      const westM = grid.westM + x * pitchM, eastM = grid.westM + right * pitchM
      const geometry = utmRectangle({
        westMm: westM * 1000, eastMm: eastM * 1000, northMm: northM * 1000, southMm: southM * 1000,
      }, crs)
      vertices += geometry.coordinates[0]!.length
      if (vertices > 262144) throw new RangeError('Index map too large')
      let observed = 0, sum = 0
      for (let j = y; j < bottom; j++) {
        for (let i = x; i < right; i++) {
          const value = view.getFloat32(4 * (j * width + i), true)
          if (!Number.isFinite(value)) continue
          observed++
          sum += value
        }
      }
      const unknown = (right - x) * (bottom - y) - observed
      const status = !observed ? 'missing' : unknown ? 'partial' : 'complete'
      summary[status]++
      features.push({
        type: 'Feature', id: 'block-' + features.length, geometry,
        properties: {
          source, visit, inputSha256, crs, westM, eastM, northM, southM, row: y / pixels, column: x / pixels,
          status, observed, unknown, observedM2: observed * (pitchM * rowPitch), unknownM2: unknown * (pitchM * rowPitch),
          ...(grid.change && { baselineVisit: grid.change.baselineVisit, baselineSha256: grid.change.baselineSha256, metric: 'current-minus-baseline-ndvi' }),
          mean: unknown ? null : sum / observed, agronomicInference: false,
        },
      })
    }
  }
  return { summary, preview: Buffer.from(blockPreview(grid, features, summary)), contents: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features }) + '\n') }
}

interface Block {
  id: string
  properties: {
    row: number, column: number, mean: number | null, status: string, observed: number, unknown: number,
    westM: number, northM: number, eastM: number, southM: number
  }
}

// A self-contained review for offline browsers. Only validated identifiers and numeric values enter the SVG.
function blockPreview(grid: IndexGrid, blocks: Block[], summary: { pixels: number, complete: number, partial: number, missing: number }) {
  const { width, height, pitchM } = grid
  const { change } = grid
  const ratio = (grid.rowPitchM ?? pitchM) / pitchM
  const scale = Math.min(510 / width, 660 / (height * ratio))
  const left = 292 - scale * width / 2, top = 433 - scale * height * ratio / 2
  let range = 0, minMean = Infinity, maxMean = -Infinity, meanCount = 0
  for (const block of blocks) {
    const mean = block.properties.mean
    if (mean === null) continue
    meanCount++
    const abs = Math.abs(mean)
    if (abs > range) range = abs
    if (mean < minMean) minMean = mean
    if (mean > maxMean) maxMean = mean
  }
  const low = change ? -range : minMean, high = change ? range : maxMean
  const palette = ['#813b1e', '#b56830', '#da9e50', '#efce82', '#f3e8b0', '#bcd69c', '#79b983', '#38896a', '#135949']
  const colour = (value: number) => palette[high === low ? 4 : Math.max(0, Math.min(8, Math.round(8 * (value - low) / (high - low))))]
  const text = (x: number, y: number, size: number, value: string, weight = 400) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}">${escapeXml(value)}</text>`
  const visitLabel = (y: number, label: string) => text(32, y, Math.min(14, 630 / label.length), label)
  const context = change
    ? visitLabel(71, 'Earlier / ' + change.baselineVisit) + visitLabel(91, 'Later / ' + grid.visit)
    : text(32, 78, 14, grid.source + ' / ' + grid.visit)
  const cells = blocks.map(block => {
    const p = block.properties
    const x = p.column * summary.pixels, y = p.row * summary.pixels
    const w = Math.min(summary.pixels, width - x), h = Math.min(summary.pixels, height - y)
    const fill = p.mean === null ? p.observed ? 'url(#hatch)' : '#394654' : colour(p.mean)
    const value = p.mean === null ? 'No mean' : (change ? 'Change ' : 'NDVI ') + p.mean.toFixed(4)
    const label = block.id + ' / ' + p.status
    return `<g class="site" tabindex="0" aria-label="${escapeXml(label)}, ${escapeXml(value)}, ${p.unknown} missing pixels">
<rect x="${left + x * scale}" y="${top + y * scale * ratio}" width="${w * scale}" height="${h * scale * ratio}" fill="${fill}"/>
<g class="card"><rect x="590" y="462" width="352" height="214" rx="12" fill="#fff"/>
${text(612, 497, 18, label, 600)}${text(612, 535, 27, value, 700)}
${text(612, 569, 15, p.observed + ' observed / ' + p.unknown + ' missing pixels')}
${text(612, 609, 15, 'Easting ' + p.westM.toFixed(3) + ' to ' + p.eastM.toFixed(3))}
${text(612, 638, 15, 'Northing ' + p.southM.toFixed(3) + ' to ' + p.northM.toFixed(3))}</g></g>`
  })
  const legend = low < high
    ? palette.map((fill, i) => `<rect x="${602 + 36 * i}" y="309" width="36" height="18" fill="${fill}"/>`).join('')
      + text(602, 351, 15, low.toFixed(4)) + text(865, 351, 15, high.toFixed(4))
    : text(602, 331, 17, meanCount ? 'All complete blocks ' + low.toFixed(4) : 'No complete blocks')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 810" font-family="system-ui,sans-serif" fill="#132e2a">
<title>${escapeXml(change ? 'NDVI change, ' + grid.visit + ' minus ' + change.baselineVisit : 'NDVI scouting blocks')}, north up</title>
<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#edf3fa"/><path d="M0 6L6 0" stroke="#435777" stroke-width="2"/></pattern></defs>
<style>.site>rect{stroke:#fff;stroke-width:.45}.card{display:none;pointer-events:none}.site:hover .card,.site:focus .card,.site:focus-visible .card{display:block}.site:hover>rect{stroke:#182335;stroke-width:2}.site:focus-visible>rect{stroke:#facc15;stroke-width:3}.site:focus-visible{outline:2px solid #065f46;outline-offset:1px}.site:focus:not(:focus-visible){outline:none}.sites:has(.site:hover) .site:not(:hover) .card{display:none}</style>
<rect width="960" height="810" fill="#f3f5ee"/>
${text(32, 49, 29, change ? 'NDVI change' : 'Scouting blocks', 700)}${context}
${text(602, 49, 16, grid.crs + ' · metres · north up', 600)}
${change ? text(602, 78, 15, grid.source + ' / later minus earlier') : ''}
${text(602, 139, 30, summary.complete + ' of ' + blocks.length, 700)}
${text(602, 168, 17, 'blocks with complete coverage')}
${text(602, 206, 15, grid.rowPitchM ? summary.pixels + ' pixels per block side' : 'Grid spacing ' + Number((summary.pixels * pitchM).toFixed(6)) + ' m')}
${text(602, 235, 15, 'Edge blocks end at the image boundary.')}
${text(602, 291, 17, change ? 'Mean change / zero at centre' : 'Mean NDVI within this image', 600)}${legend}
<rect x="602" y="369" width="19" height="19" fill="url(#hatch)"/>${text(635, 385, 16, summary.partial + ' partial')}
<rect x="602" y="402" width="19" height="19" fill="#394654"/>${text(635, 418, 16, summary.missing + ' missing')}
<rect x="590" y="462" width="352" height="214" rx="12" fill="#fff"/>
${change ? text(612, 504, 16, 'Paired pixels only / mean ' + change.mean.toFixed(4), 600) : ''}
${text(612, 530, 18, 'Inspect a block', 600)}${text(612, 570, 15, 'Hover or use Tab to see its bounds,')}
${text(612, 596, 15, 'coverage and mean where available.')}
${change ? text(602, 260, 15, change.observed + ' of ' + width * height + ' pixels paired') : ''}
${text(602, 726, 15, change ? 'Brown falls. Green rises. Grey lacks data.' : 'The image can include soil and paths.')}
${text(602, 752, 15, 'Check field conditions before acting.')}
<g class="sites">${cells.join('')}</g></svg>\n`
}

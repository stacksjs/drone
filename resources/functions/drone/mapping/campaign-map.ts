import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createImageData, encode } from 'ts-images'
import { createCalibratedCamera } from '../camera/calibrated'
import { nearestView } from './nearest-view'
import { surveyCoordinate } from './field'
import { surveyGrid } from './quality'
import type { SurveyConfig, SurveyRun } from './types'

interface Source {
  distanceM: number
  filename: string
  flight: number
  x: number
  y: number
}

// Called on validated simulator collections in campaign order. Retain the
// winning pixel and its address, never the previous flight's image buffers.
export function campaignMap(config: SurveyConfig) {
  const { grid, stepN, stepE, centres } = surveyGrid(config)
  const { terrain, calibration, heldOut } = config
  const { width, height } = calibration.output
  const camera = createCalibratedCamera(calibration, heldOut)
  const image = createImageData(grid, grid, { hasAlpha: true, bitDepth: 8 })
  const cells = centres.map(cell => ({ ...cell, count: 0, source: null as Source | null }))
  let flights = 0
  function add(run: SurveyRun) {
    const flight = run.plan.sortie?.number
    if (flight !== flights + 1) throw new TypeError('Campaign map requires consecutive sorties')
    flights++
    const views = run.captures.map(capture => ({ ...capture.pose, capture }))
    for (const [index, cell] of cells.entries()) {
      if (!cell.included) continue
      const [n, e] = cell.point
      const down = terrain.downAtOriginM + terrain.gradient[0] * n + terrain.gradient[1] * e
      const { count, selected } = nearestView(camera, views, [n, e, down], width, height)
      cell.count += count
      if (!selected || (cell.source && cell.source.distanceM <= selected.distanceM)) continue
      const { view: { capture }, pixel: [x, y], distanceM } = selected
      const offset = (y * width + x) * 4
      image.data.set(capture.rgba.subarray(offset, offset + 4), index * 4)
      cell.source = { filename: capture.filename, flight, x, y, distanceM }
    }
  }

  function summary() {
    let mapped = 0, missing = 0, single = 0
    for (const cell of cells) {
      if (!cell.included) continue
      if (!cell.source) missing++
      else {
        mapped++
        if (cell.count === 1) single++
      }
    }
    return {
      frame: 'LOCAL_NED', projection: 'estimated-midpoint-on-declared-plane', northUp: true,
      rows: grid, columns: grid, stepN, stepE, mapped, missing, single, multiple: mapped - single,
      excluded: cells.length - mapped - missing,
    }
  }

  function preview() {
    return encode(image, 'png')
  }

  async function exportMap(complete: boolean) {
    const png = await preview()
    const [north, west] = centres[0]!.point
    const world = [stepE, 0, 0, -stepN, west, north].join('\n') + '\n'
    const csv = ['row,column,northM,eastM,projectionCount,status,flight,filename,pixelX,pixelY']
    const links = []
    const gaps = []
    const focusable = new Set<string>()
    const counts = summary()
    const { mapped, missing, single } = counts
    for (const { row, column, point, included, count, source } of cells) {
      const status = !included ? 'excluded' : !source ? 'missing' : count === 1 ? 'single' : 'multiple'
      csv.push([row, column, ...point, count, status, source?.flight, source?.filename, source?.x, source?.y].join(','))
      if (!included) continue
      if (count < 2) {
        gaps.push({
          type: 'Feature',
          properties: {
            evidence: 'simulated-projections', flightsCompleted: complete, row, column, status, views: count,
            flight: source?.flight ?? null, photo: source?.filename ?? null,
          },
          geometry: { type: 'Point', coordinates: surveyCoordinate(point[0], point[1], config.origin) },
        })
      }
      const rect = `x="${column}" y="${row}" width="1" height="1"`
      if (!source) {
        links.push(`<rect ${rect} fill="#dc672d"><title>No view at row ${row}, column ${column}</title></rect>`)
        continue
      }
      const { filename, x, y, flight } = source
      if (!/^[a-z][a-z0-9-]{0,63}\.png$/.test(filename)) throw new TypeError('Invalid map photo reference')
      const fill = count === 1 ? '#ffe35a' : 'transparent'
      links.push(`<a href="images/${filename}" tabindex="${focusable.has(filename) ? -1 : 0}"><title>Row ${row}, column ${column} · ${count} ${count === 1 ? 'view' : 'views'} · Flight ${flight} · ${filename} (${x}, ${y})</title><rect ${rect} fill="${fill}"/></a>`)
      focusable.add(filename)
    }
    const w = 720 * stepE / Math.max(stepE, stepN), h = 720 * stepN / Math.max(stepE, stepN)
    const extent = (step: number) => Number((grid * step).toPrecision(4))
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 ${h + 334}" font-family="system-ui,sans-serif" fill="#163a31">
<title>Synthetic survey photo map</title>
<rect width="100%" height="100%" fill="#fafaf6"/>
<text x="40" y="44" font-size="22" font-weight="bold">SIMULATION · ${complete ? 'FLIGHTS COMPLETED' : 'INCOMPLETE FLIGHTS'} · NORTH UP</text>
<text x="40" y="104" font-size="46" font-weight="bold">Photo coverage</text>
<text x="40" y="153" font-size="26">${mapped} mapped · ${single} with one view in yellow</text>
<text x="40" y="190" font-size="26">${missing} missing in orange · ${counts.excluded} excluded in gray</text>
<svg x="${(800 - w) / 2}" y="215" width="${w}" height="${h}" viewBox="0 0 ${grid} ${grid}" preserveAspectRatio="none">
<rect width="${grid}" height="${grid}" fill="#d9dedb"/>
<image href="data:image/png;base64,${Buffer.from(png).toString('base64')}" width="${grid}" height="${grid}" style="image-rendering:pixelated"/>
${links.join('\n')}
</svg>
<text x="40" y="${h + 260}" font-size="26">Select a mapped cell to open its source photo.</text>
<text x="40" y="${h + 302}" font-size="22">${extent(stepE)} m wide × ${extent(stepN)} m tall · Estimated positions on a plane</text>
</svg>\n`
    const entries = [
      { path: 'map.png', contents: png }, { path: 'map.pgw', contents: world },
      { path: 'map.csv', contents: csv.join('\n') + '\n' }, { path: 'map.svg', contents: svg },
      { path: 'map-gaps.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: gaps }) + '\n' },
    ]
    const files = entries.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
    return { entries, report: { ...counts, files } }
  }
  // Same north-up row order as the PNG. Excluded cells have no observation count.
  function projectionCounts() {
    return cells.map(cell => cell.included ? cell.count : null)
  }
  return { add, summary, preview, projectionCounts, exportMap }
}

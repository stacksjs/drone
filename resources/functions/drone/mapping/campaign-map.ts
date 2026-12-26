import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createImageData, encode } from 'ts-images'
import { createCalibratedCamera } from '../camera/calibrated'
import { csvRow } from '../shared/csv'
import { nearestView } from './nearest-view'
import { surveyCoordinate } from './field'
import { surveyEdges } from './edge-samples'
import { surveyGrid } from './survey-grid'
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
  const perimeter = surveyEdges(config)
  const edges = perimeter.samples.map(sample => ({ ...sample, count: 0, source: null as Source | null }))
  let flights = 0
  function add(run: SurveyRun) {
    const flight = run.plan.sortie?.number
    if (flight !== flights + 1) throw new TypeError('Campaign map requires consecutive sorties')
    flights++
    const views = run.captures.map(capture => ({ ...capture.pose, capture }))
    const project = (cell: typeof cells[number] | typeof edges[number], index?: number) => {
      const [n, e] = cell.point
      const down = terrain.downAtOriginM + terrain.gradient[0] * n + terrain.gradient[1] * e
      const { count, selected } = nearestView(camera, views, [n, e, down], width, height)
      cell.count += count
      if (!selected || (cell.source && cell.source.distanceM <= selected.distanceM)) return
      const { view: { capture }, pixel: [x, y], distanceM } = selected
      const offset = (y * width + x) * 4
      if (index !== undefined) image.data.set(capture.rgba.subarray(offset, offset + 4), index * 4)
      cell.source = { filename: capture.filename, flight, x, y, distanceM }
    }
    for (const [index, cell] of cells.entries()) if (cell.included) project(cell, index)
    for (const edge of edges) project(edge)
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
    const edge = { samples: edges.length, missing: 0, single: 0, multiple: 0, maxSpacingM: perimeter.maxSpacingM }
    for (const { count } of edges) {
      if (!count) edge.missing++
      else if (count === 1) edge.single++
      else edge.multiple++
    }
    return {
      frame: 'LOCAL_NED', projection: 'estimated-midpoint-on-declared-plane', northUp: true,
      rows: grid, columns: grid, stepN, stepE, mapped, missing, single, multiple: mapped - single,
      excluded: cells.length - mapped - missing, edge,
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
      csv.push(csvRow([row, column, ...point, count, status, source?.flight, source?.filename, source?.x, source?.y]))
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
    const markers: string[] = []
    const boundary = edges.map(({ ring, segment, step, point, count, source }) => {
      const [n, e] = point
      const status = !count ? 'missing' : count === 1 ? 'single' : 'multiple'
      if (count < 2) {
        const x = (800 - w) / 2 + ((e - west) / stepE + .5) * w / grid
        const y = 215 + ((north - n) / stepN + .5) * h / grid
        markers.push(`<circle cx="${x}" cy="${y}" r="4" stroke="#163a31" fill="${count ? '#ffe35a' : '#dc672d'}"/>`)
      }
      return {
        type: 'Feature',
        properties: {
          evidence: 'simulated-projections', flightsCompleted: complete, ring, segment, step,
          northM: n, eastM: e, status, views: count, flight: source?.flight ?? null,
          photo: source?.filename ?? null, pixelX: source?.x ?? null, pixelY: source?.y ?? null,
        },
        geometry: { type: 'Point', coordinates: surveyCoordinate(n, e, config.origin) },
      }
    })
    const extent = (step: number) => Number((grid * step).toPrecision(4))
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 ${h + 384}" font-family="system-ui,sans-serif" fill="#163a31">
<title>Synthetic survey photo map</title>
<rect width="100%" height="100%" fill="#fafaf6"/>
<text x="40" y="44" font-size="22" font-weight="bold">SIMULATION · ${complete ? 'FLIGHTS COMPLETED' : 'INCOMPLETE FLIGHTS'} · NORTH UP</text>
<text x="40" y="104" font-size="46" font-weight="bold">Photo coverage</text>
<text x="40" y="153" font-size="26">${mapped} mapped · ${single} with one view in yellow</text>
<text x="40" y="190" font-size="26">${missing} missing in orange · ${counts.excluded} excluded in gray</text>
<svg x="${(800 - w) / 2}" y="215" width="${w}" height="${h}" viewBox="0 0 ${grid} ${grid}" preserveAspectRatio="none">
<rect width="${grid}" height="${grid}" fill="#d9dedb"/>
<image href="data:image/png;base64,${Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString('base64')}" width="${grid}" height="${grid}" style="image-rendering:pixelated"/>
${links.join('\n')}
</svg>
<g pointer-events="none">${markers.join('\n')}</g>
<text id="edge-summary" x="40" y="${h + 260}" font-size="23">Edge dots · ${counts.edge.missing} missing · ${counts.edge.single} single · ${counts.edge.samples} checked</text>
<text x="40" y="${h + 306}" font-size="26">Select a mapped cell to open its source photo.</text>
<text x="40" y="${h + 348}" font-size="22">${extent(stepE)} m wide × ${extent(stepN)} m tall · Estimated positions on a plane</text>
</svg>\n`
    const entries = [
      { path: 'map.png', contents: png }, { path: 'map.pgw', contents: world },
      { path: 'map.csv', contents: csv.join('\n') + '\n' }, { path: 'map.svg', contents: svg },
      { path: 'map-gaps.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: gaps }) + '\n' },
      { path: 'map-edges.geojson', contents: JSON.stringify({ type: 'FeatureCollection', features: boundary }) + '\n' },
    ]
    const files = entries.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
    return { entries, report: { ...counts, files } }
  }
  // Same north-up row order as the PNG. Excluded cells have no observation count.
  function projectionCounts() {
    return cells.map(cell => cell.included ? cell.count : null)
  }
  function edgeProjectionCounts() {
    return edges.map(({ ring, segment, step, count }) => ({ ring, segment, step, count }))
  }
  return { add, summary, preview, projectionCounts, edgeProjectionCounts, exportMap }
}

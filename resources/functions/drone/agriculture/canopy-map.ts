import type { analyzeCanopy } from './canopy'
import { canopyCompact } from './canopy'
import { escapeXml } from '../shared/browser-files'

/** Render one registered tile without embedding site names, coordinates or source paths. */
export function canopyMap(report: ReturnType<typeof analyzeCanopy>) {
  if (!report.supported) throw new RangeError('No canopy observation')
  const { width, height, cellSizeM } = report.visit.grid
  const palette = [
    ['#b94425', 'Warm'],
    ['#14688d', 'Cool'],
    ['#cbe3c6', 'Between thresholds'],
    ['#f6cb75', 'Uncertain'],
    ['#d8dcde', 'No canopy reading'],
  ] as const
  const scale = Math.min(638 / width, 430 / height)
  const left = 46 + (638 - width * scale) / 2, top = 142 + (430 - height * scale) / 2
  const paths = palette.map(() => [] as string[])
  const annotations: string[] = []
  const peaks = new Set(report.inspectionPoints.map(point => point.peakIndex))
  const text = (x: number, y: number, value: string, size = 16, color = '#193b39', middle = false) =>
    `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${middle ? 'middle' : 'start'}" fill="${color}">${escapeXml(value)}</text>`
  const compact = canopyCompact(report)
  const totalCells = compact ? compact.label.length : report.cells.length
  const categoryAt = (index: number) => {
    if (compact) {
      const code = compact.label[index]!
      return code === 0 ? 4 : code - 1
    }
    const cell = report.cells[index]
    return !cell ? 4 : cell.label === 'warm' ? 0 : cell.label === 'cool' ? 1 : cell.label === 'between' ? 2 : 3
  }
  for (let y = 0; y < height; y++) {
    if (scale < 18) {
      let x = 0
      while (x < width) {
        const category = categoryAt(y * width + x)
        let run = 1
        while (x + run < width && categoryAt(y * width + x + run) === category) run++
        paths[category]!.push(`M${x} ${y}h${run}v1h-${run}z`)
        x += run
      }
      continue
    }
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const category = categoryAt(i)
      paths[category]!.push(`M${x} ${y}h1v1h-1z`)
      const cx = left + (x + 0.5) * scale, cy = top + (y + 0.5) * scale
      if (peaks.has(i)) annotations.push(`<circle cx="${cx}" cy="${cy}" r="${scale * 0.41}" fill="none" stroke="white" stroke-width="2"/>`)
      if (scale >= 60) {
        const label = compact ? (compact.label[i] ? compact.cwsi[i]!.toFixed(2) : 'NA') : (report.cells[i] ? report.cells[i]!.cwsi.toFixed(2) : 'NA')
        if (label.length <= 6) annotations.push(text(cx, cy + 6, label, Math.min(20, scale / 5), category < 2 ? '#ffffff' : '#193b39', true))
      }
    }
  }
  const previous = report.repeat
  const compare = previous ? previous.comparable + ' paired cells' : 'Single visit'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="680" viewBox="0 0 1000 680" font-family="system-ui,sans-serif">
<title>Canopy review for ground inspection, north up</title>
<rect width="1000" height="680" fill="#fbfaf6"/>
${text(46, 46, report.visit.evidence === 'synthetic' ? 'SYNTHETIC EXAMPLE' : 'OPERATOR DATA / UNVERIFIED', 14)}
${text(46, 87, 'Canopy inspection map', 33)}
${text(46, 117, 'North up  /  East right  /  ' + Number(cellSizeM.toPrecision(5)) + ' m cells')}
<g transform="translate(${left} ${top}) scale(${scale})" shape-rendering="crispEdges">
${palette.map(([color], i) => paths[i]!.length ? `<path d="${paths[i]!.join('')}" fill="${color}" stroke="#fbfaf6" stroke-width="${scale >= 18 ? 1 / scale : 0}"/>` : '').join('')}
</g>
${annotations.join('')}
${text(726, 158, 'Crop water stress index', 20)}
${palette.map(([color, label], i) => `<rect x="726" y="${190 + i * 43}" width="22" height="22" fill="${color}"/>` + text(760, 207 + i * 43, label)).join('')}
${text(726, 451, report.supported + ' of ' + totalCells + ' cells measured')}
${text(726, 483, compare)}
${text(726, 515, report.inspectionPoints.length + ' patches to inspect')}
${scale >= 18 ? text(726, 547, 'Rings mark inspection points', 15) : ''}
${report.outsideReferences ? text(46, 599, report.outsideReferences + ' readings outside the wet and dry references. Check the reference measurements.', 15, '#953422') : ''}
${text(46, 634, 'Check the crop, soil moisture and irrigation equipment in the field. Temperature alone cannot confirm water need.')}
</svg>\n`
}

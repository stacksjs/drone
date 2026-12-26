import { realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { pestHash } from '../agriculture/pests'
import { escapeXml } from '../shared/browser-files'
import { csvRow } from '../shared/csv'
import { traceRgbCell } from './registered-rgb'

export async function writeCellTrace(maps: string, digest: string, sample: string, destination: string) {
  const root = await realpath(maps), parent = await realpath(dirname(resolve(destination)))
  if (parent === root || parent.startsWith(root + '/')) throw new TypeError('Keep the survey unchanged')
  const { receipt, eastM, northM, side, threshold, inspections, images } = await traceRgbCell(maps, digest, sample)
  const csv = ['visit,column,row,views,state,lossWithheld,captureId,pixelX,pixelY,red,green,blue']
  const panels = []
  const frames = []
  const visits = []
  for (const [index, visit] of inspections.entries()) {
    const { visitId, green, withheld, partialGain, lossMayBeHidden, commonGainPossible, varyingGainOnly, surroundingMeanDn, weightedMeanDn, fineMeanDn, staggeredMeanDn, points } = visit
    const role = index === 0 ? 'Baseline' : 'Latest'
    const tiles = []
    const linked = new Set<string>()
    let missing = 0, repeated = 0, clipped = 0
    for (const [i, point] of points.entries()) {
      const { column, row, views, photo, rgb, state } = point
      if (state === 'missing') missing++
      if (state === 'repeated') repeated++
      if (state === 'clipped') clipped++
      csv.push(csvRow([visitId, column, row, views, state, withheld, photo?.captureId, photo?.x, photo?.y, ...(rgb ?? ['', '', ''])]))
      const fill = rgb ? 'rgb(' + rgb.join(',') + ')' : '#dddcd7'
      const address = photo ? ' · ' + photo.captureId + ' (' + photo.x + ', ' + photo.y + ')' : ''
      const title = 'Map (' + column + ', ' + row + ') · ' + state + address
      const stroke = state === 'repeated' || state === 'clipped' ? '#f6ba35' : '#ffffff'
      const tile = `<rect x="${i % side}" y="${Math.floor(i / side)}" width="1" height="1" fill="${fill}" stroke="${stroke}" stroke-width=".04"><title>${escapeXml(title)}</title></rect>`
      if (photo) {
        tiles.push(`<a href="images/${escapeXml(photo.captureId)}.png" tabindex="${linked.has(photo.captureId) ? -1 : 0}">${tile}</a>`)
        linked.add(photo.captureId)
      }
      else tiles.push(tile)
    }
    frames.push(...visit.frames)
    visits.push({ visitId, green, withheld, ...(partialGain && { partialGain }), ...(lossMayBeHidden && { lossMayBeHidden }), commonGainPossible, varyingGainOnly, surroundingMeanDn, weightedMeanDn, fineMeanDn, staggeredMeanDn, missing, repeated, clipped, photos: linked.size })
    const label = commonGainPossible ? 'Brightness change fits' : varyingGainOnly ? 'Uneven light fits' : partialGain ? 'Light may explain loss' : lossMayBeHidden ? 'Loss may be hidden' : withheld ? 'Loss lacks color support' : green === null ? 'Unknown cover' : green + ' of ' + side ** 2 + ' green'
    const mean = surroundingMeanDn === null ? 'unavailable' : surroundingMeanDn.toFixed(2)
    const staggered = staggeredMeanDn === null ? 'unavailable' : staggeredMeanDn.toFixed(2)
    const fine = fineMeanDn === null ? 'unavailable' : fineMeanDn.toFixed(2)
    const weighted = weightedMeanDn === null ? 'unavailable' : weightedMeanDn.toFixed(2)
    panels.push(`<g transform="translate(${32 + 426 * index} 0)">
<text y="137" font-size="22" font-weight="bold">${escapeXml(role)} · ${escapeXml(label)}</text>
<svg y="158" width="390" height="390" viewBox="0 0 ${side} ${side}">${tiles.join('')}</svg>
<text y="574" font-size="18">${missing} missing · ${repeated} repeated · ${clipped} clipped</text>
<text y="600" font-size="18">Nearby excess green · ${escapeXml(mean)}</text>
<text y="626" font-size="18">Weighted excess green · ${escapeXml(weighted)}</text>
<text y="652" font-size="18">Fine grid excess green · ${escapeXml(fine)}</text>
<text y="678" font-size="18">Staggered excess green · ${escapeXml(staggered)}</text>
</g>`)
  }
  const available = visits.every(v => v.green !== null)
  const partial = visits[1]?.partialGain
  const note = partial ? `Light fits ${partial.ambiguousLosses} losses. Net loss left · ${partial.remainingNetLoss}. Required · ${partial.requiredLoss}.`
    : 'Changing light can mimic loss. Check all four green measures.'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 880 816" font-family="system-ui,sans-serif" fill="#18342c">
<title>Scouting sample ${escapeXml(sample)}</title>
<rect width="880" height="816" fill="#f7f7ef"/>
<text x="32" y="46" font-size="20" font-weight="bold">${escapeXml(receipt.source.toUpperCase())} · PRIVATE PHOTO REVIEW · NORTH UP</text>
<text x="32" y="90" font-size="33" font-weight="bold">${escapeXml(sample)} · ${available ? 'Review both visits' : 'Check on the ground'}</text>
${panels.join('\n')}
<text x="32" y="708" font-size="19">${escapeXml(note)}</text>
<text x="32" y="742" font-size="19">Select a color for its photo. Gold marks repeats or clipping. Green can include weeds.</text>
<text x="32" y="781" font-size="18">Observed samples only. No pest diagnosis, treatment or field accuracy verified.</text>
</svg>\n`
  const samples = csv.join('\n') + '\n'
  const report = {
    profile: 'registered-cell-v1', sample, source: receipt.source, registrationSha256: digest,
    crs: receipt.crs, eastM, northM, samplesPerSide: side, excessGreenDn: threshold,
    surveyVisits: receipt.visits, visits, physicalAccuracyVerified: false, treatmentAuthorized: false,
    partial: !available || Boolean(receipt.unknownPixels || receipt.reusedPixelCells || receipt.unsupportedLossCells),
  }
  const manifest = JSON.stringify({ ...report, receipt, frames, samplesSha256: pestHash(samples), previewSha256: pestHash(svg) }) + '\n'
  await writeCompletedArtifact(destination, [...images, { path: 'samples.csv', contents: samples }, { path: 'cell.svg', contents: svg }], manifest, { owned: true })
  return { ...report, manifestSha256: pestHash(manifest) }
}

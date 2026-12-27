import { realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { pestHash } from '../agriculture/pests'
import { escapeXml } from '../shared/browser-files'
import { traceRgbPixel } from './registered-rgb'

function panel(left: number, bytes: Uint8Array, width: number, height: number, column: number, row: number) {
  const scale = Math.min(440 / width, 340 / height)
  const w = width * scale, h = height * scale
  const x = left + (440 - w) / 2, y = 168 + (340 - h) / 2
  return `<image x="${x}" y="${y}" width="${w}" height="${h}" image-rendering="pixelated" href="data:image/png;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}"/>
  <g transform="translate(${x + (column + 0.5) * scale} ${y + (row + 0.5) * scale})" fill="none">
    <circle r="10" stroke="#132321" stroke-width="5"/><circle r="10" stroke="#fff763" stroke-width="2"/>
  </g>`
}

export async function writePixelTrace(maps: string, digest: string, visit: string, column: number, row: number, destination: string) {
  const root = await realpath(maps), parent = await realpath(dirname(resolve(destination)))
  if (parent === root || parent.startsWith(root + '/')) throw new TypeError('Keep the survey unchanged')
  const { receipt, point, png, original } = await traceRgbPixel(maps, digest, visit, column, row)
  const { photo } = point
  const status = photo ? 'observed' : 'unknown'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="620" viewBox="0 0 960 620" font-family="sans-serif" fill="#18342c">
  <title>Pixel trace for ${escapeXml(point.sample)} (${escapeXml(visit)}), column ${column}, row ${row}</title>
  <rect width="960" height="620" fill="#f7f7ef"/>
  <text x="28" y="36" font-size="16">${escapeXml(receipt.source.toUpperCase())} / ${escapeXml(visit)}</text>
  <text x="28" y="81" font-size="30" font-weight="bold">${escapeXml(point.sample)} · ${point.views} ${point.views === 1 ? 'photo covers' : 'photos cover'} this pixel</text>
  <text x="28" y="142" font-size="19">North-up map · column ${column}, row ${row}</text>
  <text x="492" y="142" font-size="19">${photo ? 'Source photo · column ' + photo.column + ', row ' + photo.row : 'No photo covers this pixel'}</text>
  ${panel(28, png, receipt.width, receipt.height, column, row)}
  ${photo && original ? panel(492, original, photo.width, photo.height, photo.column, photo.row) : ''}
  <text x="28" y="550" font-size="16">${escapeXml(point.reusedSourcePixel ? 'Repeated source pixel in this cell. Check on the ground.' : point.unsupportedLoss ? 'Insufficient colour evidence for loss. Check on the ground.' : photo ? photo.captureId : 'Unknown coverage. Check this location on the ground.')}</text>
  <text x="28" y="588" font-size="15">${escapeXml(receipt.crs)} · E ${point.eastM.toFixed(3)} m · N ${point.northM.toFixed(3)} m · Physical accuracy unverified</text>
</svg>\n`
  const report = { profile: 'registered-pixel-v1', status, receipt, point, previewSha256: pestHash(svg) }
  const manifest = JSON.stringify(report) + '\n'
  await writeCompletedArtifact(destination, [{ path: 'trace.svg', contents: svg }], manifest, { owned: true })
  return { ...report, manifestSha256: pestHash(manifest) }
}

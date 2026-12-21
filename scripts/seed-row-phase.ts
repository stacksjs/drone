import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import template from '../tests/fixtures/agriculture/unchanged-stripes/campaign.json'
import base from '../tests/fixtures/agriculture/unchanged-stripes/route.json'

// Integrate the unchanged northern rows over each square sensor footprint.
// The two pixel pitches have different relationships to the 500 mm grid.
// The separate southern rectangle loses two columns, then four.
async function photograph(origin: number, day: number, pixel: 50 | 125) {
  const size = 41000 / pixel
  const width = pixel === 50 ? 110 : 100, inset = pixel === 50 ? 285 : 80
  const image = createImageData(size, size, { hasAlpha: true, bitDepth: 8 })
  function rows(x: number) {
    const distance = Math.max(0, Math.min(15000, x - 10000))
    const n = Math.floor(distance / 500)
    return n * width + Math.max(0, Math.min(width, distance - n * 500 - inset))
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const east = x * pixel + origin, south = y * pixel - 500
    let cover = 0
    if (south >= 10000 && south < 20000) cover = rows(east + pixel) - rows(east)
    if (south >= 25000 && south < 35000) {
      const overlap = (radius: number) => Math.max(0, Math.min(20000 + radius, east + pixel) - Math.max(20000 - radius, east))
      cover = overlap(10000) - overlap(day * 5000)
    }
    image.data.set([100, 100 + Math.round(85 * cover / pixel), 100, 255], 4 * (y * size + x))
  }
  return encode(image, 'png')
}

export async function rowPhaseInputs(root: string, pixel: 50 | 125 = 125) {
  const route = { ...base, cellMm: 5000, samplesPerSide: 10, repeatChecks: { ...base.repeatChecks, maxDistanceMm: 25000 } }
  // Scale the original 1.2 m fixture to 40 m. Keep the four controls
  // 200 mm outside the field and within both sensor footprints.
  const scale = (mm: number) => Math.max(-200, Math.min(40200, Math.round(mm * 100 / 3)))
  const campaign = structuredClone(template)
  campaign.profile = 'plane-registration-v2'
  campaign.routeSha256 = pestHash(JSON.stringify(route))
  campaign.calibrationId = 'box-' + pixel
  for (const visit of campaign.visits) {
    const shift = pixel === 50 ? [45.3, 15.3] : [25.3, 120.3]
    const origin = shift[visit.sequence ? 1 : 0]! - 500
    const png = await photograph(origin, visit.sequence, pixel)
    const image = visit.images[0]!
    for (const point of [...image.registration.control, ...image.registration.checks]) {
      const east = scale(point.eastMm - route.westMm)
      const south = scale(route.northMm - point.northMm)
      point.eastMm = route.westMm + east
      point.northMm = route.northMm - south
      point.x = (east - origin) / pixel
      point.y = (south + 500) / pixel
    }
    visit.triggers[0]!.imageSha256 = pestHash(png)
    writeFileSync(join(root, image.captureId + '.png'), png)
  }
  const plan = join(root, 'route.json'), input = join(root, 'campaign.json')
  writeFileSync(plan, JSON.stringify(route))
  writeFileSync(input, JSON.stringify(campaign))
  return { plan, input }
}

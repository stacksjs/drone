import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import template from '../tests/fixtures/agriculture/unchanged-stripes/campaign.json'
import base from '../tests/fixtures/agriculture/unchanged-stripes/route.json'

// Integrate green area over each 125 mm square sensor footprint. The
// northern rectangle contains unchanged 100 mm rows every 500 mm.
// The separate southern rectangle loses two columns, then four.
async function photograph(origin: number, day: number) {
  const image = createImageData(328, 328, { hasAlpha: true, bitDepth: 8 })
  function rows(x: number) {
    const distance = Math.max(0, Math.min(15000, x - 10000))
    const n = Math.floor(distance / 500)
    return n * 100 + Math.max(0, Math.min(100, distance - n * 500 - 80))
  }
  for (let y = 0; y < 328; y++) for (let x = 0; x < 328; x++) {
    const east = x * 125 + origin, south = y * 125 - 500
    let cover = 0
    if (south >= 10000 && south < 20000) cover = rows(east + 125) - rows(east)
    if (south >= 25000 && south < 35000) {
      const overlap = (radius: number) => Math.max(0, Math.min(20000 + radius, east + 125) - Math.max(20000 - radius, east))
      cover = overlap(10000) - overlap(day * 5000)
    }
    image.data.set([100, 100 + Math.round(85 * cover / 125), 100, 255], 4 * (y * 328 + x))
  }
  return encode(image, 'png')
}

export async function rowPhaseInputs(root: string) {
  const route = { ...base, cellMm: 5000, samplesPerSide: 10, repeatChecks: { ...base.repeatChecks, maxDistanceMm: 25000 } }
  // Scale the original 1.2 m fixture to 40 m. Keep the four controls
  // 200 mm outside the field and within both sensor footprints.
  const scale = (mm: number) => Math.max(-200, Math.min(40200, Math.round(mm * 100 / 3)))
  const campaign = structuredClone(template)
  campaign.profile = 'plane-registration-v2'
  campaign.routeSha256 = pestHash(JSON.stringify(route))
  campaign.calibrationId = 'box-125'
  for (const visit of campaign.visits) {
    const origin = (visit.sequence ? 120.3 : 25.3) - 500
    const png = await photograph(origin, visit.sequence)
    const image = visit.images[0]!
    for (const point of [...image.registration.control, ...image.registration.checks]) {
      const east = scale(point.eastMm - route.westMm)
      const south = scale(route.northMm - point.northMm)
      point.eastMm = route.westMm + east
      point.northMm = route.northMm - south
      point.x = (east - origin) / 125
      point.y = (south + 500) / 125
    }
    visit.triggers[0]!.imageSha256 = pestHash(png)
    writeFileSync(join(root, image.captureId + '.png'), png)
  }
  const plan = join(root, 'route.json'), input = join(root, 'campaign.json')
  writeFileSync(plan, JSON.stringify(route))
  writeFileSync(input, JSON.stringify(campaign))
  return { plan, input }
}

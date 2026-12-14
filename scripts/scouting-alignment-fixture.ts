import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Synthetic 12 mm east then west marking error in an otherwise unchanged campaign. */
export function shiftedSurvey(root: string) {
  return alignmentSurvey(root, true)
}

/** Six shared marks, but the 3.5 m screening radius does not cover every cell. */
export function boundedSurvey(root: string) {
  return alignmentSurvey(root, false)
}

function alignmentSurvey(root: string, shifted: boolean) {
  mkdirSync(root, { mode: 0o700 })
  const route = join(root, 'route.json'), campaign = join(root, 'campaign.json')
  const plan = JSON.parse(readFileSync('examples/pests/route.json', 'utf8'))
  writeFileSync(route, JSON.stringify({ ...plan, repeatChecks: { minLocations: 6, maxShiftMm: 20, ...(!shifted ? { maxDistanceMm: 3500 } : {}) } }))
  const data = JSON.parse(readFileSync('examples/registration/campaign.json', 'utf8'))
  data.routeSha256 = createHash('sha256').update(readFileSync(route)).digest('hex')
  for (const visit of data.visits) {
    for (const image of visit.images) {
      const name = image.captureId + '.png'
      copyFileSync(join('examples/registration', name), join(root, name))
    }
  }
  if (shifted) for (const i of [1, 2]) data.visits[i].images[0].registration.checks[0].x += (i === 1 ? 1 : -1) * 12 * 0.012 / (1 + 2 / 32)
  writeFileSync(campaign, JSON.stringify(data))
  return [route, campaign] as const
}

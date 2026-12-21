import { dirname, join } from 'node:path'
import { readBytes } from '../mapping/photo'
import { reviewGround } from './ground-review'
import { checkDrawPlan } from './scouting'
import { invalid, pestChecksLimit, scoutingByteLimit } from './scouting-input'

/** Use the same manifest, roster, original interval and blind map checks as the operator page. */
export async function reviewFenceWalk(survey: string, checks: string, manifestSha256: string, plan?: string) {
  const root = dirname(survey)
  const file = async (name: string, path: string, limit: number) =>
    new File([new Uint8Array(await readBytes(path, limit, 1))], name)
  const result = await reviewGround([
    await file('manifest.json', join(root, 'manifest.json'), 1024 * 1024),
    await file('survey.csv', survey, scoutingByteLimit),
    await file('locations.geojson', join(root, 'blind/locations.geojson'), 8 * 1024 * 1024),
    await file('report.json', join(root, 'report.json'), 32 * 1024 * 1024),
    await file('ground-checks.csv', checks, pestChecksLimit),
  ], manifestSha256)
  const { coverage, source, checksSha256, surveySha256, totals } = result
  if (!coverage || !coverage.measured.gaps) invalid()
  const gaps = result.sites.flatMap(site => site.section!.measurements.map(gap => ({ sample: site.sample, ...gap })))
  const unflagged = result.sites.flatMap(site => site.section!.unflagged.map(part => ({ sample: site.sample, ...part })))
  return {
    kind: 'fence-gap-comparison', source, manifestSha256, surveySha256, checksSha256, damageVerified: false,
    ...(plan === undefined ? {} : { draw: checkDrawPlan(surveySha256, result.sites, plan) }),
    wholeSpans: totals, unknownImageM: coverage.unknownM, measured: coverage.measured, gapReview: coverage.gapReview, gaps, unflagged,
  }
}

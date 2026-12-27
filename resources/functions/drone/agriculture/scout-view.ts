import type { GroundReview } from './ground-review'

export interface RenderedScoutPath {
  key: string
  color: string
  dash: string
  d: string
}

export function scoutSiteDash(status: string): string {
  const lower = status.toLowerCase()
  if (lower.includes('false')) return '8 4'
  if (lower.includes('miss')) return '10 3 2 3'
  if (lower.includes('absent')) return '4 3'
  if (lower.includes('unknown')) return '2 4'
  if (lower.includes('unchecked')) return '1 5'
  return ''
}

export function buildScoutSitePaths(sites: GroundReview['sites']): RenderedScoutPath[] {
  if (sites.length <= 256) {
    return sites.map(site => ({
      key: `site-${site.sample}`,
      color: site.color,
      dash: scoutSiteDash(site.status),
      d: site.path,
    }))
  }
  const byBucket = new Map<string, { color: string, dash: string, paths: string[] }>()
  for (const site of sites) {
    const dash = scoutSiteDash(site.status)
    const bucketKey = `${site.color}|${dash}`
    let bucket = byBucket.get(bucketKey)
    if (!bucket) {
      bucket = { color: site.color, dash, paths: [] }
      byBucket.set(bucketKey, bucket)
    }
    bucket.paths.push(site.path)
  }
  return Array.from(byBucket, ([bucketKey, bucket]) => ({
    key: `bucket-${bucketKey}`,
    color: bucket.color,
    dash: bucket.dash,
    d: bucket.paths.join(' '),
  }))
}

export function buildScoutGapGroups(review: NonNullable<GroundReview['coverage']>['gapReview'] | undefined) {
  if (!review) return []
  return [
    { label: `At least ${review.minSpanMm} mm`, ...review.atLeastMinimum },
    { label: `Under ${review.minSpanMm} mm`, ...review.shorter },
  ]
}

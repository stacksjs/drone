import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// A same-day return. All checks still fit the six-hour age window at 14:00,
// even when a reading actually belongs to the visit ending at 11:00.
export function harvestRevisit(firstCheckUtc: string) {
  const read = (name: string) => readFileSync('examples/harvest/' + name + '.csv', 'utf8')
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const plan = read('repeat/plan')
  const samples = read('repeat/samples').replaceAll('09-03T09:', '09-02T12:')
  const review = read('repeat/review').replace(hash(read('repeat/samples')), hash(samples)).replaceAll('09-03T10:', '09-02T13:')
  const independent = read('independent').replace(hash(read('plan')), hash(plan))
    .replaceAll('2026-09-02T09:', '2026-09-02T12:').replace('2026-09-02T12:40:00Z', firstCheckUtc)
  return { plan, samples, review, independent }
}

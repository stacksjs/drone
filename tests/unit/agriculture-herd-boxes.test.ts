import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'

const labels = readFileSync('examples/herd/labels.csv', 'utf8')
const predictions = readFileSync('examples/herd/predictions.csv', 'utf8')
const a = 'a'.repeat(64)
const b = 'b'.repeat(64)

test('reassign crowded suggestions, include exact half overlap and preserve empty label frames by photo digest', () => {
  const result = scoreHerdBoxes(labels, predictions)
  expect(result.total).toMatchObject({ predictions: 3, labels: 2, meanAbsoluteCountError: 0.5, suggestionsOnZeroLabelFrames: 1 })
  expect(result.images[0]!.centre.predictionByLabel).toEqual([1, 0])
  expect(result.images[0]!.iou50.predictionByLabel).toEqual([1, 0])
  expect(result.farms[1]!.iou50).toEqual({ matched: 0, missed: 0, extra: 1, precision: 0, recall: null })
  expect(result.physicalCountVerified).toBe(false)
  expect(result.sourceVerified).toBe(false)
})

test('even an equal count with both centres located can miss the box requirement by a thousandth of a pixel', () => {
  const result = scoreHerdBoxes(labels, predictions.replace('0,0,10000,10000', '0,0,9999,10000'))
  expect(result.images[0]).toMatchObject({ countError: 0, centre: { matched: 2 }, iou50: { matched: 1, missed: 1, extra: 1 } })
  expect(result.predictionsSha256).not.toBe(scoreHerdBoxes(labels, predictions).predictionsSha256)
})

test('duplicates cannot reuse a label, and missing predictions differ from a completed empty result', () => {
  const prefix = predictions.split('10000,0,20000,10000')[0]!.slice(0, -2)
  const repeated = scoreHerdBoxes(labels, prefix + '128\n' + '0,0,10000,10000\n'.repeat(128))
  expect(repeated.images[0]!.centre).toMatchObject({ matched: 1, extra: 127, missed: 1 })
  const empty = scoreHerdBoxes(labels, prefix + '0\n')
  expect(empty.farms[0]!.centre).toMatchObject({ precision: null, recall: 0, missed: 2 })
  expect(empty.total.meanAbsoluteCountError).toBe(1.5)
})

test('reject incomplete, duplicated, unbound and impossible inputs before reporting any scores', () => {
  for (const changed of [
    predictions.replace('complete', 'partial'), predictions.replace('synthetic', 'field'),
    predictions.replace(b, a), predictions.replace(b, 'f'.repeat(64)), predictions.replace('north', 'west'),
    predictions.replace('f1', 'f2'), predictions.replace('100,100,1', '101,100,1'),
    predictions.replace('100,200,900', '100,200,100'), predictions.replace('900,1000', '100001,1000'),
    predictions.replace('100000\n', '1000001\n'), predictions.replace('c'.repeat(64), 'missing'),
    predictions.replace('100,100,1', '100,100,129'), predictions.trim().split('\n').slice(0, -1).join('\n'),
    predictions + '0,0,1,1\n', labels,
  ]) expect(() => scoreHerdBoxes(labels, changed)).toThrow()
})

test('a shared suggestion leaves both possible misses visible independent of assignment order', () => {
  const single = predictions.replace('100,100,2\n', '100,100,1\n').replace('\n0,0,10000,10000\n', '\n')
  const swapped = labels.replace('0,0,20000,10000\n10000,0,30000,10000', '10000,0,30000,10000\n0,0,20000,10000')
  for (const csv of [labels, swapped]) {
    const result = scoreHerdBoxes(csv, single)
    for (const metric of ['centre', 'iou50'] as const) {
      const north = result.images[0]![metric]
      expect(north.missed).toBe(1)
      expect(north.review.labels.map(row => row.reason)).toEqual(['contested', 'contested'])
      expect(north.review.labels.map(row => row.boxMilliPx[0]).sort((x, y) => x - y)).toEqual([0, 10000])
      expect(north.review.predictions).toEqual([])
      expect(result.images[1]![metric].review.predictions).toEqual([
        { index: 0, boxMilliPx: [100, 200, 900, 1000], reason: 'no-partner' },
      ])
    }
  }
})

test('location review agrees with enumerating all maximum assignments for 4096 crowded scenes', () => {
  // Equal-height boxes reduce both spatial tests to one dimension.
  const spans = [[0, 3], [1, 4], [2, 5], [5, 8]] as const
  const groups = spans.flatMap(x => spans.flatMap(y => spans.map(z => [x, y, z])))
  function csv(header: string, boxes: typeof groups[number]) {
    const fields = header.split('\n')[0]!.split(',')
    fields[2] = '1'
    return [fields.join(','), 'complete,north,f1,' + a + ',100,100,3',
      ...boxes.map(([l, r]) => [l * 1000, 0, r * 1000, 1000].join(','))].join('\n')
  }
  for (const truth of groups) for (const suggestions of groups) {
    const image = scoreHerdBoxes(csv(labels, truth), csv(predictions, suggestions)).images[0]!
    for (const metric of ['centre', 'iou50'] as const) {
      const edges = truth.map(([l, r]) => suggestions.map(([x, y]) => metric === 'centre'
        ? l <= (x + y) / 2 && (x + y) / 2 <= r
        : (Math.min(y, r) - Math.max(l, x)) / (Math.max(y, r) - Math.min(l, x)) >= 0.5))
      let best = -1, missed = 0, extra = 0
      function enumerate(i: number, count: number, unused: number, skipped: number) {
        if (i === truth.length) {
          if (count > best) {
            best = count
            missed = 0
            extra = 0
          }
          if (count === best) {
            missed |= skipped
            extra |= unused
          }
          return
        }
        enumerate(i + 1, count, unused, skipped | (1 << i))
        for (let j = 0; j < suggestions.length; j++) {
          if (edges[i]![j] && (unused & (1 << j))) enumerate(i + 1, count + 1, unused ^ (1 << j), skipped)
        }
      }
      enumerate(0, 0, 7, 0)
      const { matched, review } = image[metric]
      expect(matched).toBe(best)
      expect(review.labels.reduce((mask, row) => mask | (1 << row.index), 0)).toBe(missed)
      expect(review.predictions.reduce((mask, row) => mask | (1 << row.index), 0)).toBe(extra)
    }
  }
})

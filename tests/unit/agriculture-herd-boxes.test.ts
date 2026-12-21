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

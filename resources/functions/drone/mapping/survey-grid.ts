import type { SurveyConfig, SurveyPoint } from './types'
import { volumeBounds, volumeInsideRing } from '../volumes/geometry'

export const surveyGridSize = 64

/** Use the same north-up sample addresses for planning, footprint checks
 * and image projection. The outer rim belongs to the field. A hole's rim
 * belongs to the exclusion, independent of polygon winding. */
export function surveyGrid({ boundary, holes }: Pick<SurveyConfig, 'boundary' | 'holes'>) {
  const [south, west, north, east] = volumeBounds(boundary)
  const grid = surveyGridSize, stepN = (north - south) / grid, stepE = (east - west) / grid
  const centres = Array.from({ length: grid * grid }, (_, index) => {
    const row = Math.floor(index / grid), column = index % grid
    const point: SurveyPoint = [south + (grid - row - .5) * stepN, west + (column + .5) * stepE]
    const included = volumeInsideRing(point, boundary) && !holes.some(h => volumeInsideRing(point, h))
    return { row, column, point, included }
  })
  return { grid, stepN, stepE, centres }
}

import type { SurveyConfig, SurveyPoint } from './types'

/** Use the same perimeter locations before and after collection. Vertex
 * zero belongs to the opening segment. No point contributes to area. */
export function surveyEdges({ boundary, holes }: Pick<SurveyConfig, 'boundary' | 'holes'>) {
  const samples: { ring: number, segment: number, step: number, point: SurveyPoint }[] = []
  let maxSpacingM = 0
  // At most 128 vertices, including holes. Sample every closing edge too.
  const steps = 32
  for (const [ring, vertices] of [boundary, ...holes].entries()) {
    for (const [segment, [n, e]] of vertices.entries()) {
      const [endN, endE] = vertices[(segment + 1) % vertices.length]!
      const dn = endN - n, de = endE - e
      maxSpacingM = Math.max(maxSpacingM, Math.hypot(dn, de) / steps)
      for (let step = 0; step < steps; step++)
        samples.push({ ring, segment, step, point: [n + dn * step / steps, e + de * step / steps] })
    }
  }
  return { samples, maxSpacingM }
}

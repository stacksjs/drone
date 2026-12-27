import type { AgricultureConfig, AgriculturePlan } from './types'
import type { SurveyModel } from '../mapping/planner'
import { createSurveyPlan } from '../mapping/planner'
import { validatePlainData } from '../shared/plain-data'
import { gridExtentCount, volumeBounds, volumeBoundsOverlap } from '../volumes/geometry'
import { areaPieces, intersectPieces, parcelRing, parcelRingProblem, piecesArea } from './parcels'
import { validateAgricultureRadiometry } from './radiometry'

function fail(message: string): never { throw new TypeError(`Invalid agriculture plan: ${message}`) }
function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) fail('fields')
}
function bounded(input: unknown) {
  validatePlainData(input, {
    maxNodes: 20000,
    maxDepth: 20,
    maxWireBytes: 8 * 1024 * 1024,
    maxStringLength: 2000,
    maxArrayLength: 4096,
    allowTypedArrays: 'none',
    onError: fail,
  })
}
const id = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value)

/** Plan the existing owned survey route and retain explicit raw-band calibration and parcel support. */
export function createAgriculturePlan(input: unknown, model: SurveyModel = 'scaled'): AgriculturePlan {
  bounded(input)
  fields(input, ['version', 'id', 'survey', 'parcels', 'radiometry', 'gridResolutionM'])
  const config = structuredClone(input) as AgricultureConfig
  if (config.version !== 1 || !id(config.id)) fail('version or identity')
  const survey = createSurveyPlan(config.survey, model)
  if (survey.config.id !== config.id) fail('survey identity')
  const { width, height } = survey.config.calibration.output
  if (width * height > 65536) fail('pixel bound')
  config.radiometry = validateAgricultureRadiometry(config.radiometry, width, height)
  if (!Number.isFinite(config.gridResolutionM) || config.gridResolutionM < .025 || config.gridResolutionM > 2) fail('grid resolution')
  const [nMin, eMin, nMax, eMax] = volumeBounds(survey.config.boundary)
  const rows = gridExtentCount(nMin, nMax, config.gridResolutionM), columns = gridExtentCount(eMin, eMax, config.gridResolutionM)
  if (rows * columns > 4096) fail('grid cell bound')
  if (!Array.isArray(config.parcels) || config.parcels.length < 1 || config.parcels.length > 32) fail('parcel count')
  const ids = new Set<string>(), field = areaPieces(survey.config.boundary, survey.config.holes)
  const parcelShapes: { pieces: ReturnType<typeof areaPieces>, bounds: [number, number, number, number] }[] = []
  for (const parcel of config.parcels) {
    const polygon = !!parcel && typeof parcel === 'object' && 'polygonM' in parcel
    fields(parcel, ['id', 'name', polygon ? 'polygonM' : 'boundsM'])
    if (!id(parcel.id) || ids.has(parcel.id) || typeof parcel.name !== 'string' || !parcel.name.trim() || parcel.name.length > 100 || /[\u0000-\u001F\u007F]/.test(parcel.name)) fail('parcel identity')
    ids.add(parcel.id)
    if ('polygonM' in parcel) {
      const problem = parcelRingProblem(parcel.polygonM)
      if (problem) fail(`parcel polygon ${problem}`)
      const pieces = areaPieces(parcel.polygonM)
      if (piecesArea(intersectPieces(pieces, field)) <= 1e-9) fail('parcel outside field')
      parcelShapes.push({ pieces, bounds: volumeBounds(parcel.polygonM) })
      continue
    }
    if (!Array.isArray(parcel.boundsM) || parcel.boundsM.length !== 4 || parcel.boundsM.some(n => !Number.isFinite(n) || Math.abs(n) > 500) || parcel.boundsM[0] >= parcel.boundsM[2] || parcel.boundsM[1] >= parcel.boundsM[3]) fail('parcel bounds')
    if (parcel.boundsM[2] <= nMin || parcel.boundsM[0] >= nMax || parcel.boundsM[3] <= eMin || parcel.boundsM[1] >= eMax) fail('parcel outside field bounds')
    const pieces = areaPieces(parcelRing(parcel))
    if (piecesArea(intersectPieces(pieces, field)) <= 1e-9) fail('parcel outside field bounds')
    parcelShapes.push({ pieces, bounds: [parcel.boundsM[0], parcel.boundsM[1], parcel.boundsM[2], parcel.boundsM[3]] })
  }
  for (let i = 0; i < config.parcels.length; i++) for (let j = i + 1; j < config.parcels.length; j++) {
    const first = config.parcels[i]!, second = config.parcels[j]!
    const shapeA = parcelShapes[i]!, shapeB = parcelShapes[j]!
    if (!volumeBoundsOverlap(shapeA.bounds, shapeB.bounds)) continue
    if ('polygonM' in first || 'polygonM' in second) {
      if (piecesArea(intersectPieces(shapeA.pieces, shapeB.pieces)) > 1e-9) fail('parcel interiors overlap')
      continue
    }
    const a = first.boundsM, b = second.boundsM
    if (Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1e-9 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1e-9) fail('parcel interiors overlap')
  }
  return { version: 1, config: { ...config, survey: survey.config }, survey, assumptions: [
    ...survey.assumptions,
    'Raw red/NIR counts share an explicitly registered optical grid; visible colours are not NIR measurements.',
    'Panel and irradiance declarations condition the reflectance calculation; physical calibration and agronomic accuracy are unverified.',
    // Saved recordings contain this sentence, so rectangle-only plans keep it exactly.
    `${config.parcels.some(parcel => 'polygonM' in parcel) ? 'Parcels' : 'Parcel rectangles'} are clipped to the surveyed field and holes. Reports use area-weighted grid-centre samples, not a reconstructed orthomosaic.`,
    'Animal labels require explicit operator-selected capture pixels and never establish automatic identity.',
  ] }
}

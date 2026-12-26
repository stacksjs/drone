import type { GeodeticOrigin } from '../estimation/frames'
import type { SurveyPlan, SurveyPoint } from './types'
import { campaignDirection, type createSurveyCampaign } from './planner'
import { localProjection, nedToGeodetic } from '../estimation/frames'
import { parseStrictJson } from '../shared/browser-files'
import { utf8ByteLength } from '../shared/utf8'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a field object')
  return value as Record<string, unknown>
}

function geometry(value: unknown) {
  const item = object(value)
  if (Object.hasOwn(item, 'crs')) throw new TypeError('Use WGS84 GeoJSON without a CRS override')
  return item
}

/** Convert a single field into planner input. The planner still validates topology and all operational limits. */
export function importSurveyField(config: unknown, text: string, projection: 'campaign' | 'recording' = 'campaign') {
  if (typeof text !== 'string' || text.length > 256 * 1024 || utf8ByteLength(text) > 256 * 1024)
    throw new RangeError('Field GeoJSON exceeds 256 KiB limit')
  const settings = object(config)
  if ('boundary' in settings || 'holes' in settings)
    throw new TypeError('Omit both boundary and holes from the configuration when using --field')
  const origin = object(settings.origin) as unknown as GeodeticOrigin
  const project = localProjection(origin, projection === 'campaign' ? campaignDirection : undefined)
  let item = geometry(parseStrictJson(text))
  if (item.type === 'FeatureCollection') {
    if (!Array.isArray(item.features) || item.features.length !== 1)
      throw new TypeError('Choose exactly one field feature')
    item = geometry(item.features[0])
    if (item.type !== 'Feature') throw new TypeError('Expected a GeoJSON feature')
  }
  if (item.type === 'Feature') item = geometry(item.geometry)
  if (item.type !== 'Polygon' || !Array.isArray(item.coordinates) || !item.coordinates.length || item.coordinates.length > 9)
    throw new TypeError('Expected one GeoJSON Polygon with up to eight holes')
  const rings = item.coordinates.map((ring: unknown) => {
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > 65)
      throw new TypeError('Each closed ring needs 3 to 64 vertices plus closure')
    const points = ring.map((pair: unknown): SurveyPoint => {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite))
        throw new TypeError('Use two-dimensional longitude and latitude pairs')
      const [longitudeDeg, latitudeDeg] = pair
      const [north, east, down] = project({ longitudeDeg, latitudeDeg, ellipsoidHeightM: origin.ellipsoidHeightM })
      // A distant point can project near home on the opposite side of the ellipsoid.
      if (Math.hypot(north, east, down) > 710 || Math.abs(longitudeDeg - origin.longitudeDeg) >= 90)
        throw new RangeError('Field outside the local survey frame or across the date line')
      return [north, east]
    })
    if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw new TypeError('Close every GeoJSON ring explicitly')
    return points.slice(0, -1)
  })
  return { ...settings, boundary: rings[0]!, holes: rings.slice(1) }
}

export function surveyCoordinate(north: number, east: number, origin: GeodeticOrigin) {
  const point = nedToGeodetic([north, east, 0], origin)
  return [Number(point.longitudeDeg.toFixed(9)), Number(point.latitudeDeg.toFixed(9))] as const
}

/** Independent 2D transects on the origin tangent plane. No connectors or commands. */
export function surveyFieldPreview(plan: Pick<SurveyPlan, 'config' | 'lanes'>) {
  const features = plan.lanes.map(lane => {
    const coordinates = [lane.fromM, lane.toM].map(([north, east]) => surveyCoordinate(north, east, plan.config.origin))
    if (Math.abs(coordinates[0]![0] - coordinates[1]![0]) >= 180)
      throw new RangeError('Lane crosses the date line')
    return {
      type: 'Feature', properties: { lane: lane.id, evidence: 'planned-only' },
      geometry: { type: 'LineString', coordinates },
    }
  })
  return { type: 'FeatureCollection', features }
}

/** Keep samples separate from lane geometry. These are simulated view counts, not waypoints. */
export function surveyFieldGaps({ coverage, config }: ReturnType<typeof createSurveyCampaign>) {
  const { missingCentresM, singleCentresM, edge } = coverage
  const groups = [
    ['grid', 0, missingCentresM], ['grid', 1, singleCentresM],
    ['edge', 0, edge.missingM], ['edge', 1, edge.singleM],
  ] as const
  return {
    type: 'FeatureCollection',
    features: groups.flatMap(([sample, views, points]) => points.length ? [{
      type: 'Feature',
      properties: { evidence: 'planned-only', headingDeg: config.headingDeg, sample, views, count: points.length },
      geometry: { type: 'MultiPoint', coordinates: points.map(([n, e]) => surveyCoordinate(n, e, config.origin)) },
    }] : []),
  }
}

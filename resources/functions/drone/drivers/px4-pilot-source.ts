import { createHash } from 'node:crypto'
import { parsePx4ParamsText } from './px4-params-parser'

/** Review a QGroundControl text export against the X500 v2 commissioning reference. No live vehicle state. */
export function inspectPilotSource(text: string, pm02 = false) {
  const parsed = parsePx4ParamsText(text, { pm02 })
  return {
    kind: 'px4-pilot-source-export-v1',
    sha256: createHash('sha256').update(text).digest('hex'),
    ...parsed,
    pilotAuthorityVerified: false,
    physicalFlightEnabled: false,
  }
}

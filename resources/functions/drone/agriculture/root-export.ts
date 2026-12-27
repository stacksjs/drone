import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { readMissionFile } from '../missions/files'
import { utmPoint } from '../mapping/utm'
import { canopyByteLimit } from './canopy-input'
import { compareRoots, rootPlan, soilHash } from './root-zone'
import { soilCentre } from './soil-reading'

const json = (data: unknown) => JSON.stringify(data) + '\n'
export async function rootWalk(planPath: string, directory: string, checks?: string, asOf?: string) {
  const text = await readMissionFile(planPath, { maxBytes: 65536, preserveBom: true })
  const plan = rootPlan(text)
  const { planSha256, evidence, visitId, indices, grid, crs } = plan
  const entries = [{ path: 'plan.json', contents: text }]
  const depths = plan.layers.map(layer => layer.walk.grid.depthMm)
  const points = indices.map(index => {
    const { eastM, northM } = soilCentre(grid, index)
    return {
      type: 'Feature', id: 'cell-' + index, geometry: { type: 'Point', coordinates: utmPoint(crs, eastM, northM) },
      properties: { index, evidence, visitId, planSha256, crs, eastM, northM },
    }
  })
  let comparison: ReturnType<typeof compareRoots> | null = null
  if (checks === undefined && asOf === undefined) {
    entries.push({ path: 'blind/locations.geojson', contents: json({ type: 'FeatureCollection', features: points }) })
    for (const { sheet } of plan.layers)
      entries.push({ path: 'blind/' + sheet.depthMm + '/soil-walk.json', contents: json(sheet) })
  }
  else {
    if (!checks || !asOf || !/^[1-9][0-9]{0,15}$/.test(asOf))
      throw new TypeError('Missing review time or checks')
    const checksBefore = await lstat(checks)
    if (checksBefore.isSymbolicLink() || !checksBefore.isDirectory())
      throw new TypeError('Missing review time or checks')
    const readings = new Map<number, string>()
    for await (const entry of await opendir(checks)) {
      const depth = depths.find(d => entry.name === d + '.json')
      if (!depth || entry.isSymbolicLink() || !entry.isFile()) throw new TypeError('Unexpected soil checks')
      readings.set(depth, await readMissionFile(join(checks, entry.name), { maxBytes: canopyByteLimit, preserveBom: true }))
    }
    const checksAfter = await lstat(checks)
    if (checksAfter.isSymbolicLink() || !checksAfter.isDirectory() || checksAfter.dev !== checksBefore.dev || checksAfter.ino !== checksBefore.ino)
      throw new TypeError('Unexpected soil checks')
    for (const depth of depths) {
      const contents = readings.get(depth)
      if (contents !== undefined) entries.push({ path: 'checks/' + depth + '.json', contents })
    }
    comparison = compareRoots(plan, readings, Number(asOf))
    const features = comparison.sites.map((site, i) => ({
      ...points[i], properties: {
        ...points[i]!.properties, asOfMs: comparison!.asOfMs, decision: site.decision, reasons: site.reasons.join(','),
        recheckDepthsMm: site.rechecks.map(check => check.depthMm).join(','),
        collectDepthsMm: site.returnVisit?.collectDepthsMm.join(',') ?? null,
        additionalDepthsMm: site.returnVisit?.additionalDepthsMm.join(',') ?? null,
        latestUpperBoundMs: site.returnVisit?.latestUpperBoundMs ?? null,
        missingDepthsMm: site.missingDepthsMm.join(','), lowMm: site.interval?.lowMm ?? null, highMm: site.interval?.highMm ?? null,
      },
    }))
    entries.push({ path: 'review.geojson', contents: json({ type: 'FeatureCollection', features }) },
      { path: 'review.json', contents: json(comparison) })
  }
  const status = !comparison ? 'planned' : comparison.unresolved ? 'partial' : 'compared'
  const receipt = {
    profile: 'root-walk-v1', planSha256, evidence, visitId, depths, sites: indices.length, status,
    review: comparison?.review ?? null, unresolved: comparison?.unresolved ?? null, prescriptionCreated: false,
    files: entries.map(e => ({ path: e.path, sha256: soilHash(e.contents) })),
  }
  const manifest = json(receipt)
  await writeCompletedArtifact(directory, entries, manifest)
  return { ...receipt, manifestSha256: soilHash(manifest) }
}

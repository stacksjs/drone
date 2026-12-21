import { dirname, join } from 'node:path'
import { writeMarkerReview, type ArchivePhoto } from '../resources/functions/artifacts/completed-directory'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { fullStillLens, verifyFullStill } from '../resources/functions/drone/mapping/full-still'
import { markerVisitPlan } from '../resources/functions/drone/mapping/marker-visit'
import { readMissionFile } from '../resources/functions/drone/missions/files'
import { exportFarmDemo } from './export-farm-demo'

export async function exportMarkerReview(path: string, digest: string, output: string) {
  const plan = markerVisitPlan(await readMissionFile(path, { maxBytes: 1024 * 1024, preserveBom: true }), digest)
  const files: ArchivePhoto[] = [], images = new Set<string>(), requests = new Set<string>()
  const lens = fullStillLens()
  let calibration: string | undefined
  for (const [index, frame] of plan.entries()) {
    const { members, metadata: saved } = await verifyFullStill(dirname(path), frame, lens)
    if (images.has(saved.imageSha256) || requests.has(saved.requestId) || (calibration && calibration !== saved.calibrationSha256))
      throw new TypeError('Repeated source or mixed calibration')
    images.add(saved.imageSha256)
    requests.add(saved.requestId)
    calibration = saved.calibrationSha256
    for (const name of ['image.png', 'manifest.json']) {
      const source = members.find(file => file.path === 'corrected/' + name)!
      files.push({ path: 'photos/field-' + String(index + 1).padStart(3, '0') + '/' + name,
        source: join(dirname(path), frame.directory, source.path), bytes: source.bytes, sha256: source.sha256 })
    }
    Bun.gc(true)
  }
  const html = exportFarmDemo('marking')
  const manifest = JSON.stringify({ profile: 'field-6-review-folder-v1', count: plan.length, pageSha256: pestHash(html),
    files: files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })) }) + '\n'
  const written = await writeMarkerReview(output, html, manifest, files)
  return { ...written, count: plan.length, manifestSha256: pestHash(manifest) }
}

if (import.meta.main) {
  const [path, digest, output] = process.argv.slice(2)
  if (!path || !digest || !output || process.argv.length !== 5)
    throw new TypeError('Supply a Field 6 plan, its SHA-256 and a new directory')
  console.log(JSON.stringify(await exportMarkerReview(path, digest, output)))
}

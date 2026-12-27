import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { sha256Hex } from '../shared/digest'
import { expectPlainRecord } from '../shared/plain-data'
import { utf8ByteLengthWithin } from '../shared/utf8'
import { validateSurfaceReference } from '../volumes/validation'
import { checkHeldOutTargets } from './field-checks'
import type { SurveyTarget } from './field-checks'
import { measurePhotoMarks, photoLimits, photoModel } from './photo-marks'

function invalid(): never { throw new Error('Invalid photo survey') }
function record(value: unknown, names: string) {
  return expectPlainRecord(value, names.split(' '), invalid)
}
function number(value: unknown, limit: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) invalid()
  return value
}
const hash = sha256Hex

/** Compare all declared checks against a single alignment fitted on controls only. */
export function photoChecks(cameras: string, images: string, survey: string) {
  if (typeof cameras !== 'string' || typeof images !== 'string' || typeof survey !== 'string'
    || !utf8ByteLengthWithin(cameras, photoLimits.cameras)
    || !utf8ByteLengthWithin(images, photoLimits.images)
    || !utf8ByteLengthWithin(survey, photoLimits.survey)) invalid()
  const input = record(parseJsonSafe(survey, invalid), 'version evidence independence camerasSha256 imagesSha256 reference limits targets')
  if (input.version !== 1 || input.independence !== 'declared-held-out'
    || typeof input.evidence !== 'string' || !['synthetic', 'benchmark', 'operator-imported'].includes(input.evidence)
    || input.camerasSha256 !== hash(cameras) || input.imagesSha256 !== hash(images)
    || !Array.isArray(input.targets) || input.targets.length < 4 || input.targets.length > 128) invalid()
  const reference = validateSurfaceReference(input.reference)
  const limits = record(input.limits, 'horizontalM elevationM markPx')
  const horizontalM = number(limits.horizontalM, 10000), elevationM = number(limits.elevationM, 10000), markPx = number(limits.markPx, 10000)
  if (Math.min(horizontalM, elevationM, markPx) <= 0) invalid()
  const model = photoModel(cameras, images)
  const controls: SurveyTarget[] = [], checks: SurveyTarget[] = []
  const used = new Set<string>()
  const marks = input.targets.map((value) => {
    const t = record(value, 'id role eastM northM upM marks')
    if (typeof t.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(t.id)
      || (t.role !== 'control' && t.role !== 'check') || !Array.isArray(t.marks) || t.marks.length > 64) invalid()
    const observations = t.marks.map((raw) => {
      const mark = record(raw, 'image x y')
      if (typeof mark.image !== 'string') invalid()
      const x = number(mark.x, model.width), y = number(mark.y, model.height)
      const key = JSON.stringify([mark.image, x, y])
      if (used.has(key)) invalid()
      used.add(key)
      return { name: mark.image, x, y }
    })
    const { point, rmsPx, maxPx } = measurePhotoMarks(model, observations)
    const group = t.role === 'control' ? controls : checks
    group.push({ id: t.id, model: point, reference: [number(t.eastM, 1e8), number(t.northM, 1e8), number(t.upM, 1e5)] })
    return { id: t.id, role: t.role, observations: observations.length, rmsPx, maxPx, exceeds: maxPx > markPx }
  })
  const scores = checkHeldOutTargets(controls, checks)
  function classify(group: typeof scores.checks) {
    return { ...group, residuals: group.residuals.map(r => ({
      ...r, exceedsHorizontal: r.horizontalM > horizontalM, exceedsElevation: Math.abs(r.upM) > elevationM,
    })) }
  }
  const controlFit = classify(scores.controls), heldOut = classify(scores.checks)
  const exceeds = marks.some(m => m.exceeds) || [...controlFit.residuals, ...heldOut.residuals].some(r => r.exceedsHorizontal || r.exceedsElevation)
  return {
    version: 1, kind: 'survey-photo-checks', evidence: input.evidence, independence: input.independence,
    independenceVerified: false, physicalAccuracyVerified: false, finishedMapChecked: false,
    camerasSha256: input.camerasSha256, imagesSha256: input.imagesSha256, surveySha256: hash(survey),
    horizontalCrs: reference.horizontalCrs.id, verticalDatum: reference.verticalDatum.id, limits,
    registeredImages: model.poses.size, marks, controlFit, heldOut, status: exceeds ? 'exceeds' : 'within',
  }
}

export async function readPhotoChecks(cameras: string, images: string, survey: string) {
  const read = (file: string, maxBytes: number) => readMissionFile(file, { maxBytes, preserveBom: true })
  return photoChecks(await read(cameras, photoLimits.cameras), await read(images, photoLimits.images), await read(survey, photoLimits.survey))
}

/** Shared with the owned collection loop. */
export const surveyCaptureLimit = 256
export const surveyTriggerFraction = 0.8
export const surveyRawByteLimit = 64 * 1024 * 1024
export const surveyDatasetImageLimit = 512

export function combinedCaptureLimit({ width, height }: { width: number, height: number }) {
  return Math.min(surveyDatasetImageLimit, Math.floor(surveyRawByteLimit / (width * height * 4)))
}

// The larger raw frame profile is restricted to midpoint mapping.
// Exposure integration and other modeled payloads retain their own limits.
export function supportsSurveyRaster({ width, height }: { width: number, height: number }, ownedMidpoint = true) {
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
    && (width * height <= 65536 || (ownedMidpoint && width === 640 && height === 480))
}

export function flightCaptureLimit(output: { width: number, height: number }) {
  return Math.min(surveyCaptureLimit, combinedCaptureLimit(output))
}

// Only explicit collection bounds disqualify an individual direction.
// Codec, validation and I/O failures must abort the entire comparison.
export class SurveyCollectionLimit extends RangeError {
  constructor(readonly resource: 'images' | 'metadata' | 'png', readonly actual: number, readonly limit: number, message: string) {
    super(message)
  }
}

/** Shared with the owned collection loop. */
export const surveyCaptureLimit = 256
export const surveyTriggerFraction = 0.8
export const surveyRawByteLimit = 64 * 1024 * 1024
export const surveyDatasetImageLimit = 512

export function combinedCaptureLimit({ width, height }: { width: number, height: number }) {
  return Math.min(surveyDatasetImageLimit, Math.floor(surveyRawByteLimit / (width * height * 4)))
}

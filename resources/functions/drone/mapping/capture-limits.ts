/** Shared with the owned collection loop. */
export const surveyCaptureLimit = 256
export const surveyTriggerFraction = 0.8
export const surveyRawByteLimit = 64 * 1024 * 1024

/** Only these failures can change when the same survey rotates. */
export class SurveyDirectionError extends RangeError {}

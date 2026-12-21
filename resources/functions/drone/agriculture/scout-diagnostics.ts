const advice = {
  'assessment-time': 'Check the assessment timestamp.',
  'review-input': 'Check that the decisions file is readable and within the size limit.',
  'map-replay': 'Check the original map receipt and all retained inputs with mapping:verify.',
  assessment: 'Check the survey, visit times and any scout decisions.',
  publication: 'Check storage and access. Use a new destination. Keep any existing output separate.',
  'receipt-output': 'The review was written. Check the output stream and keep the directory for inspection.',
}
export type ScoutStage = keyof typeof advice

// Never interpolate exception messages, paths, raw codes or evidence from a farm.
const codes = new Set(['ENOENT', 'EACCES', 'EPERM', 'EEXIST', 'ENOSPC', 'EDQUOT', 'EROFS', 'ENOTDIR', 'EISDIR',
  'ELOOP', 'ENAMETOOLONG', 'EXDEV', 'ENOTSUP', 'EMFILE', 'ENFILE', 'EIO', 'ENOMEM', 'EPIPE', 'EBADF', 'EAGAIN'])

export function scoutDiagnostic(stage: ScoutStage, error: unknown) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  const reason = typeof code === 'string' && codes.has(code) ? code
    : error instanceof TypeError || error instanceof SyntaxError ? 'invalid-data'
      : error instanceof RangeError ? 'range' : 'unexpected'
  return 'Scouting unavailable [' + stage + '/' + reason + ']. ' + advice[stage]
}

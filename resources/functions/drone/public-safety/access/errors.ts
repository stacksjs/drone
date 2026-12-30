/** Deliberately bounded public errors; callers never receive SQL, credentials or stored incident content. */
export class PublicSafetyAccessError extends Error {
  constructor(public readonly status: 401 | 403 | 404 | 409 | 422 | 429 | 503, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PublicSafetyAccessError'
  }
}

export function isDatabaseBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : ''
  const message = error instanceof Error ? error.message : ''
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(`${code} ${message}`)
}

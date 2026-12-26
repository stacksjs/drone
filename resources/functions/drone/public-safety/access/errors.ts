/** Deliberately bounded public errors; callers never receive SQL, credentials or stored incident content. */
export class PublicSafetyAccessError extends Error {
  constructor(public readonly status: 401 | 403 | 404 | 409 | 422 | 429 | 503, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PublicSafetyAccessError'
  }
}

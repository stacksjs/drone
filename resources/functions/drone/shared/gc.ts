/** Trigger a synchronous GC sweep when running under Bun; safe no-op in browsers and Node. */
export function collectGarbageIfAvailable(): void {
  if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') {
    Bun.gc(true)
  }
}

/** Browser-safe persistence for the X500 bring-up checklist (non-secret step IDs only). */
const storageKey = 'drone:x500:completed-steps:v1'
const validStepId = /^[a-z][a-z0-9-]{0,31}$/

export function loadX500CompletedSteps(allowedIds?: readonly string[]): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(storageKey)
    if (!raw || raw.length > 512) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const allowSet = allowedIds ? new Set(allowedIds) : null
    return Array.from(new Set(parsed.filter((item): item is string => typeof item === 'string' && validStepId.test(item) && (!allowSet || allowSet.has(item))))).slice(0, 16)
  }
  catch {
    return []
  }
}

export function saveX500CompletedSteps(steps: readonly string[], allowedIds?: readonly string[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    const allowSet = allowedIds ? new Set(allowedIds) : null
    const clean = Array.from(new Set(steps.filter(item => typeof item === 'string' && validStepId.test(item) && (!allowSet || allowSet.has(item))))).slice(0, 16)
    localStorage.setItem(storageKey, JSON.stringify(clean))
  }
  catch { /* ignore private browsing / storage quota errors */ }
}

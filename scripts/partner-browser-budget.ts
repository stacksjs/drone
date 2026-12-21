// The same tab runs two timed walkthroughs. Keep their budgets independent
// and leave the parent a bounded interval to start Bun and close Chrome.
const viewportMs = 90_000
export const partnerBrowserTimeoutMs = 2 * viewportMs + 10_000

export function partnerBrowserBudget(now = () => performance.now()) {
  let start = now()
  let viewport = 'desktop'

  function remaining(limit = viewportMs) {
    const elapsed = now() - start
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= viewportMs)
      throw new Error('Partner demo exceeded ' + viewport + ' budget of ' + viewportMs + ' ms')
    return Math.min(limit, Math.ceil(viewportMs - elapsed))
  }

  function startMobile() {
    remaining()
    if (viewport !== 'desktop') throw new Error('Mobile walkthrough already started')
    viewport = 'mobile'
    start = now()
  }

  return { remaining, startMobile }
}

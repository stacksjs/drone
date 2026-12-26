/** Shared status text, badge styling and explicit severity labels for X500 setup UI components. */

export function overallTextClass(status: string | undefined): string {
  if (status === 'ready' || status === 'healthy') return 'text-emerald-200'
  if (status === 'action-required' || status === 'failed') return 'text-red-200'
  if (status === 'review' || status === 'degraded' || status === 'no-telemetry') return 'text-amber-200'
  return 'text-neutral-300'
}

export function statusBadgeClass(status: string): string {
  if (status === 'pass' || status === 'ok' || status === 'healthy') return 'text-emerald-200 border-emerald-400/50'
  if (status === 'fail' || status === 'over-limit' || status === 'failed') return 'text-red-200 border-red-400/60'
  if (status === 'warn' || status === 'review' || status === 'degraded' || status === 'no-telemetry') return 'text-amber-200 border-amber-400/60'
  return 'text-neutral-400 border-neutral-600'
}

export function statusLabel(status: string): string {
  if (status === 'pass') return 'OK'
  if (status === 'fail') return 'FIX'
  if (status === 'warn') return 'REVIEW'
  return 'SKIP'
}

export function severityLabel(severity: string): string {
  if (severity === 'fail' || severity === 'over-limit' || severity === 'failed') return 'FAIL'
  if (severity === 'warn' || severity === 'review' || severity === 'degraded') return 'WARN'
  if (severity === 'ok' || severity === 'pass' || severity === 'healthy') return 'OK'
  return 'INFO'
}

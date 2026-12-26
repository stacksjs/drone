export function reapPidGroup(
  pid: number | undefined,
  signal: NodeJS.Signals = 'SIGKILL',
  options: { allowDirectFallback?: boolean } = {},
): boolean {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(-pid, signal)
    return true
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // When the detached process group is already gone (ESRCH), do not fall back to
    // signaling a potentially recycled direct PID unless the caller knows it is live.
    if (code === 'ESRCH' && !options.allowDirectFallback) return false
  }
  try {
    process.kill(pid, signal)
    return true
  }
  catch {
    return false
  }
}

export function reapProcessGroup(
  child: { pid?: number, exitCode?: number | null, signalCode?: NodeJS.Signals | null, kill: (signal?: NodeJS.Signals | number) => unknown },
  signal: NodeJS.Signals = 'SIGKILL',
): boolean {
  const alreadyExited = (child.exitCode !== undefined && child.exitCode !== null)
    || (child.signalCode !== undefined && child.signalCode !== null)
  if (reapPidGroup(child.pid, signal, { allowDirectFallback: !alreadyExited })) return true
  if (alreadyExited) return false
  try {
    return Boolean(child.kill(signal))
  }
  catch {
    return false
  }
}

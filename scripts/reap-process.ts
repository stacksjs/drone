export function reapPidGroup(pid: number | undefined, signal: NodeJS.Signals = 'SIGKILL'): boolean {
  if (typeof pid !== 'number' || pid <= 0) return false
  try {
    process.kill(-pid, signal)
    return true
  }
  catch {
    // Fall back to direct PID signaling when the child is not a process-group leader.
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
  child: { pid?: number, kill: (signal?: NodeJS.Signals | number) => unknown },
  signal: NodeJS.Signals = 'SIGKILL',
): boolean {
  if (reapPidGroup(child.pid, signal)) return true
  try {
    return Boolean(child.kill(signal))
  }
  catch {
    return false
  }
}

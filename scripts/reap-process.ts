export function reapProcessGroup(
  child: { pid?: number, kill: (signal?: NodeJS.Signals | number) => unknown },
  signal: NodeJS.Signals = 'SIGKILL',
): boolean {
  const pid = child.pid
  if (typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, signal)
      return true
    }
    catch {
      // Fall back to direct child signaling when the child is not a process group leader.
    }
  }
  try {
    return Boolean(child.kill(signal))
  }
  catch {
    return false
  }
}

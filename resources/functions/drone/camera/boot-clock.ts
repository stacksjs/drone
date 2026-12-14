import { dlopen } from 'bun:ffi'

// Linux glibc timespec on LP64. Read the same suspend-inclusive clock as libcamera.
// Loading libc is restricted to explicitly opening the local hardware source.
export function openCameraBootClock() { return openLinuxClock(7) }

// Python time.monotonic_ns() uses CLOCK_MONOTONIC on Linux.
export function openCameraMonotonicClock() { return openLinuxClock(1) }

function openLinuxClock(clock: 1 | 7) {
  if (process.platform !== 'linux' || (process.arch !== 'arm64' && process.arch !== 'x64'))
    throw new Error('Camera timing requires 64-bit Linux')
  const libc = dlopen('libc.so.6', { clock_gettime: { args: ['i32', 'ptr'], returns: 'i32' } })
  const stamp = new BigInt64Array(2)
  let closed = false
  return {
    nowNs() {
      if (closed || libc.symbols.clock_gettime(clock, stamp) !== 0) throw new Error('Camera clock unavailable')
      const sec = stamp[0]!, ns = stamp[1]!
      if (sec < 0n || ns < 0n || ns >= 1000000000n) throw new Error('Invalid camera clock')
      return sec * 1000000000n + ns
    },
    close() {
      if (closed) return
      closed = true
      libc.close()
    },
  }
}

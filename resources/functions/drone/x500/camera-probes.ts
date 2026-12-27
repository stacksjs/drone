import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs'

export const piCameraPythonProbeCode = [
  'import contextlib, sys',
  'with contextlib.redirect_stdout(sys.stderr):',
  '    import cv2, picamera2',
  '    from picamera2.devices import IMX500',
  'print("ok")',
].join('\n')

export const defaultRpicamHelloBin = existsSync('/usr/bin/rpicam-hello') ? '/usr/bin/rpicam-hello' : 'rpicam-hello'

export const maxImx500ModelBytes = 32 * 1024 * 1024

/** Reads a regular file with O_NONBLOCK and a hard byte cap so FIFOs or oversized files cannot block or OOM. */
export function readBoundedRegularBytes(filePath: string, maxBytes = maxImx500ModelBytes): Uint8Array | null {
  let fd: number | undefined
  try {
    const realPath = realpathSync(filePath)
    fd = openSync(realPath, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    const info = fstatSync(fd)
    if (!info.isFile() || info.size < 0 || info.size > maxBytes) return null
    const chunks: Uint8Array[] = []
    const scratch = Buffer.allocUnsafe(65_536)
    let total = 0
    while (true) {
      const count = readSync(fd, scratch, 0, scratch.length, null)
      if (count === 0) break
      total += count
      if (total > maxBytes) return null
      chunks.push(Uint8Array.from(scratch.subarray(0, count)))
    }
    if (chunks.length === 1) return chunks[0]!
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  }
  catch {
    return null
  }
  finally {
    if (fd !== undefined) {
      try { closeSync(fd) }
      catch {}
    }
  }
}

export function probePiCameraPython(pythonPath: string, timeoutMs = 5000): boolean {
  const result = spawnSync(pythonPath, ['-c', piCameraPythonProbeCode], {
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 65_536,
    env: { ...process.env, LC_ALL: 'C' },
  })
  const lastLine = (result.stdout ?? '').trim().split(/\r?\n/).at(-1)?.trim()
  return !result.error && result.status === 0 && lastLine === 'ok'
}

export function probeRpicamImx500(timeoutMs = 5000): { ok: boolean, detected: boolean, output: string } {
  const result = spawnSync(defaultRpicamHelloBin, ['--list-cameras'], {
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 65_536,
    env: { ...process.env, LC_ALL: 'C' },
  })
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  const ok = !result.error && result.status === 0
  return { ok, detected: ok && /\bimx500\b/i.test(output), output }
}

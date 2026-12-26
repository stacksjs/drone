import type { RuntimeBenchFault } from '../runtime/bench'
import type { DiagnosticEvent, DiagnosticExit } from './types'
import type { DiagnosticsRecorder } from './recorder'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runRuntimeBench } from '../runtime/bench'
import { decodeRuntimeFrame, runtimeProtocol } from '../runtime/protocol'
import { openDiagnosticsRecorder } from './recorder'
import { hashDiagnostic, recordRuntimeFrame, parseDiagnosticsJournal } from './journal'
import { readDiagnosticsFile } from './files'
import { diagnoseDiagnostics } from './replay'

async function readBoundedRegularFile(path: string, maxBytes: number): Promise<Uint8Array> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new RangeError(`Provenance file must be a regular file up to ${maxBytes} bytes`)
    const hardCap = maxBytes + 1
    let bytes = new Uint8Array(Math.min(Math.max(stat.size + 1, 1), hardCap))
    let length = 0
    while (true) {
      if (length === bytes.length) {
        if (length >= hardCap) throw new RangeError(`Provenance file grew beyond ${maxBytes} bytes`)
        const grown = new Uint8Array(Math.min(Math.max(bytes.length * 2, 4096), hardCap))
        grown.set(bytes)
        bytes = grown
      }
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null)
      if (!bytesRead) break
      length += bytesRead
      if (length > maxBytes) throw new RangeError(`Provenance file grew beyond ${maxBytes} bytes`)
    }
    return bytes.subarray(0, length)
  }
  finally { await file.close() }
}

/** Actual native host HAL transcript; virtual board epochs, not hardware timing evidence. */
export async function recordRuntimeDiagnostics(options: { directory: string, project?: string, ticks?: number, fault?: RuntimeBenchFault }) {
  let recorder: DiagnosticsRecorder | null = null, exit: DiagnosticExit | null = null
  const project = resolve(options.project ?? process.cwd()), ticks = options.ticks ?? 1000, fault = options.fault ?? 'deadline'
  try {
    const bench = await runRuntimeBench({ project, ticks, fault,
      onExit(ending) { exit = ending },
      async onBuild(artifact) {
        const firmwareBytes = await readBoundedRegularFile(artifact, 64 * 1024 * 1024)
        const modelBytes = await readBoundedRegularFile(join(project, 'firmware/runtime/include/runtime.hpp'), 1024 * 1024)
        recorder = await openDiagnosticsRecorder({ directory: options.directory, evidence: 'host-harness', provenance: {
          firmwareSha256: await hashDiagnostic(firmwareBytes),
          configurationSha256: await hashDiagnostic(JSON.stringify({ ticks, fault, runtimeProtocol })),
          modelSha256: await hashDiagnostic(modelBytes),
          calibrationSha256: await hashDiagnostic('not-applicable:synthetic-runtime-sample-v1'), runtimeProtocol: 1,
        } })
      },
      async onRequest(line, atMs) {
        if (!recorder) throw new Error('Diagnostic recorder unavailable')
        if (line.startsWith('tick ')) recorder.append({ kind: 'tick', boardUs: line.slice(5) }, atMs)
        else {
          let event: DiagnosticEvent
          try { event = { kind: 'runtime', direction: 'tx', frame: recordRuntimeFrame(decodeRuntimeFrame(Uint8Array.fromHex(line.slice(6)))) } }
          catch { event = { kind: 'health', code: 'protocol-rejected' } }
          recorder.append(event, atMs)
        }
        await recorder.flush({ sync: false })
      },
      async onStatus(status, atMs) {
        if (!recorder) throw new Error('Diagnostic recorder unavailable')
        recorder.append({ kind: 'runtime', direction: 'rx', frame: recordRuntimeFrame(status) }, atMs)
        await recorder.flush({ sync: false })
      },
    })
    if (!recorder) throw new Error('Diagnostic recorder was not initialized')
    // TypeScript does not track assignments made inside the onBuild callback.
    const active = recorder as DiagnosticsRecorder
    await active.close('completed', exit)
    recorder = null
    const journal = await parseDiagnosticsJournal(await readDiagnosticsFile(active.path))
    return { bench, path: active.path, diagnostics: diagnoseDiagnostics(journal) }
  }
  catch (error) {
    const active = recorder as DiagnosticsRecorder | null
    if (active?.stats().accepting) {
      try { active.append({ kind: 'health', code: 'host-error' }, active.stats().lastAtMs) } catch { /* preserve original bench error */ }
      await active.close('host-error', exit).catch(() => {})
    }
    throw error
  }
}

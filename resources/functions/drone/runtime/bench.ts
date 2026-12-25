import type { RuntimeFrame } from './protocol'
import { buildRuntime } from './build'
import type { RuntimeHarnessEnding } from './harness'
import { openRuntimeHarness } from './harness'
import { createRuntimeSession } from './session'
import { decodeRuntimeFrame, encodeRuntimeFrame, runtimeCrc32, runtimeFlags } from './protocol'

export const runtimeBenchFaults = ['none', 'deadline', 'stale', 'expiry', 'replay', 'version'] as const
export type RuntimeBenchFault = typeof runtimeBenchFaults[number]
export async function runRuntimeBench(options: { project?: string, freshBuild?: boolean, ticks?: number, fault?: RuntimeBenchFault, onBuild?: (artifact: string) => Promise<void>, onExit?: (exit: Readonly<RuntimeHarnessEnding>) => void, onRequest?: (line: string, atMs: number) => void | Promise<void>, onStatus?: (status: Readonly<RuntimeFrame>, atMs: number) => void | Promise<void> } = {}) {
  const ticks = options.ticks ?? 1000
  const fault = options.fault ?? 'none'
  if (!Number.isSafeInteger(ticks) || ticks < 1 || ticks > 100000 || !runtimeBenchFaults.includes(fault)) throw new RangeError('Use 1..100000 ticks and a supported bench fault')
  const build = await buildRuntime({ project: options.project, force: options.freshBuild })
  await options.onBuild?.(build.artifact)
  const harness = openRuntimeHarness(build.artifact)
  const session = createRuntimeSession()
  const started = performance.now()
  let time = 1000
  let operationFailed = false, operationError: unknown
  async function exchange(line: string) {
    await options.onRequest?.(line, time / 1000)
    const status = await harness.exchange(line)
    await options.onStatus?.(status, time / 1000)
    return status
  }
  try {
    await exchange(`tick ${time}`)
    let status = await exchange(`frame ${Buffer.from(session.hello(time / 1000)).toString('hex')}`)
    session.accept(encodeRuntimeFrame(status), time / 1000)
    let lastLease = session.lease(time / 1000)
    status = await exchange(`frame ${Buffer.from(lastLease).toString('hex')}`)
    session.accept(encodeRuntimeFrame(status), time / 1000)
    for (let step = 1; step < ticks; step++) {
      time += 1000
      status = await exchange(`tick ${time}`)
      session.accept(encodeRuntimeFrame(status), time / 1000)
      if (step % 20 === 0) {
        lastLease = session.lease(time / 1000)
        status = await exchange(`frame ${Buffer.from(lastLease).toString('hex')}`)
        session.accept(encodeRuntimeFrame(status), time / 1000)
      }
    }
    if (fault === 'none') {
      status = await exchange(`frame ${Buffer.from(session.stop(time / 1000)).toString('hex')}`)
      try { session.accept(encodeRuntimeFrame(status), time / 1000) }
      catch (error) { throw new Error(`Runtime stop reply rejected: ${error instanceof Error ? error.message : String(error)}`, { cause: error }) }
    }
    else if (fault === 'deadline') status = await exchange(`tick ${time += 2000}`)
    else if (fault === 'stale') {
      lastLease = session.lease(time / 1000)
      await exchange(`frame ${Buffer.from(lastLease).toString('hex')}`)
      for (let step = 0; step < 51; step++) status = await exchange(`tick ${time += 1000}`)
      if (status.leaseUs === 0) throw new Error('Freshness scenario requires an unexpired lease')
      const newer = decodeRuntimeFrame(lastLease); newer.sequence++
      status = await exchange(`frame ${Buffer.from(encodeRuntimeFrame(newer)).toString('hex')}`)
    }
    else if (fault === 'expiry') {
      for (let step = 0; step < 101; step++) status = await exchange(`tick ${time += 1000}`)
    }
    else if (fault === 'replay') status = await exchange(`frame ${Buffer.from(lastLease).toString('hex')}`)
    else {
      const incompatible = new Uint8Array(lastLease); incompatible[2] = 2
      new DataView(incompatible.buffer).setUint32(60, runtimeCrc32(incompatible.subarray(0, 60)), true)
      status = await exchange(`frame ${Buffer.from(incompatible).toString('hex')}`)
    }
    if ((status.flags & runtimeFlags.leased) || status.leaseUs !== 0 || (status.flags & 3) !== 3
      || (fault === 'deadline' && !(status.flags & runtimeFlags.deadlineFault))) throw new Error('Native bench failure did not return the required neutral-only, unleased state')
    return {
      evidence: 'host-harness', boardCandidate: 'pico2', protocolVersion: 1, fault,
      bootId: String(harness.bootId),
      sessionId: String(status.sessionId), cleanProcessExit: true,
      ticks: status.ticks, virtualElapsedUs: time, hostElapsedMs: Math.round((performance.now() - started) * 1000) / 1000,
      stateBytes: status.stateBytes, maxExecutionUs: status.maxExecutionUs, deadlineMisses: status.deadlineMisses,
      neutralOnly: true, leaseActive: false, physicalFlightEnabled: false,
      note: 'Host virtual-clock evidence. GPIO timing, stack high-water and hardware watchdog require a Pico 2 bench measurement.',
    }
  }
  catch (error) { operationFailed = true; operationError = error; throw error }
  finally {
    let exit
    const report = async () => {
      const ending = await harness.ending()
      if (ending) options.onExit?.(ending)
    }
    try { exit = await harness.close(); await report() }
    catch (error) {
      await report()
      if (operationFailed) throw new AggregateError([operationError, error], 'Native bench operation and process cleanup failed')
      throw error
    }
    if (!operationFailed && (exit.exitCode !== 0 || exit.signal !== null)) throw new Error('Native bench process did not exit cleanly')
  }
}

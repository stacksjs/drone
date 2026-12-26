export interface YieldToken {
  readonly isCancelled: () => boolean
}

export function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.onmessage = null
        channel.port1.close()
        channel.port2.close()
        resolve()
      }
      channel.port2.postMessage(null)
      return
    }
    queueMicrotask(resolve)
  })
}

export interface CancellableSimulationRunner {
  readonly isCancelled: (token: number) => boolean
  readonly cancel: () => void
  readonly run: (
    task: (ctx: YieldToken) => Promise<void> | void,
    handlers?: {
      onError?: (error: unknown) => void
      onFinally?: () => void
    },
  ) => number
}

export function createSimulationRunner(
  schedulePaint: (callback: () => void) => { start: () => void, stop: () => void },
): CancellableSimulationRunner {
  let generation = 0
  let pendingTask: (() => void) | null = null
  const timer = schedulePaint(() => {
    const run = pendingTask
    pendingTask = null
    run?.()
  })
  timer.stop()

  function cancel() {
    generation++
    pendingTask = null
    timer.stop()
  }

  function run(
    task: (ctx: YieldToken) => Promise<void> | void,
    handlers?: {
      onError?: (error: unknown) => void
      onFinally?: () => void
    },
  ): number {
    const token = ++generation
    const ctx: YieldToken = { isCancelled: () => token !== generation }
    pendingTask = () => {
      if (ctx.isCancelled()) return
      void (async () => {
        try {
          await yieldToMainThread()
          if (ctx.isCancelled()) return
          await task(ctx)
        }
        catch (failure) {
          if (!ctx.isCancelled()) handlers?.onError?.(failure)
        }
        finally {
          if (!ctx.isCancelled()) handlers?.onFinally?.()
        }
      })()
    }
    timer.start()
    return token
  }

  return {
    isCancelled: (token: number) => token !== generation,
    cancel,
    run,
  }
}

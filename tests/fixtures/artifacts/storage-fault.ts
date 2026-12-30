/**
 * Preload for a real command. It reports a full disk, or kills this process with SIGKILL at one
 * exact write, so a test does not have to race the publisher.
 */
import { mock } from 'bun:test'
import * as filesystem from 'node:fs/promises'

const real = { ...filesystem }
const fault = process.env.DRONE_STORAGE_FAULT ?? ''
const exclusive = (flags: unknown) => flags === 'wx' || (typeof flags === 'number' && (flags & filesystem.constants.O_EXCL) !== 0)
const stop = () => { process.kill(process.pid, 'SIGKILL') }

mock.module('node:fs/promises', () => {
  const replaced = {
    ...real,
    async statfs(path: string) {
      const stats = await real.statfs(path)
      return fault === 'full' ? Object.assign(stats, { bavail: 0 }) : stats
    },
    async open(...args: Parameters<typeof real.open>) {
      if (fault.startsWith('open:') && exclusive(args[1]) && String(args[0]).endsWith(fault.slice(5))) stop()
      return real.open(...args)
    },
    async link(...args: Parameters<typeof real.link>) {
      if (fault === 'before-manifest') stop()
      await real.link(...args)
      if (fault === 'after-manifest') stop()
    },
  }
  return { ...replaced, default: replaced }
})

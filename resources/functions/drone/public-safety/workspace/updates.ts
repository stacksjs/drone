import { randomUUID } from 'node:crypto'
import { processSingleton } from '@stacksjs/actions/runtime'
import { enqueueAfterCommit } from '@stacksjs/database/runtime'
import { emit } from '@stacksjs/realtime/emit'
import { getServer } from '@stacksjs/realtime/server-instance'
import { getReplayBuffer } from '@stacksjs/realtime/replay-buffer'

const processChannel = processSingleton('@stacksjs/drone:public-safety-workspace-channel', () => randomUUID())
export function workspaceRefreshChannel(incidentId: number): string {
  if (!Number.isSafeInteger(incidentId) || incidentId < 1) throw new RangeError('Invalid workspace incident identity')
  return `private-incident-workspace.${processChannel}.${incidentId}`
}
export function isChannelBuffered(channel: string): boolean {
  const bare = channel.replace(/^(?:private|presence)-/, '')
  const matches = (pattern: string, name: string) => pattern === '*' || pattern === name || (pattern.endsWith('.*') && name.startsWith(pattern.slice(0, -1)))
  return Boolean(getReplayBuffer()?.channels.some(pattern => matches(pattern, channel) || matches(pattern, bare)))
}

/** Called inside the actual mutating transaction; no credential, SQL or private content is captured. */
export function queueIncidentWorkspaceRefresh(incidentId: number): void {
  const channel = workspaceRefreshChannel(incidentId)
  enqueueAfterCommit(() => {
    try {
      if (!isChannelBuffered(channel) && getServer()) emit(channel, 'refresh', { refresh: true })
    }
    catch { /* A hint cannot change a committed outcome. Periodic reads repair missed delivery. */ }
  })
}

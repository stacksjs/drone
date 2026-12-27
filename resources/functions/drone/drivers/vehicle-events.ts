import type { MavlinkFrame } from '../mavlink'
import type { VehicleMessageSeverity } from './vehicle-messages'
import { messageView } from './messages'
import { vehicleMessageSeverities } from './vehicle-messages'

export const vehicleEventLimits = Object.freeze({ retained: 128, missing: 32, attempts: 3, retryMs: 500, waitMs: 2000 })

/**
 * One numbered event. Its wording and argument layout live in metadata built with that exact firmware,
 * so this reports the number and the raw arguments instead of guessing a sentence.
 */
export interface VehicleEvent {
  /** Rises with every arrival. A recovered event arrives later than its neighbours. */
  arrival: number
  /** The vehicle's own counter. It wraps at 65535. */
  sequence: number
  id: number
  /** `protocol` marks reports meant for software, such as the arming check summary. */
  severity: VehicleMessageSeverity | 'protocol'
  bootMs: number
  arguments: Uint8Array
  receivedAtMs: number
}

/** `lost` events were announced but never arrived. `discarded` ones arrived and made room. */
export interface VehicleEventCounts { received: number, waiting: number, lost: number, discarded: number }

/** The ID PX4 derives from an event's name in its source, such as `commander_armed_by`. */
export function px4EventId(name: string) {
  if (!/^[\w-]{1,100}$/.test(name)) throw new TypeError('Invalid event name')
  let hash = 0x811C9DC5
  for (const character of name) hash = Math.imul(hash ^ character.charCodeAt(0), 0x1000193) >>> 0
  return (hash & 0xFFFFFF) + 0x1000000 // Component 1, the autopilot.
}

const step = (from: number, to: number) => (to - from) & 0xFFFF

/** Bounded event log that notices gaps. `request` asks again, and is absent on a receive-only link. */
export function createVehicleEventLog(request?: (payload: Uint8Array) => void, target: { systemId: number, componentId: number } = { systemId: 1, componentId: 1 }) {
  const events: VehicleEvent[] = [], missing = new Map<number, { sinceMs: number, attempts: number, nextRetryAtMs: number }>()
  let next: number | null = null, lastResetSequence: number | null = null, arrival = 0, lost = 0, discarded = 0

  function expect(until: number, atMs: number) {
    const gap = step(next!, until)
    // Only the newest part of a long gap can still be recovered.
    const kept = Math.min(gap, vehicleEventLimits.missing)
    lost += gap - kept
    for (let i = gap - kept; i < gap; i++) missing.set((next! + i) & 0xFFFF, { sinceMs: atMs, attempts: 0, nextRetryAtMs: -Infinity })
    while (missing.size > vehicleEventLimits.missing) giveUp(missing.keys().next().value!)
    next = until
  }
  function giveUp(sequence: number) { if (missing.delete(sequence)) lost++ }
  function record(event: VehicleEvent) {
    events.push(event)
    if (events.length <= vehicleEventLimits.retained) return
    // Software reports go first, then the least urgent, then the oldest.
    const rank = ({ severity }: VehicleEvent) => severity === 'protocol' ? vehicleMessageSeverities.length : vehicleMessageSeverities.indexOf(severity)
    const drop = events.reduce((worst, item) => rank(item) > rank(worst) ? item : worst)
    events.splice(events.indexOf(drop), 1)
    discarded++
  }

  return {
    receive(frame: MavlinkFrame, atMs: number) {
      const view = messageView(frame), bytes = frame.payload
      if (frame.id === 413) {
        if (bytes[4] === 245 && bytes[5] === 191) {
          const seq = view.getUint16(0, true)
          giveUp(seq)
          const reason = bytes[6]
          if (reason === 0 || reason === 1) {
            const oldest = view.getUint16(2, true)
            for (const pendingSeq of [...missing.keys()]) {
              if (pendingSeq !== oldest && step(pendingSeq, oldest) < 0x8000) giveUp(pendingSeq)
            }
          }
        }
        return
      }
      if (frame.id === 411) {
        const latest = view.getUint16(0, true), after = (latest + 1) & 0xFFFF
        if (bytes[2]! & 1) {
          if (lastResetSequence === latest && (next === latest || next === after)) return
          // Ignore delayed/reordered RESET packets whose sequence we already moved past shortly after.
          if (next !== null && step(latest, next) > 0 && step(latest, next) <= 16) return
          // The vehicle started counting again. PX4 announces its first event just before sending it.
          for (const sequence of [...missing.keys()]) giveUp(sequence)
          next = latest
          lastResetSequence = latest
          return
        }
        lastResetSequence = null
        if (next === after) return
        // Events from before this session are not lost, only unseen.
        if (next === null) next = after
        else if (step(next, after) < 0x8000) expect(after, atMs)
        return
      }
      if (frame.id !== 410) return
      const sequence = view.getUint16(8, true)
      next ??= sequence
      if (step(next, sequence) < 0x8000) {
        expect(sequence, atMs)
        next = (sequence + 1) & 0xFFFF
        if (lastResetSequence !== null && step(lastResetSequence, next) > 1) lastResetSequence = null
      }
      else if (!missing.delete(sequence)) return // A repeat.
      const forUs = (bytes[10] === 0 || bytes[10] === 191) && (bytes[11] === 0 || bytes[11] === 245)
      const level = bytes[12]! & 15, severity = level === 8 ? 'protocol' as const : vehicleMessageSeverities[level]
      if (!forUs || !severity) return
      record({ arrival: ++arrival, sequence, id: view.getUint32(0, true), severity, bootMs: view.getUint32(4, true), arguments: bytes.slice(13, 53), receivedAtMs: atMs })
    },
    /** Asks again for the oldest ready gap, or stops waiting for expired gaps. */
    tick(nowMs: number, writable: boolean) {
      if (!missing.size) return
      if (!request) { for (const [sequence, gap] of [...missing]) if (nowMs - gap.sinceMs >= vehicleEventLimits.waitMs) giveUp(sequence); return }
      const maxWritableAgeMs = vehicleEventLimits.waitMs + vehicleEventLimits.attempts * vehicleEventLimits.retryMs
      for (const [sequence, gap] of [...missing]) {
        if ((gap.attempts >= vehicleEventLimits.attempts && nowMs >= gap.nextRetryAtMs) || nowMs - gap.sinceMs >= maxWritableAgeMs) giveUp(sequence)
      }
      if (!writable) return
      let first: number | undefined
      for (const [sequence, gap] of missing) {
        if (nowMs >= gap.nextRetryAtMs) { first = sequence; break }
      }
      if (first === undefined) return
      // One request covers a contiguous run of ready missing events so stalled earlier gaps cannot starve newer ones.
      let after = first
      for (let gap = missing.get(after); gap && nowMs >= gap.nextRetryAtMs; gap = missing.get(after)) {
        gap.attempts++
        gap.nextRetryAtMs = nowMs + vehicleEventLimits.retryMs
        after = (after + 1) & 0xFFFF
        if (after === 0) break
      }
      const payload = new Uint8Array(6), view = new DataView(payload.buffer)
      view.setUint16(0, first, true); view.setUint16(2, (after - 1) & 0xFFFF, true)
      payload.set([target.systemId, target.componentId], 4)
      request(payload)
    },
    /** Events that arrived after `arrival`, in arrival order. */
    since(after = 0): VehicleEvent[] { return events.filter(event => event.arrival > after).map(event => ({ ...event, arguments: event.arguments.slice() })) },
    counts: (): VehicleEventCounts => ({ received: arrival, waiting: missing.size, lost, discarded }),
  }
}

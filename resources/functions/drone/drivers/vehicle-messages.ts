import type { MavlinkFrame } from '../mavlink'

/** MAV_SEVERITY, most urgent first. */
export const vehicleMessageSeverities = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'] as const
export type VehicleMessageSeverity = typeof vehicleMessageSeverities[number]
export const vehicleMessageLimits = Object.freeze({ retained: 64, chunks: 8, unfinished: 4, chunkWaitMs: 2000 })

/**
 * Text the autopilot wrote for its operator, such as a failed arming check. It is untrusted display
 * text: never match it to decide what to do, because either firmware may reword it.
 */
export interface VehicleMessage {
  /** Rises with every arrival, including a repeat, so a reader can ask for what is new. */
  sequence: number
  severity: VehicleMessageSeverity
  text: string
  /** False when part of a long message never arrived. The text then says where. */
  complete: boolean
  count: number
  firstAtMs: number
  lastAtMs: number
}

interface Unfinished { severity: number, parts: (string | undefined)[], total: number | null, atMs: number }

/** Bounded log of STATUSTEXT, including MAVLink 2 messages sent in pieces. */
export function createVehicleMessageLog() {
  const messages: VehicleMessage[] = [], unfinished = new Map<number, Unfinished>(), finished = new Map<number, number>()
  let sequence = 0, discarded = 0

  function record(severity: number, raw: string, complete: boolean, atMs: number) {
    // Only printable ASCII is defined, so a control character cannot reach a terminal.
    // PX4 ends a text with a tab when it also sends the notice as an event.
    const text = raw.replace(/[\t\r\n]/g, ' ').replace(/[^\x20-\x7E]/g, '\uFFFD').trim(), name = vehicleMessageSeverities[severity]!
    if (!text) return
    sequence++
    const known = messages.find(message => message.severity === name && message.text === text && message.complete === complete)
    if (known) { known.sequence = sequence; known.count++; known.lastAtMs = atMs; return }
    messages.push({ sequence, severity: name, text, complete, count: 1, firstAtMs: atMs, lastAtMs: atMs })
    if (messages.length <= vehicleMessageLimits.retained) return
    // Drop the oldest of the least urgent, so routine notices cannot push out an emergency.
    const rank = (message: VehicleMessage) => vehicleMessageSeverities.indexOf(message.severity)
    const drop = messages.reduce((worst, message) => rank(message) > rank(worst) || rank(message) === rank(worst) && message.sequence < worst.sequence ? message : worst)
    messages.splice(messages.indexOf(drop), 1)
    discarded++
  }

  function finish(id: number, atMs: number) {
    const { severity, parts, total } = unfinished.get(id)!
    unfinished.delete(id)
    const complete = total !== null && Array.from({ length: total }, (_, i) => parts[i]).every(part => part !== undefined)
    const joined = Array.from({ length: total ?? parts.length }, (_, i) => parts[i] ?? ' [missing] ').join('')
    if (complete) {
      finished.delete(id)
      finished.set(id, atMs)
      while (finished.size > 16) finished.delete(finished.keys().next().value!)
    }
    record(severity, total === null ? `${joined} [missing]` : joined, complete, atMs)
  }

  /** Ends messages whose missing pieces are no longer expected. */
  function tick(nowMs: number) {
    for (const [id, entry] of unfinished) if (nowMs - entry.atMs >= vehicleMessageLimits.chunkWaitMs) finish(id, nowMs)
    for (const [id, atMs] of finished) if (nowMs - atMs >= vehicleMessageLimits.chunkWaitMs) finished.delete(id)
  }

  return {
    tick,
    receive(frame: MavlinkFrame, atMs: number) {
      const severity = frame.payload[0]!
      if (frame.id !== 253 || severity >= vehicleMessageSeverities.length) return
      tick(atMs)
      const field = frame.payload.subarray(1, 51), end = field.indexOf(0)
      const text = String.fromCharCode(...field.subarray(0, end < 0 ? 50 : end))
      // MAVLink 2 drops trailing zero bytes, so an unchunked message can lack its ID.
      const id = (frame.payload[51] ?? 0) + (frame.payload[52] ?? 0) * 256, chunk = frame.payload[53] ?? 0
      if (id === 0) return record(severity, text, true, atMs)
      if (chunk >= vehicleMessageLimits.chunks) return
      // A repeated last piece must not start a second, broken copy.
      const completedAt = finished.get(id)
      if (completedAt !== undefined && atMs - completedAt < vehicleMessageLimits.chunkWaitMs) return
      let entry = unfinished.get(id)
      // The sender reused an ID for a different message.
      if (entry && (entry.severity !== severity || entry.parts[chunk] !== undefined && entry.parts[chunk] !== text)) { finish(id, atMs); entry = undefined }
      if (!entry) {
        if (unfinished.size >= vehicleMessageLimits.unfinished) finish(unfinished.keys().next().value!, atMs)
        entry = { severity, parts: [], total: null, atMs }
        unfinished.set(id, entry)
      }
      entry.parts[chunk] = text
      entry.atMs = atMs
      // Only the last piece is shorter than the field, or fills the maximum chunk index.
      // Never truncate higher-indexed chunks that already arrived out of order.
      if (end >= 0) {
        const candidateTotal = chunk + 1
        if (candidateTotal >= entry.parts.length && (entry.total === null || candidateTotal > entry.total)) entry.total = candidateTotal
      }
      else if (chunk === vehicleMessageLimits.chunks - 1) entry.total = vehicleMessageLimits.chunks
      if (entry.total !== null && entry.parts.length <= entry.total && entry.parts.slice(0, entry.total).filter(part => part !== undefined).length === entry.total) finish(id, atMs)
    },
    /** Messages that arrived or repeated after `sequence`, oldest first. */
    since(after = 0): VehicleMessage[] { return messages.filter(message => message.sequence > after).sort((a, b) => a.sequence - b.sequence).map(message => ({ ...message })) },
    get discarded() { return discarded },
  }
}

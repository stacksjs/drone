/**
 * Camera command acknowledgements, clock mapping and SMPTE timecode for a payload camera.
 *
 * Commands carry a sequence number. A command not acknowledged within `ackDeadlineMs` is resent
 * with the same sequence, so the camera can execute it once and answer every copy with that one
 * result. After `maxAttempts` the command is `unconfirmed`, not failed: an earlier copy may have
 * run with only its acknowledgement lost, so the shot must not assume either outcome. Every
 * acknowledgement carries the camera's own clock. Each round trip bounds the camera clock offset to
 * within half its duration, so the clock map is fitted on the fastest round trips (offset, plus
 * drift by least squares once they span `minimumDriftSpanMs`) and reports a mapped time with the
 * bound its round trips support as uncertainty, wider the further a reading lies from them. Vehicle times are the owned monotonic clock in milliseconds.
 */
export const cameraCommandPolicy = Object.freeze({
  ackDeadlineMs: 150,
  maxAttempts: 4,
  /** Round trips kept for the clock map. */
  clockSamples: 256,
  /** Fraction of the fastest kept round trips used for the fit. */
  clockFastFraction: 0.25,
  /**
   * Fit drift only when the fast samples span this long. Over a shorter span round-trip jitter
   * swamps the drift, and an offset alone maps better.
   */
  minimumDriftSpanMs: 60000,
  /** Fastest rate error assumed between the two clocks while drift is not fitted. Crystal clocks stay well inside it. */
  maximumDriftPpm: 100,
})
export interface CameraCommandPolicy {
  readonly ackDeadlineMs: number
  readonly maxAttempts: number
  readonly clockSamples: number
  readonly clockFastFraction: number
  readonly minimumDriftSpanMs: number
  /** Defaults to 100. */
  readonly maximumDriftPpm?: number
}

/** `time-sync` does nothing at the camera; its acknowledgement only feeds the clock map. */
export type CameraCommandKind = 'start-recording' | 'stop-recording' | 'trigger-still' | 'time-sync'
const validCameraCommandKinds: readonly CameraCommandKind[] = ['start-recording', 'stop-recording', 'trigger-still', 'time-sync']

export interface CameraCommandRecord {
  sequence: number
  kind: CameraCommandKind
  issuedAtMs: number
  attempts: number[]
  state: 'pending' | 'acknowledged' | 'unconfirmed'
  acknowledgedAtMs: number | null
  /** The camera clock and, for captures, the capture timecode the acknowledgement reported. */
  cameraClockUs: number | null
  captureTimecode: string | null
  roundTripMs: number | null
}

export interface CameraAcknowledgement { sequence: number, cameraClockUs: number, captureTimecode?: string }

const maxRetainedCameraRecords = 4096

export function createCameraCommandLink(policy: CameraCommandPolicy = cameraCommandPolicy) {
  if (!policy || typeof policy !== 'object'
    || !Number.isFinite(policy.ackDeadlineMs) || policy.ackDeadlineMs <= 0
    || !Number.isSafeInteger(policy.maxAttempts) || policy.maxAttempts < 1
    || !Number.isSafeInteger(policy.clockSamples) || policy.clockSamples < 2
    || !Number.isFinite(policy.clockFastFraction) || policy.clockFastFraction <= 0 || policy.clockFastFraction > 1
    || !Number.isFinite(policy.minimumDriftSpanMs) || policy.minimumDriftSpanMs < 0
    || policy.maximumDriftPpm !== undefined && (!Number.isFinite(policy.maximumDriftPpm) || policy.maximumDriftPpm < 0 || policy.maximumDriftPpm > 10000)) {
    throw new RangeError('Invalid camera command policy')
  }
  const cfg = Object.freeze({
    ackDeadlineMs: policy.ackDeadlineMs,
    maxAttempts: policy.maxAttempts,
    clockSamples: policy.clockSamples,
    clockFastFraction: policy.clockFastFraction,
    minimumDriftSpanMs: policy.minimumDriftSpanMs,
    maximumDriftPpm: policy.maximumDriftPpm ?? cameraCommandPolicy.maximumDriftPpm,
  })
  const records = new Map<number, CameraCommandRecord>()
  const pending = new Set<number>()
  const settledOrder: number[] = []
  let settledHead = 0
  const clock: { sentAtMs: number, receivedAtMs: number, cameraClockUs: number }[] = []
  let sequence = 0, lastAtMs = -Infinity
  const rejected = { unknown: 0, duplicate: 0, late: 0 }
  const advance = (nowMs: number) => {
    if (!Number.isFinite(nowMs) || nowMs < 0 || nowMs < lastAtMs) throw new RangeError('Camera link time must be non-negative and must not go backwards')
    lastAtMs = nowMs
  }
  const markSettled = (seq: number) => {
    settledOrder.push(seq)
    while (records.size > maxRetainedCameraRecords && settledHead < settledOrder.length) {
      records.delete(settledOrder[settledHead++]!)
    }
    if (settledHead >= 256 && settledHead * 2 >= settledOrder.length) {
      settledOrder.splice(0, settledHead)
      settledHead = 0
    }
  }
  const pruneSettled = () => {
    while (records.size > maxRetainedCameraRecords && settledHead < settledOrder.length) {
      records.delete(settledOrder[settledHead++]!)
    }
    if (settledHead >= 256 && settledHead * 2 >= settledOrder.length) {
      settledOrder.splice(0, settledHead)
      settledHead = 0
    }
  }

  /**
   * Camera minus vehicle clock at `atMs`, from every kept round trip. Each one bounds the offset at
   * its own time, and that bound widens by the assumed drift with distance from `atMs`.
   */
  function offsetAt(atMs: number): { offsetMs: number, uncertaintyMs: number } | null {
    let low = -Infinity, high = Infinity
    for (const s of clock) {
      const cameraMs = s.cameraClockUs / 1000
      const drift = Math.max(Math.abs(atMs - s.sentAtMs), Math.abs(atMs - s.receivedAtMs)) * cfg.maximumDriftPpm / 1e6
      low = Math.max(low, cameraMs - s.receivedAtMs - drift)
      high = Math.min(high, cameraMs - s.sentAtMs + drift)
    }
    return low <= high ? { offsetMs: (low + high) / 2, uncertaintyMs: (high - low) / 2 } : null
  }
  /** Least-squares camera = a + b * vehicle over the fastest round trips, with their midpoints. */
  function clockMap() {
    if (clock.length < 2) return null
    const fast = [...clock].sort((x, y) => (x.receivedAtMs - x.sentAtMs) - (y.receivedAtMs - y.sentAtMs)).slice(0, Math.max(2, Math.ceil(clock.length * cfg.clockFastFraction)))
    const points = fast.map(s => ({ vehicleMs: (s.sentAtMs + s.receivedAtMs) / 2, cameraMs: s.cameraClockUs / 1000 }))
    const mx = points.reduce((t, p) => t + p.vehicleMs, 0) / points.length, my = points.reduce((t, p) => t + p.cameraMs, 0) / points.length
    const sxx = points.reduce((t, p) => t + (p.vehicleMs - mx) ** 2, 0)
    const fromMs = Math.min(...points.map(p => p.vehicleMs)), toMs = Math.max(...points.map(p => p.vehicleMs)), spanMs = toMs - fromMs
    const drifting = spanMs >= cfg.minimumDriftSpanMs && sxx > 0
    const rate = drifting ? points.reduce((t, p) => t + (p.vehicleMs - mx) * (p.cameraMs - my), 0) / sxx : 1
    if (!Number.isFinite(rate) || rate <= 0) return null
    const bounded = drifting ? null : offsetAt(mx)
    if (bounded) return { ...bounded, rate, samples: clock.length, fromMs, toMs, drifting }
    const minHalfRttMs = Math.min(...fast.map(s => (s.receivedAtMs - s.sentAtMs) / 2))
    const offsetMs = my - rate * mx
    const maxResidualMs = Math.max(...points.map(p => Math.abs(p.cameraMs - (offsetMs + rate * p.vehicleMs))))
    return { offsetMs, rate, uncertaintyMs: Math.max(minHalfRttMs, maxResidualMs), samples: fast.length, fromMs, toMs, drifting }
  }

  return {
    send(kind: CameraCommandKind, nowMs: number): CameraCommandRecord {
      if (!validCameraCommandKinds.includes(kind)) throw new RangeError('Invalid camera command kind')
      advance(nowMs)
      if (pending.size >= maxRetainedCameraRecords) throw new RangeError('Too many pending camera commands')
      const record: CameraCommandRecord = { sequence: ++sequence, kind, issuedAtMs: nowMs, attempts: [nowMs], state: 'pending', acknowledgedAtMs: null, cameraClockUs: null, captureTimecode: null, roundTripMs: null }
      records.set(record.sequence, record)
      pending.add(record.sequence)
      pruneSettled()
      return { ...record, attempts: [...record.attempts] }
    },
    /** Commands to resend now, each with its original sequence. Commands out of attempts fail. */
    tick(nowMs: number): CameraCommandRecord[] {
      advance(nowMs)
      const resend: CameraCommandRecord[] = []
      for (const seq of [...pending]) {
        const record = records.get(seq)
        if (!record || record.state !== 'pending') { pending.delete(seq); continue }
        if (nowMs - record.attempts.at(-1)! < cfg.ackDeadlineMs) continue
        if (record.attempts.length >= cfg.maxAttempts) { record.state = 'unconfirmed'; pending.delete(seq); markSettled(seq); continue }
        record.attempts.push(nowMs)
        resend.push({ ...record, attempts: [...record.attempts] })
      }
      return resend
    },
    acknowledge(ack: CameraAcknowledgement, nowMs: number): 'accepted' | 'duplicate' | 'late' | 'unknown' {
      advance(nowMs)
      const record = records.get(ack?.sequence)
      const validTimecode = ack?.captureTimecode === undefined || (
        typeof ack.captureTimecode === 'string'
        && (() => {
          const match = /^(\d{2}):(\d{2}):(\d{2})([:;])(\d{2})$/.exec(ack.captureTimecode)
          if (!match) return false
          const [h, m, s, f] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[5])]
          const dropFrame = match[4] === ';'
          if (h >= 24 || m >= 60 || s >= 60) return false
          if (dropFrame) return f < 30 && !(s === 0 && m % 10 !== 0 && f < 2)
          return f < 60
        })()
      )
      if (!record || !Number.isFinite(ack.cameraClockUs) || ack.cameraClockUs < 0 || !validTimecode) { rejected.unknown++; return 'unknown' }
      if (record.state === 'acknowledged') { rejected.duplicate++; return 'duplicate' }
      if (record.state === 'unconfirmed') { rejected.late++; return 'late' }
      // The acknowledgement answers the latest attempt; earlier attempts cannot be told apart.
      const sentAtMs = record.attempts.at(-1)!
      Object.assign(record, { state: 'acknowledged', acknowledgedAtMs: nowMs, cameraClockUs: ack.cameraClockUs, captureTimecode: ack.captureTimecode ?? null, roundTripMs: nowMs - sentAtMs })
      pending.delete(record.sequence)
      markSettled(record.sequence)
      // Only an unambiguous first-attempt round trip bounds the clock offset.
      if (record.attempts.length === 1) {
        clock.push({ sentAtMs, receivedAtMs: nowMs, cameraClockUs: ack.cameraClockUs })
        if (clock.length > cfg.clockSamples) clock.shift()
      }
      return 'accepted'
    },
    /** Vehicle monotonic time of a camera clock reading, with its uncertainty. */
    vehicleTimeOf(cameraClockUs: number): { vehicleMs: number, uncertaintyMs: number } | null {
      if (!Number.isFinite(cameraClockUs) || cameraClockUs < 0) return null
      const map = clockMap()
      if (!map) return null
      const vehicleMs = (cameraClockUs / 1000 - map.offsetMs) / map.rate
      const local = map.drifting ? null : offsetAt(vehicleMs)
      if (local) return { vehicleMs: cameraClockUs / 1000 - local.offsetMs, uncertaintyMs: local.uncertaintyMs }
      // Outside the fitted span an error in the rate keeps growing.
      const outsideMs = Math.max(0, map.fromMs - vehicleMs, vehicleMs - map.toMs), spanMs = map.toMs - map.fromMs
      const rateError = map.drifting && spanMs > 0 ? 2 * map.uncertaintyMs / spanMs : cfg.maximumDriftPpm / 1e6
      return { vehicleMs, uncertaintyMs: (map.uncertaintyMs + outsideMs * rateError) / map.rate }
    },
    clockMap,
    records: () => [...records.values()].map(r => ({ ...r, attempts: [...r.attempts] })),
    rejected: () => ({ ...rejected }),
  }
}

export type TimecodeRate = 24 | 25 | 30 | 50 | 60 | '29.97df'

const validTimecodeRates: readonly TimecodeRate[] = [24, 25, 30, 50, 60, '29.97df']
function assertTimecodeRate(rate: TimecodeRate) {
  if (!validTimecodeRates.includes(rate)) throw new RangeError('Invalid timecode frame rate')
}

/** SMPTE timecode for a frame count; 29.97 drop-frame skips frames 0 and 1 of each minute but every tenth. */
export function frameToTimecode(frame: number, rate: TimecodeRate): string {
  assertTimecodeRate(rate)
  if (!Number.isSafeInteger(frame) || frame < 0) throw new RangeError('Invalid frame count')
  const pad = (n: number) => String(n).padStart(2, '0')
  if (rate === '29.97df') {
    const tens = Math.floor(frame / 17982), rest = frame % 17982
    const nominal = frame + 18 * tens + (rest < 2 ? 0 : 2 * Math.floor((rest - 2) / 1798))
    return `${pad(Math.floor(nominal / 108000) % 24)}:${pad(Math.floor(nominal / 1800) % 60)}:${pad(Math.floor(nominal / 30) % 60)};${pad(nominal % 30)}`
  }
  return `${pad(Math.floor(frame / (rate * 3600)) % 24)}:${pad(Math.floor(frame / (rate * 60)) % 60)}:${pad(Math.floor(frame / rate) % 60)}:${pad(frame % rate)}`
}

export function timecodeToFrame(timecode: string, rate: TimecodeRate): number {
  assertTimecodeRate(rate)
  const match = /^(\d{2}):(\d{2}):(\d{2})([:;])(\d{2})$/.exec(timecode)
  if (!match || (match[4] === ';') !== (rate === '29.97df')) throw new RangeError('Invalid timecode')
  const [h, m, s, f] = [match[1], match[2], match[3], match[5]].map(Number) as [number, number, number, number]
  const nominal = rate === '29.97df' ? 30 : rate
  if (h > 23 || m > 59 || s > 59 || f >= nominal || (rate === '29.97df' && s === 0 && f < 2 && m % 10 !== 0)) throw new RangeError('Invalid timecode')
  const minutes = 60 * h + m
  return (3600 * h + 60 * m + s) * nominal + f - (rate === '29.97df' ? 2 * (minutes - Math.floor(minutes / 10)) : 0)
}

/** Frames per second as a real number. */
export const timecodeFps = (rate: TimecodeRate) => {
  assertTimecodeRate(rate)
  return rate === '29.97df' ? 30000 / 1001 : rate
}

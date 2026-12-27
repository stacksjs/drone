import type { MavlinkFrame } from '../mavlink'
import type { AutopilotDriverId } from './profiles'
import type { GeofenceRegion, RallyPoint } from './plan-items'
import type { ComponentMetadataSource } from './vehicle-descriptions'
import { parseComponentMetadata } from './vehicle-descriptions'
import type { DriverCapabilities, DriverHome, DriverMessageInterval, DriverMissionProgress, DriverParameter, LocationCommand, ParameterType } from './messages'
import type { MissionItem, StoredMissionItem } from './mission-items'
import type { MavlinkSigningOptions } from './signing'
import { createMavlinkSigning } from './signing'
import { decodeAutopilotMode, driverProfiles } from './profiles'
import type { DriverClockOffset, DriverDate, DriverLog } from './vehicle-services'
import type { DriverFile, DriverFilePart, FileRequest } from './vehicle-files'
import { endOfFile, filePath, fileOperations, fileRefusal, fileRequestPayload, parseFileEntries, parseFileReply, vehicleFileLimits as files } from './vehicle-files'
import { clockRequestPayload, datePayload, firstLogId, logDataPayload, logListPayload, parseClock, parseDate, parseLogData, parseLogEntry, vehicleDate, vehicleServiceLimits as services } from './vehicle-services'
import type { VehicleMessage } from './vehicle-messages'
import { createVehicleMessageLog } from './vehicle-messages'
import { correctionLimits, correctionPackets, parseCorrectionFrame } from './corrections'
import type { GimbalAttitude, GimbalControl, GimbalOutput, GimbalTarget } from './gimbal'
import { gimbalCommand, gimbalControlCommand, gimbalNumber, gimbalPayload, parseGimbalAttitude, parseGimbalControl, parseGimbalOutput } from './gimbal'
import type { VehicleEvent } from './vehicle-events'
import { createVehicleEventLog } from './vehicle-events'
import type { AutopilotModeName, ConfirmedVehicleState, LandedState } from './vehicle-state'
import { modeRequest, parseLandedState, unsafeCommand, vehicleStateLimits as stateLimits } from './vehicle-state'
import { missionItemPayload, missionItems, parseMissionItem, samePlan } from './mission-items'
import { fenceItems, fenceRegions, parsePlanItem, planItemPayload, rallyItems, rallyPoints } from './plan-items'
import { regionsBrokenAt } from './route-fence'
import { commandPayload, driverProtocolLimits as limits, locationCommandPayload, messageView, missionAckPayload, missionCountPayload, parameterBytes, parameterId, parameterResponsePrefix, parseCapabilities, parseHome, parseMessageInterval, parseMissionProgress, parseParameter, readParameterIndexPayload, readParameterPayload, sameHome, setParameterPayload, signingSetupPayload } from './messages'
export type DriverErrorCode = 'read-only' | 'busy' | 'unavailable' | 'timeout' | 'cancelled' | 'rejected' | 'invalid-response' | 'ambiguous' | 'closed' | 'transport-lost'
export class DriverProtocolError extends Error {
  constructor(public readonly code: DriverErrorCode, message: string) { super(message); this.name = 'DriverProtocolError' }
}
export interface DriverOperationOptions { signal?: AbortSignal }
/**
 * The plan this session transferred. PX4 gives each plan an ID and streams it. ArduPilot does not,
 * so `changed` stays null there until `checkPlan` finds an edit. `checkedAtMs` is the last time the
 * stored plan was read back and matched.
 */
export interface DriverPlan { count: number, id: number | null, changed: boolean | null, checkedAtMs?: number }
export interface CommandAcknowledgement { command: number, result: 0, progress: number | null, executionConfirmed: false }
/** The three plans a vehicle stores, by their MAV_MISSION_TYPE. */
const planTypes = { mission: 0, fence: 1, rally: 2 } as const
type PlanKind = keyof typeof planTypes
const isPlan = (key: string): key is PlanKind => Object.hasOwn(planTypes, key)
interface Pending {
  key: string
  deadline: number
  due: number
  attempts: number
  retryMs: number
  inProgress: boolean
  resend: (confirmation: number) => void
  receive: (frame: MavlinkFrame) => void
  /** Sees each heartbeat of the vehicle once a command that changes its state was accepted. */
  heartbeat?: () => void
  reject: (error: DriverProtocolError) => void
  cleanup: () => void
  /** Tells the peer to stop sending when the operation ends without a result. */
  abandon?: () => void
  keys: Set<string>
}
interface Operation<T> {
  /** A slow answer can ask for a longer wait between its retries. */
  phase: (send: (confirmation: number) => void, retryMs?: number) => void
  receive: (callback: (frame: MavlinkFrame) => void) => void
  progress: () => void
  /** A streamed reply made progress. The hard deadline does not move. */
  alive: () => void
  success: (value: T) => void
  fail: (code: DriverErrorCode, message: string, uncertain?: boolean) => void
}

/** Poll-driven microservices. One transaction, one pinned source, no physical output path. */
export function createDriverProtocol(options: { driver: AutopilotDriverId, kind: 'sitl' | 'telemetry-only', systemId: number, componentId: number, now: () => number, transmit: (id: number, payload: Uint8Array) => void, uncertain?: readonly string[], signed?: { latest: () => bigint, writable: () => boolean } }) {
  const { driver, kind, systemId, componentId, now, transmit } = options
  if (!['ardupilot', 'px4'].includes(driver) || !['sitl', 'telemetry-only'].includes(kind) || ![systemId, componentId].every(id => Number.isInteger(id) && id > 0 && id <= 255)) throw new TypeError('Invalid protocol profile or target identity')
  let capabilities: DriverCapabilities | null = null, pending: Pending | null = null, terminal: DriverProtocolError | null = null, lastNow = -Infinity, heartbeatAt = -Infinity, nextHeartbeat = Infinity, plan: DriverPlan | null = null
  /**
   * ArduPilot announces a write of an unchanged default with the type of the enclosing group, which reads as a float.
   * The announcement carries the right value and can also arrive after the write has finished.
   */
  const writtenTypes = new Map<string, ParameterType>()
  const mistyped = (value: DriverParameter) => driver === 'ardupilot' && writtenTypes.has(value.id) && writtenTypes.get(value.id) !== value.type
  let armed = false, customMode = 0, planItems: readonly StoredMissionItem[] | null = null
  // Whether the vehicle has reported the transferred plan yet. Until then, a report can still describe the one before it.
  let planSeen = false
  let progress: DriverMissionProgress & { reportedAtMs: number } | null = null, reached: number | null = null
  let logs: Map<number, DriverLog> | null = null
  let lastReadAt = -Infinity, heartbeatExpired = false, nextIntroduction = -Infinity
  const vehicleMessages = createVehicleMessageLog()
  let correctionSequence = 0
  const vehicleEvents = createVehicleEventLog(kind === 'sitl' ? payload => emit(412, payload) : undefined, { systemId, componentId })
  const quarantine = new Set<string>()
  // Unknown outcomes from earlier sessions. Only the caller can settle these.
  const inherited = new Set(options.uncertain)
  if (inherited.size > 64 || [...inherited].some(key => typeof key !== 'string' || !/^(?:command:\d{1,5}|parameter:[\x21-\x7E]{1,16}|mission|fence|rally|date)$/.test(key))) throw new TypeError('Invalid uncertain transaction keys')
  const uncertainKey = (key: string) => quarantine.has(key) || inherited.has(key)
  let completedDownload: { kind: PlanKind, untilMs: number, count: number, matchesFinal: (frame: MavlinkFrame) => boolean } | null = null
  function end(error: DriverProtocolError, uncertain = true) {
    const p = pending
    if (!p) return
    if (isPlan(p.key)) completedDownload = null
    pending = null; p.cleanup()
    p.abandon?.()
    if (uncertain) { for (const key of p.keys) quarantine.add(key); if (quarantine.size >= 64) terminal = new DriverProtocolError('ambiguous', 'Too many ambiguous transactions; reconnect') }
    p.reject(error)
  }
  function close(code: DriverErrorCode = 'closed', message = 'Protocol session closed') { completedDownload = null; terminal ??= new DriverProtocolError(code, message); end(terminal) }
  function clock() {
    const t = now()
    if (!Number.isFinite(t) || t < 0 || t < lastNow) { close('transport-lost', 'Protocol clock invalid or reversed'); return null }
    lastNow = t
    return t
  }
  function emit(id: number, bytes: Uint8Array) {
    if (kind !== 'sitl' || terminal) return
    try { transmit(id, bytes) }
    catch (error) { close('transport-lost', error instanceof Error ? error.message : String(error)) }
  }
  function expireHeartbeat(message: string) {
    heartbeatExpired = true
    close('transport-lost', message)
  }
  function tick() {
    const t = clock()
    if (terminal || t === null) return
    vehicleMessages.tick(t)
    if (completedDownload && t >= completedDownload.untilMs) completedDownload = null
    if (heartbeatAt !== -Infinity && t - heartbeatAt > limits.heartbeatMs) { expireHeartbeat('Autopilot heartbeat expired'); return }
    if (kind === 'sitl' && capabilities && t >= nextHeartbeat) {
      const heartbeat = new Uint8Array(9); heartbeat.set([6, 8, 0, 4, 3], 4); emit(0, heartbeat); nextHeartbeat = t + 1000
    }
    // PX4 keeps its signing time from the day its key was set and only follows signed packets it
    // receives. Until it hears one after a restart, its own packets are too old to accept.
    if (kind === 'sitl' && options.signed && !capabilities && t >= nextIntroduction && options.signed.writable()) {
      nextIntroduction = t + (Number.isFinite(heartbeatAt) ? 1000 : 250)
      emit(111, clockRequestPayload(BigInt(Math.max(1, Math.round(t * 1e6)))))
    }
    vehicleEvents.tick(t, capabilities !== null)
    const p = pending
    if (!p) return
    if (t >= p.deadline) { end(new DriverProtocolError('timeout', 'Operation deadline expired; remote state may have changed')); return }
    if (t >= p.due) {
      if (p.inProgress || p.attempts >= limits.retries) { end(new DriverProtocolError('timeout', 'Response timeout; remote state may have changed')); return }
      p.attempts++; p.due = t + p.retryMs
      try { p.resend(p.attempts) }
      catch (error) { end(new DriverProtocolError('invalid-response', error instanceof Error ? error.message : String(error))) }
    }
  }
  let compositeLock: symbol | null = null
  function run<T>(key: string, operationOptions: DriverOperationOptions, setup: (o: Operation<T>) => void, discovery = false, lockToken?: symbol): Promise<T> {
    tick()
    if (kind !== 'sitl') return Promise.reject(new DriverProtocolError('read-only', 'Physical telemetry is receive-only'))
    if (terminal) return Promise.reject(terminal)
    if (operationOptions.signal?.aborted) return Promise.reject(new DriverProtocolError('cancelled', 'Operation cancelled before transmission'))
    if (pending || (compositeLock !== null && compositeLock !== lockToken)) return Promise.reject(new DriverProtocolError('busy', 'One protocol transaction is allowed at a time'))
    if (!Number.isFinite(heartbeatAt) || (!discovery && !capabilities)) return Promise.reject(new DriverProtocolError('unavailable', 'Fresh matching heartbeat and capability discovery required'))
    if (uncertainKey(key)) return Promise.reject(new DriverProtocolError('ambiguous', inherited.has(key) ? 'Reconcile this uncertain transaction from an earlier session first' : 'Earlier uncertain transaction requires a new session'))
    return new Promise<T>((resolve, reject) => {
      const signal = operationOptions.signal
      const abort = () => {
        if (isPlan(key) && pending === p) emit(47, missionAckPayload(15, systemId, componentId, planTypes[key]))
        end(new DriverProtocolError('cancelled', 'Cancelled locally; remote state may have changed'))
      }
      const p: Pending = { keys: new Set([key]), key, deadline: lastNow + limits.operationMs, due: Infinity, attempts: 0, retryMs: limits.retryMs, inProgress: false, resend: () => {}, receive: () => {}, reject, cleanup: () => signal?.removeEventListener('abort', abort) }
      pending = p
      signal?.addEventListener('abort', abort, { once: true })
      const ctx: Operation<T> = {
        phase(send, retryMs = limits.retryMs) { if (pending !== p) return; p.resend = send; p.attempts = 0; p.retryMs = retryMs; p.inProgress = false; p.due = lastNow + retryMs; send(0) },
        receive(callback) { p.receive = callback },
        progress() { p.inProgress = true; p.due = lastNow + limits.progressMs },
        alive() { p.attempts = 0; p.due = lastNow + p.retryMs },
        success(value) { if (pending !== p) return; pending = null; p.cleanup(); resolve(value) },
        fail(code, message, uncertain = true) { if (pending === p) end(new DriverProtocolError(code, message), uncertain) },
      }
      try { setup(ctx) }
      catch (error) { ctx.fail('invalid-response', error instanceof Error ? error.message : String(error)) }
    })
  }
  /** The result of an acknowledgement for this command and this client, or null for any other frame. */
  function acknowledged(frame: MavlinkFrame, command: number) {
    if (frame.id !== 77 || messageView(frame).getUint16(0, true) !== command) return null
    const targetSystem = frame.payload[8] ?? 0, targetComponent = frame.payload[9] ?? 0
    return (targetSystem !== 0 && targetSystem !== 245) || (targetComponent !== 0 && targetComponent !== 191) ? null : frame.payload[2]!
  }
  function commandStage<T>(o: Operation<T>, command: number, transmitCommand: (confirmation: number) => void, accepted: (ack: CommandAcknowledgement) => void) {
    if (uncertainKey(`command:${command}`)) return o.fail('ambiguous', 'Earlier command outcome requires a new session', false)
    pending!.keys.add(`command:${command}`)
    let progress: number | null = null
    o.receive(frame => {
      const result = acknowledged(frame, command)
      if (result === null) return
      if (result === 5) { const percent = frame.payload[3] ?? 0; if (percent > 100 && percent !== 255) return o.fail('invalid-response', 'Invalid command progress'); progress = percent === 255 ? null : percent; o.progress(); return }
      // 7 and 8 ask for the other command message. Resending would change the request.
      const reason = result === 7 ? ', COMMAND_LONG required' : result === 8 ? ', COMMAND_INT required' : ''
      if (result !== 0) { o.fail('rejected', `COMMAND_ACK rejected command ${command}, result ${result}${reason}`, false); return }
      accepted({ command, result: 0, progress, executionConfirmed: false })
    })
    o.phase(transmitCommand)
  }
  const long = (command: number, params: readonly number[]) => (confirmation: number) => emit(76, commandPayload(command, params, systemId, componentId, confirmation))
  const planAddressed = (f: MavlinkFrame, at: number, typeAt: number, kind: PlanKind) => f.payload[at] === 245 && f.payload[at + 1] === 191 && (f.payload[typeAt] ?? 0) === planTypes[kind]
  const requireMission = () => { if (!capabilities?.missionInt) throw new DriverProtocolError('unavailable', 'Peer has not advertised MISSION_INT') }
  const requirePlanKind = (kind: 'fence' | 'rally') => {
    requireMission()
    if (!capabilities?.[kind]) throw new DriverProtocolError('unavailable', `Peer has not advertised ${kind} plans`)
  }
  const requirePlan = () => {
    if (plan?.changed) throw new DriverProtocolError('unavailable', 'Another client changed the plan. Transfer it again before resuming')
  }
  // MAVLink 2 drops trailing zero bytes, so the end of an ID can be missing.
  const planId = (frame: MavlinkFrame, at: number) => [0, 1, 2, 3].reduce((id, i) => id + (frame.payload[at + i] ?? 0) * 256 ** i, 0) || null
  function upload(kind: PlanKind, count: number, item: (seq: number) => Uint8Array, operationOptions: DriverOperationOptions, lockToken?: symbol) {
    const type = planTypes[kind]
    return run<{ count: number, accepted: true }>(kind, operationOptions, o => {
      if (kind === 'mission') { plan = null; planItems = null; planSeen = false; progress = null; reached = null }
      completedDownload = null
      let next = 0
      o.receive(frame => {
        const v = messageView(frame)
        if ((frame.id === 51 || frame.id === 40) && planAddressed(frame, 2, 4, kind)) {
          const seq = v.getUint16(0, true)
          if (seq >= count || seq > next) { emit(47, missionAckPayload(13, systemId, componentId, type)); o.fail('invalid-response', `Out-of-order ${kind} upload request`); return }
          if (seq === next) { next++; o.phase(() => emit(73, item(seq))) }
          else emit(73, item(seq))
        }
        if (frame.id === 47 && planAddressed(frame, 0, 3, kind)) {
          if (frame.payload[2] !== 0) return o.fail('rejected', `MISSION_ACK result ${frame.payload[2]}`, false)
          if (next !== count) return // A premature ACK cannot commit an incomplete upload.
          const id = planId(frame, 4)
          if (kind === 'mission') plan = { count, id, changed: id === null ? null : false }
          o.success({ count, accepted: true })
        }
      })
      o.phase(() => emit(44, missionCountPayload(count, systemId, componentId, type)))
    }, false, lockToken)
  }
  function download<Item, Plan>(kind: PlanKind, parse: (frame: MavlinkFrame) => Item, build: (items: Item[]) => Plan, operationOptions: DriverOperationOptions, preservePlan = false) {
    const type = planTypes[kind]
    return run<Plan>(kind, operationOptions, o => {
      pending!.keys.clear()
      if (kind === 'mission' && !preservePlan) { plan = null; planItems = null }
      completedDownload = null
      let count: number | null = null, id: number | null = null
      const items: Item[] = []
      const request = () => emit(51, missionCountPayload(items.length, systemId, componentId, type))
      const finish = () => {
        // Validate the downloaded items before acknowledging completion or updating retained plan state.
        let built: Plan
        try { built = build(items) }
        catch (error) { return o.fail('invalid-response', error instanceof Error ? error.message : String(error), false) }
        const final = JSON.stringify(items.at(-1))
        completedDownload = { kind, untilMs: lastNow + limits.completionMs, count: items.length, matchesFinal: frame => JSON.stringify(parse(frame)) === final }
        emit(47, missionAckPayload(0, systemId, componentId, type))
        if (kind === 'mission') { plan = { count: items.length, id, changed: id === null ? null : false }; planSeen = false }
        o.success(built)
      }
      o.receive(frame => {
        const v = messageView(frame)
        if (frame.id === 47 && planAddressed(frame, 0, 3, kind) && frame.payload[2] !== 0) return o.fail('rejected', `MISSION_ACK result ${frame.payload[2]}`, false)
        if (frame.id === 44 && planAddressed(frame, 2, 4, kind)) {
          const n = v.getUint16(0, true)
          if (n > limits.missionItems || (count !== null && (n !== count || planId(frame, 5) !== id))) return o.fail('invalid-response', 'Mission count invalid or changed')
          if (count !== null) return
          count = n; id = planId(frame, 5)
          if (count === 0) finish(); else o.phase(request)
        }
        if (frame.id === 73 && planAddressed(frame, 32, 37, kind) && count !== null) {
          const seq = v.getUint16(28, true)
          if (seq >= count) return o.fail('invalid-response', 'Mission item outside declared count')
          if (seq > items.length) return
          const item = parse(frame)
          if (seq < items.length) { if (JSON.stringify(item) !== JSON.stringify(items[seq])) o.fail('invalid-response', 'Mission changed during download'); return }
          items.push(item)
          if (items.length === count) finish(); else o.phase(request)
        }
      })
      o.phase(() => emit(43, new Uint8Array([systemId, componentId, type])))
    })
  }
  // Both firmwares repeat their last reply when they see its sequence number again. A random start and a
  // reset before each open keep an answer meant for an earlier session from being taken for this one.
  let fileSequence = Math.floor(Math.random() * 0x10000)
  type FileReply = ReturnType<typeof parseFileReply>
  type FileStep = (request: Omit<FileRequest, 'sequence'>, answer: (reply: FileReply) => void, retryMs?: number) => void
  function runFiles<T>(operationOptions: DriverOperationOptions, setup: (o: Operation<T>, step: FileStep) => void) {
    if (kind === 'sitl' && capabilities && !(capabilities.bits & 32n)) return Promise.reject<T>(new DriverProtocolError('unavailable', 'Peer has not advertised file transfer'))
    return run<T>('files', operationOptions, o => {
      pending!.keys.clear()
      setup(o, (request, answer, retryMs) => {
        const sequence = fileSequence
        fileSequence = (fileSequence + 1) & 0xFFFF
        o.receive(frame => {
          if (frame.id !== 110) return
          const reply = parseFileReply(frame)
          if (!reply.addressed || reply.sequence !== ((sequence + 1) & 0xFFFF) || reply.operation !== request.operation || !reply.accepted && reply.refusal === null) return
          answer(reply)
        })
        // Every retry repeats the same packet, so a repeated open cannot open a second file.
        o.phase(() => emit(110, fileRequestPayload({ ...request, sequence }, systemId, componentId)), retryMs)
      })
    })
  }
  const downloadMissionItems = (operationOptions: DriverOperationOptions, preservePlan = false) => download('mission', frame => parseMissionItem(frame, driver), items => items, operationOptions, preservePlan)
  const refusedFile = <T>(o: Operation<T>, reply: FileReply) => o.fail('rejected', `Vehicle refused the file request: ${fileRefusal(reply.refusal!)}`)
  /** Asks for one message. The answer and its acknowledgement can arrive in either order. `parse` returns null for another device. */
  function requestMessage<T>(id: number, parse: (frame: MavlinkFrame) => T | null, operationOptions: DriverOperationOptions, { streamed = false, denied, lockToken }: { streamed?: boolean, denied?: T, lockToken?: symbol } = {}) {
    return run<T>('command:512', operationOptions, o => {
      pending!.keys.clear()
      let acked = false, denials = 0, answer: T | null = null
      const finish = () => { if (acked && answer !== null) o.success(answer) }
      commandStage(o, 512, long(512, [id]), () => { acked = true; finish() })
      if (!pending) return
      const ackHandler = pending.receive
      o.receive(frame => {
        if (frame.id === id) { answer = parse(frame) ?? answer; finish() }
        else if (denied !== undefined && driver === 'px4' && acknowledged(frame, 512) === 2) o.success(denied)
        // PX4 denies a request when it has nothing newer than the sample it just streamed. The next one is
        // on its way, so wait for it and ask again. A vehicle without the device denies every time.
        else if (streamed && driver === 'px4' && acknowledged(frame, 512) === 2 && denials++ < limits.retries) { acked = true; finish() }
        else ackHandler(frame)
      })
    }, false, lockToken)
  }
  const requireSitl = () => { if (kind !== 'sitl') throw new DriverProtocolError('read-only', 'Physical telemetry is receive-only') }
  async function runComposite<T>(fn: (lockToken: symbol) => Promise<T>): Promise<T> {
    tick()
    requireSitl()
    if (terminal) throw terminal
    if (pending || compositeLock !== null) throw new DriverProtocolError('busy', 'One protocol transaction is allowed at a time')
    const token = Symbol('composite')
    compositeLock = token
    try { return await fn(token) }
    finally { if (compositeLock === token) compositeLock = null }
  }
  /** Sends a command that changes arming or mode, then waits for a heartbeat that shows the change. */
  function confirmState(command: number, params: readonly number[], reached: () => boolean, wanted: string, operationOptions: DriverOperationOptions, lockToken?: symbol) {
    return run<ConfirmedVehicleState>(`command:${command}`, operationOptions, o => commandStage(o, command, long(command, params), () => {
      // A heartbeat can be a moment behind the acknowledgement. Several that disagree settle it, and
      // the state is then known, so the command is not left uncertain and can be sent again.
      let others = 0
      o.receive(() => {})
      pending!.heartbeat = () => {
        if (reached()) o.success({ armed, mode: decodeAutopilotMode(driver, customMode), confirmed: true })
        else if (++others >= stateLimits.contradictingReports) o.fail('rejected', `The vehicle accepted the command but does not report ${wanted}`, false)
      }
      o.phase(() => {}, stateLimits.reportMs)
    }), false, lockToken)
  }
  const gimbalControl = (frame: MavlinkFrame) => parseGimbalControl(frame, 245, 191)
  const requirePx4Gimbal = () => { if (driver !== 'px4') throw new DriverProtocolError('unavailable', 'Only PX4 hands out control of its gimbal') }
  /** Changes who aims PX4's gimbal, then waits until PX4 reports it. */
  function configureGimbal(owner: readonly [number, number], settled: (control: GimbalControl) => boolean, operationOptions: DriverOperationOptions, lockToken?: symbol) {
    return run<GimbalControl>(`command:${gimbalControlCommand}`, operationOptions, o => commandStage(o, gimbalControlCommand, long(gimbalControlCommand, [...owner, -1, -1]), () => {
      // An older report may already be on its way, so only a matching one settles this.
      o.receive(frame => {
        if (frame.id === 281) { const control = gimbalControl(frame); if (settled(control)) o.success(control) }
        else {
          const ack = acknowledged(frame, 512)
          if (ack !== null && ack !== 0 && ack !== 5) o.fail('rejected', 'The change was accepted but gimbal control could not be read back')
        }
      })
      o.phase(long(512, [281]))
    }), false, lockToken)
  }
  function readParameterInternal(id: string, operationOptions: DriverOperationOptions = {}, lockToken?: symbol) {
    requireSitl()
    parameterId(id)
    return run<DriverParameter>(`parameter:${id}`, operationOptions, o => {
      pending!.keys.clear()
      o.receive(frame => { if (frame.id !== 22 || parameterResponsePrefix(frame) !== id) return; const value = parseParameter(frame, capabilities!.parameterEncoding, driver); if (value.id === id && !mistyped(value)) o.success(value) })
      o.phase(() => emit(20, readParameterPayload(id, systemId, componentId)))
    }, false, lockToken)
  }
  const api = {
    tick,
    close: () => close(),
    transportLost: (message = 'Autopilot transport failed') => close('transport-lost', message),
    get heartbeatExpired() { return heartbeatExpired },
    get faulted() { return terminal !== null },
    snapshot() { return { driver, kind, targetSystem: systemId, targetComponent: componentId, lastHeartbeatAtMs: heartbeatAt, capabilities: capabilities ? { ...capabilities } : null, active: pending ? { key: pending.key, attempts: pending.attempts, deadlineMs: pending.deadline, inProgress: pending.inProgress } : null, fault: terminal?.message ?? null, quarantined: [...new Set([...inherited, ...quarantine])], missionProgress: progress ? { ...progress, reachedIndex: reached } : null, knownMissionCount: plan?.count ?? null, plan: plan ? { ...plan } : null, physicalCommands: false as const } },
    /** What the autopilot told its operator, also on a receive-only link and after the session ends. */
    messages: (after?: number): VehicleMessage[] => vehicleMessages.since(after),
    /** PX4's numbered events. In simulation a lost one is requested again. A receive-only link only counts it. */
    events: (after?: number): VehicleEvent[] => vehicleEvents.since(after),
    eventCounts: vehicleEvents.counts,
    /**
     * Passes one RTCM 3 message to the vehicle's GNSS receiver. MAVLink never acknowledges it, so nothing
     * here shows that it arrived or helped. It does not wait for a running transaction. `receivedAtMs` is
     * when the message came in, on this session's clock, so a stalled source is not replayed later.
     */
    relayCorrection(message: Uint8Array, receivedAtMs: number) {
      tick()
      if (kind !== 'sitl') throw new DriverProtocolError('read-only', 'Physical telemetry is receive-only')
      if (terminal) throw terminal
      if (!capabilities) throw new DriverProtocolError('unavailable', 'Fresh matching heartbeat and capability discovery required')
      const { type, bytes } = parseCorrectionFrame(message), ageMs = lastNow - receivedAtMs
      // Written so that NaN fails too.
      if (!(ageMs >= 0 && ageMs <= correctionLimits.maxAgeMs)) throw new RangeError('Correction is too old or its receipt time is invalid')
      const packets = correctionPackets(bytes, correctionSequence)
      correctionSequence = (correctionSequence + 1) & 31
      for (const packet of packets) emit(233, packet)
      if (terminal) throw terminal
      return { type, packets: packets.length, acknowledged: false as const }
    },
    /** Settles one outcome inherited from an earlier session, after checking the remote state. */
    reconcile(key: string) {
      if (quarantine.has(key) || !inherited.delete(key)) throw new DriverProtocolError('ambiguous', 'Only an outcome from an earlier session can be reconciled')
    },
    receive(frame: MavlinkFrame, readAt?: number) {
      if (terminal || frame.systemId !== systemId || frame.componentId !== componentId) return
      const t = clock(); if (t === null) return
      // Deadlines run on the live clock, even when a transport has already
      // stamped a batch. Decoding cannot buy a heartbeat additional lifetime.
      const receipt = readAt ?? t
      if (!Number.isFinite(receipt) || receipt < 0 || receipt > t || receipt < lastReadAt)
        return close('transport-lost', 'Invalid transport receipt time')
      lastReadAt = receipt
      if (heartbeatAt !== -Infinity && t - heartbeatAt > limits.heartbeatMs) return expireHeartbeat('Autopilot heartbeat expired before receipt')
      if (frame.id === 0) {
        if (frame.payload[4] === driverProfiles[driver].vehicleType && frame.payload[5] === driverProfiles[driver].autopilotId) {
          if (t - receipt > limits.heartbeatMs) return expireHeartbeat('Autopilot heartbeat expired during decoding')
          heartbeatAt = receipt
          armed = (frame.payload[6]! & 128) !== 0
          customMode = messageView(frame).getUint32(0, true)
          if (pending?.heartbeat) {
            try { pending.heartbeat() }
            catch (error) { end(new DriverProtocolError('invalid-response', error instanceof Error ? error.message : String(error))) }
          }
          if (!terminal) tick()
        }
        return
      }
      tick()
      if (terminal || !Number.isFinite(heartbeatAt) || frame.version !== 2) return
      if (frame.id === 253) return vehicleMessages.receive(frame, receipt)
      if (frame.id === 410 || frame.id === 411 || frame.id === 413) return vehicleEvents.receive(frame, receipt)
      if (frame.id === 148 && capabilities) {
        try { const next = parseCapabilities(frame, driver); if (JSON.stringify({ ...next, bits: String(next.bits), uid: String(next.uid) }) !== JSON.stringify({ ...capabilities, bits: String(capabilities.bits), uid: String(capabilities.uid) })) close('transport-lost', 'Autopilot identity/capabilities changed') }
        catch { close('transport-lost', 'Invalid updated capabilities') }
      }
      if (frame.id === 42) progress = { ...parseMissionProgress(frame), reportedAtMs: receipt }
      else if (frame.id === 46) reached = messageView(frame).getUint16(0, true)
      if (frame.id === 42 && plan && plan.id !== null) {
        if (planId(frame, 6) !== plan.id) plan.changed = true
        else if (!planSeen) { planSeen = true; plan.changed = false }
      }
      if (completedDownload) {
        let matching = false
        try {
          matching = completedDownload.count === 0
            ? frame.id === 44 && planAddressed(frame, 2, 4, completedDownload.kind) && messageView(frame).getUint16(0, true) === 0
            : frame.id === 73 && planAddressed(frame, 32, 37, completedDownload.kind) && messageView(frame).getUint16(28, true) === completedDownload.count - 1 && completedDownload.matchesFinal(frame)
        }
        catch { matching = false } // Malformed or different-plan traffic never receives a completion ACK.
        if (matching) { emit(47, missionAckPayload(0, systemId, componentId, planTypes[completedDownload.kind])); return }
      }
      if (!pending) return
      try { pending.receive(frame) }
      catch (error) { end(new DriverProtocolError('invalid-response', error instanceof Error ? error.message : String(error))) }
    },
    async discover(operationOptions: DriverOperationOptions = {}) {
      tick()
      if (capabilities && !terminal) return { ...capabilities }
      return run<DriverCapabilities>('command:512', operationOptions, o => {
        let acked = false, version: DriverCapabilities | null = null
        const finish = () => { if (acked && version) { capabilities = version; nextHeartbeat = lastNow; o.success({ ...version }) } }
        commandStage(o, 512, long(512, [148]), () => { acked = true; finish() })
        if (!pending) return
        const ackHandler = pending.receive
        o.receive(frame => { if (frame.id === 148) { version = parseCapabilities(frame, driver); finish() } else ackHandler(frame) })
      }, true)
    },
    async sendCommand(command: number, params: readonly number[] = [], operationOptions: DriverOperationOptions = {}) {
      const parameters = [...params]; commandPayload(command, parameters, systemId, componentId)
      const unsafe = unsafeCommand(driver, command, parameters)
      if (unsafe) throw new DriverProtocolError('unavailable', unsafe)
      return run<CommandAcknowledgement>(`command:${command}`, operationOptions, o => commandStage(o, command, long(command, parameters), ack => o.success(ack)))
    },
    /** One acknowledged COMMAND_INT. Acceptance does not show that the vehicle moved. */
    async sendLocationCommand(input: LocationCommand, operationOptions: DriverOperationOptions = {}) {
      const { command, payload } = locationCommandPayload(input, driver, systemId, componentId)
      if (kind === 'sitl' && capabilities && !capabilities.commandInt) throw new DriverProtocolError('unavailable', 'Peer has not advertised COMMAND_INT')
      // COMMAND_INT has no confirmation counter, so every retry is the same packet.
      return run<CommandAcknowledgement>(`command:${command}`, operationOptions, o => commandStage(o, command, () => emit(75, payload), ack => o.success(ack)))
    },
    /** Whether the vehicle says it is on the ground. */
    async readLandedState(operationOptions: DriverOperationOptions = {}) {
      return requestMessage<LandedState>(245, parseLandedState, operationOptions, { streamed: true })
    },
    /** Arms a simulated vehicle that reports being on the ground, then waits until its heartbeat says so. */
    async arm(operationOptions: DriverOperationOptions = {}) {
      return runComposite(async lockToken => {
        if (await requestMessage<LandedState>(245, parseLandedState, operationOptions, { streamed: true, lockToken }) !== 'on-ground')
          throw new DriverProtocolError('unavailable', 'Arming needs a vehicle that reports being on the ground')
        return confirmState(400, [1], () => armed, 'being armed', operationOptions, lockToken)
      })
    },
    /** Disarms on the ground only. There is no forced variant, because that stops the motors in the air. */
    async disarm(operationOptions: DriverOperationOptions = {}) {
      return runComposite(async lockToken => {
        if (await requestMessage<LandedState>(245, parseLandedState, operationOptions, { streamed: true, lockToken }) !== 'on-ground')
          throw new DriverProtocolError('unavailable', 'Disarming needs a vehicle that reports being on the ground')
        return confirmState(400, [0], () => !armed, 'being disarmed', operationOptions, lockToken)
      })
    },
    /** Changes the flight mode, then waits until the heartbeat reports exactly that mode. */
    async setMode(mode: AutopilotModeName, operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      const request = modeRequest(driver, mode)
      if (!request) throw new DriverProtocolError('unavailable', `This autopilot has no ${mode} mode`)
      if (mode === 'mission') {
        if (!plan?.count) throw new DriverProtocolError('unavailable', 'Transfer a mission in this session first')
        requirePlan()
      }
      // PX4 keeps either mode while disarmed and would fly on its next arming.
      if (driver === 'px4' && (mode === 'mission' || mode === 'takeoff') && !armed) throw new DriverProtocolError('unavailable', `PX4 needs an armed vehicle for ${mode} mode`)
      if (mode === 'takeoff') {
        return runComposite(async lockToken => {
          if (await requestMessage<LandedState>(245, parseLandedState, operationOptions, { streamed: true, lockToken }) !== 'on-ground')
            throw new DriverProtocolError('unavailable', 'Takeoff needs a vehicle that reports being on the ground')
          if (driver === 'px4' && !armed) throw new DriverProtocolError('unavailable', `PX4 needs an armed vehicle for ${mode} mode`)
          return confirmState(176, request.params, () => customMode === request.customMode, `${mode} mode`, operationOptions, lockToken)
        })
      }
      return confirmState(176, request.params, () => customMode === request.customMode, `${mode} mode`, operationOptions)
    },
    /**
     * Starts an ArduCopter takeoff to a height above home and waits until the vehicle no longer reports
     * being on the ground. It does not wait for the height. PX4 takes off by mode, to its own set height.
     */
    async takeOff(heightM: number, operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      if (!(heightM >= stateLimits.minTakeoffM && heightM <= stateLimits.maxTakeoffM)) throw new RangeError(`Takeoff height must be ${stateLimits.minTakeoffM} to ${stateLimits.maxTakeoffM} m`)
      if (driver === 'px4') throw new DriverProtocolError('unavailable', 'PX4 takes off by mode. Use setMode with takeoff')
      if (!armed || customMode !== modeRequest(driver, 'guided')!.customMode) throw new DriverProtocolError('unavailable', 'Takeoff needs an armed vehicle in Guided mode')
      return runComposite(async lockToken => {
        if (await requestMessage<LandedState>(245, parseLandedState, operationOptions, { streamed: true, lockToken }) !== 'on-ground')
          throw new DriverProtocolError('unavailable', 'Takeoff needs a vehicle that reports being on the ground')
        if (!armed || customMode !== modeRequest(driver, 'guided')!.customMode) throw new DriverProtocolError('unavailable', 'Takeoff needs an armed vehicle in Guided mode')
        return run<{ landed: LandedState, confirmed: true }>('command:22', operationOptions, o => commandStage(o, 22, long(22, [0, 0, 0, 0, 0, 0, heightM]), () => {
          pending!.heartbeat = () => { if (!armed) o.fail('rejected', 'The vehicle disarmed before it left the ground', false) }
          o.receive(frame => {
            const refused = acknowledged(frame, 512)
            if (frame.id === 245) {
              const landed = parseLandedState(frame)
              if (landed === 'taking-off' || landed === 'in-air') o.success({ landed, confirmed: true })
              // The motors need a moment. Each answer allows another question, up to the operation deadline.
              else o.alive()
            }
            else if (refused !== null && refused !== 0 && refused !== 5) o.fail('rejected', 'Takeoff was accepted but the landed state could not be read back')
          })
          o.phase(long(512, [245]), stateLimits.landedPollMs)
        }), false, lockToken)
      })
    },
    async setMessageRate(messageId: number, hz: number, operationOptions: DriverOperationOptions = {}) {
      if (!Number.isInteger(messageId) || messageId < 0 || messageId > 0xFFFFFF || !Number.isFinite(hz) || hz < 0.1 || hz > 50) throw new RangeError('Message rate requires an ID and 0.1..50 Hz')
      return api.sendCommand(511, [messageId, 1e6 / hz], operationOptions)
    },
    /** What the autopilot says it streams. It can round or limit the requested rate. */
    async readMessageInterval(messageId: number, operationOptions: DriverOperationOptions = {}) {
      if (!Number.isInteger(messageId) || messageId < 0 || messageId > 0xFFFF) throw new RangeError('Message interval requires an ID that fits its 16-bit reply')
      return run<DriverMessageInterval>('command:510', operationOptions, o => {
        pending!.keys.clear()
        let acked = false, interval: DriverMessageInterval | null = null
        const finish = () => { if (acked && interval) o.success(interval) }
        commandStage(o, 510, long(510, [messageId]), () => { acked = true; finish() })
        if (!pending) return
        const ackHandler = pending.receive
        o.receive(frame => {
          if (frame.id !== 244) return ackHandler(frame)
          const value = parseMessageInterval(frame)
          if (value.messageId === messageId) { interval = value; finish() }
        })
      })
    },
    async readHome(operationOptions: DriverOperationOptions = {}) {
      return requestMessage<DriverHome>(242, parseHome, operationOptions)
    },
    /** Asks where the vehicle keeps the files that describe it. Use `readParameterCatalog` to read them. */
    async readComponentMetadata(operationOptions: DriverOperationOptions = {}) {
      return run<ComponentMetadataSource>('command:512', operationOptions, o => {
        pending!.keys.clear()
        let acked = false, source: ComponentMetadataSource | null = null
        const finish = () => { if (acked && source) o.success(source) }
        commandStage(o, 512, long(512, [397]), () => { acked = true; finish() })
        if (!pending) return
        const ackHandler = pending.receive
        o.receive(frame => { if (frame.id === 397) { source = parseComponentMetadata(frame); finish() } else ackHandler(frame) })
      })
    },
    /**
     * Aims a camera gimbal. Acceptance does not show that it moved, so read it back. The autopilot
     * limits the angles to its own settings without saying so. PX4 refuses until `claimGimbal`.
     */
    async pointGimbal(target: GimbalTarget, operationOptions: DriverOperationOptions = {}) {
      const payload = gimbalPayload(target, systemId, componentId)
      if (driver === 'px4' && (target.gimbal ?? 1) !== 1) throw new DriverProtocolError('unavailable', 'PX4 ignores the gimbal number, so only gimbal 1 is offered')
      if (kind === 'sitl' && capabilities && !capabilities.commandInt) throw new DriverProtocolError('unavailable', 'Peer has not advertised COMMAND_INT')
      return run<CommandAcknowledgement>(`command:${gimbalCommand}`, operationOptions, o => commandStage(o, gimbalCommand, () => emit(75, payload), ack => o.success(ack)))
    },
    async readGimbal(gimbal = 1, operationOptions: DriverOperationOptions = {}) {
      gimbalNumber(gimbal)
      return requestMessage<GimbalAttitude>(285, frame => {
        const value = parseGimbalAttitude(frame)
        return value.gimbal === gimbal || (gimbal === 1 && value.gimbal === 0) ? value : null
      }, operationOptions, { streamed: true })
    },
    /** The vehicle's own date. It names logs and guards signed packets. PX4 refuses to send one from before 2001. */
    async readDate(operationOptions: DriverOperationOptions = {}) {
      return requestMessage<DriverDate>(2, parseDate, operationOptions, { denied: { unixMs: null } })
    },
    /**
     * Gives a disarmed vehicle the date, then reads it back. Neither firmware answers this message, and both
     * ignore a date they do not want. It cannot be moved back this way, so pass only a time you trust. A date
     * within a minute is left alone.
     */
    async setDate(unixMs: number, operationOptions: DriverOperationOptions = {}) {
      vehicleDate(unixMs)
      return runComposite(async lockToken => {
        const startedAt = lastNow, due = () => unixMs + lastNow - startedAt
        const before = await requestMessage<DriverDate>(2, parseDate, operationOptions, { denied: { unixMs: null }, lockToken })
        const aheadMs = before.unixMs === null ? -Infinity : before.unixMs - due()
        if (Math.abs(aheadMs) <= services.dateDifferenceMs) return { ...before, changed: false }
        if (aheadMs > 0) throw new DriverProtocolError('rejected', 'The vehicle is already past this date, and this message cannot move its clock back')
        if (armed !== false) throw new DriverProtocolError('unavailable', 'The date can be set only while disarmed')
        return run<DriverDate & { changed: boolean }>('date', operationOptions, o => {
          let different = 0, phaseCounted = false
          o.receive(frame => {
            const refused = acknowledged(frame, 512)
            if (frame.id !== 2 && (refused === null || refused === 0 || refused === 5)) return
            const seen = frame.id === 2 ? parseDate(frame) : { unixMs: null }
            if (seen.unixMs !== null && Math.abs(seen.unixMs - due()) <= services.dateConfirmMs) return o.success({ ...seen, changed: true })
            // An older report may already be on its way, so count at most one mismatch per retry phase.
            if (phaseCounted) return
            phaseCounted = true
            if (++different > limits.retries) o.fail('rejected', 'The vehicle kept its own date. Another source or its settings can decide it', false)
          })
          o.phase(confirmation => {
            phaseCounted = false
            emit(2, datePayload(due()))
            emit(76, commandPayload(512, [2], systemId, componentId, confirmation))
          })
        }, false, lockToken)
      })
    },
    /** Who may aim PX4's gimbal, by its last report. A change made milliseconds ago can still be missing. */
    async readGimbalControl(operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePx4Gimbal()
      return requestMessage<GimbalControl>(281, gimbalControl, operationOptions)
    },
    /**
     * Takes control of PX4's gimbal. PX4 would take it from another client without asking, so this
     * refuses unless `takeOver` is set. A client that claims it between the check and the change still loses it.
     */
    async claimGimbal({ takeOver = false }: { takeOver?: boolean } = {}, operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePx4Gimbal()
      return runComposite(async lockToken => {
        const { holder, held } = await requestMessage<GimbalControl>(281, gimbalControl, operationOptions, { lockToken })
        if (holder && !held && !takeOver) throw new DriverProtocolError('rejected', `Gimbal is controlled by ${holder.systemId}/${holder.componentId}`)
        return configureGimbal([245, 191], control => control.held, operationOptions, lockToken)
      })
    },
    /** Gives up control of PX4's gimbal, which stays where it points. Does nothing when another client has it. */
    async releaseGimbal(operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePx4Gimbal()
      return runComposite(async lockToken => {
        const control = await requestMessage<GimbalControl>(281, gimbalControl, operationOptions, { lockToken })
        return control.held ? configureGimbal([-3, -3], seen => !seen.held, operationOptions, lockToken) : control
      })
    },
    /** Where PX4 drives the gimbal servos. Compare this with the request, because PX4's attitude report repeats it. */
    async readGimbalOutput(operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePx4Gimbal()
      return requestMessage<GimbalOutput>(265, parseGimbalOutput, operationOptions, { streamed: true })
    },
    /** Sets home, then waits until the autopilot reports that same position. */
    async setHome(target: DriverHome, operationOptions: DriverOperationOptions = {}) {
      const { latitudeDeg, longitudeDeg, altitudeM } = target, expected = { latitudeDeg, longitudeDeg, altitudeM }
      const { command, payload } = locationCommandPayload({ action: 'set-home', ...expected, altitudeReference: 'msl' }, driver, systemId, componentId)
      if (kind === 'sitl' && capabilities && !capabilities.commandInt) throw new DriverProtocolError('unavailable', 'Peer has not advertised COMMAND_INT')
      return run<DriverHome & { confirmed: true }>(`command:${command}`, operationOptions, o => commandStage(o, command, () => emit(75, payload), () => {
        // An older home may already be on its way, so only a matching report settles this.
        o.receive(frame => {
          if (frame.id === 242) { const home = parseHome(frame); if (sameHome(home, expected)) o.success({ ...home, confirmed: true }) }
          else if (frame.id === 77) {
            const targetSystem = frame.payload[8] ?? 0, targetComponent = frame.payload[9] ?? 0
            if ((targetSystem === 0 || targetSystem === 245) && (targetComponent === 0 || targetComponent === 191)
              && messageView(frame).getUint16(0, true) === 512 && ![0, 5].includes(frame.payload[2]!)) o.fail('rejected', 'Home was accepted but its position could not be read back')
          }
        })
        o.phase(long(512, [242]))
      }))
    },
    /**
     * Reads the whole table. Missing entries are requested by index, so a lost packet does not
     * restart the list. A failed listing changes nothing on the vehicle and leaves nothing uncertain.
     */
    async listParameters(operationOptions: DriverOperationOptions = {}) {
      return run<DriverParameter[]>('parameters', operationOptions, o => {
        pending!.keys.clear()
        const table = new Map<number, DriverParameter>(), names = new Map<string, number>(), asked = new Set<number>()
        let count: number | null = null, repairing = false
        const request = () => {
          asked.clear()
          if (count === null) return emit(21, new Uint8Array([systemId, componentId]))
          for (let index = 0; index < count && asked.size < limits.parameterRequests; index++) if (!table.has(index)) asked.add(index)
          for (const index of asked) emit(20, readParameterIndexPayload(index, systemId, componentId))
        }
        o.receive(frame => {
          // PX4 opens its list with a table hash (or unindexed parameter notice) that has no index.
          if (frame.id !== 22 || parameterResponsePrefix(frame) === '_HASH_CHECK') return
          const value = parseParameter(frame, capabilities!.parameterEncoding, driver, true)
          if (mistyped(value)) return
          if (value.index === null) return
          if (value.count > limits.parameters) return o.fail('invalid-response', 'Parameter table exceeds its bound')
          const named = names.get(value.id)
          if (count !== null && value.count !== count || named !== undefined && named !== value.index || (table.get(value.index)?.id ?? value.id) !== value.id) return o.fail('invalid-response', 'Parameter table changed while it was listed')
          count = value.count
          const fresh = !table.has(value.index)
          table.set(value.index, value); names.set(value.id, value.index)
          if (table.size === count) return o.success([...table.values()].sort((a, b) => a.index! - b.index!))
          if (!fresh) return
          asked.delete(value.index)
          if (repairing && asked.size === 0) o.phase(request)
          else o.alive()
        })
        o.phase(() => { repairing = count !== null; request() })
      })
    },
    /**
     * Lists the logs stored on the vehicle. Reading changes nothing there. PX4 sends no answer when
     * it has no logs, and ArduPilot sends none while armed, so both end as a timeout.
     */
    async listLogs(operationOptions: DriverOperationOptions = {}) {
      return run<DriverLog[]>('logs', operationOptions, o => {
        pending!.keys.clear(); logs = null
        const first = firstLogId(driver), found = new Map<number, DriverLog>()
        let count: number | null = null
        o.receive(frame => {
          if (frame.id !== 118) return
          const entry = parseLogEntry(frame)
          if (count !== null && entry.count !== count) return o.fail('invalid-response', 'Logs changed while they were listed')
          if (entry.count > services.logs) return o.fail('invalid-response', 'Log list exceeds its bound')
          count = entry.count
          if (count > 0) {
            if (entry.log.id < first || entry.log.id >= first + count) return o.fail('invalid-response', 'Log outside the declared list')
            const known = found.get(entry.log.id)
            // The log being written can grow between two reports, so the first size is kept.
            if (!known) { found.set(entry.log.id, entry.log); o.alive() }
          }
          if (found.size === count) { logs = found; o.success([...found.values()].sort((a, b) => a.id - b.id)) }
        })
        o.phase(() => {
          let missing = first
          while (found.has(missing)) missing++
          emit(117, logListPayload(count === null ? 0 : missing, count === null ? 0xFFFF : first + count - 1, systemId, componentId))
        })
      })
    },
    /** Reads part of a log listed in this session. Lost packets are requested again by offset. */
    async readLog(id: number, offset: number, length: number, operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      const log = logs?.get(id)
      if (!log) throw new RangeError('Read a log that this session listed')
      if (![offset, length].every(Number.isInteger) || offset < 0 || length < 1 || length > services.logReadBytes || offset + length > log.sizeBytes) throw new RangeError('Log range is outside the log or its 256 KiB limit')
      return run<Uint8Array>('logs', operationOptions, o => {
        pending!.keys.clear()
        pending!.abandon = () => emit(122, new Uint8Array([systemId, componentId]))
        const size = services.logPacketBytes, packets = Math.ceil(length / size), bytes = new Uint8Array(length), have = new Uint8Array(packets)
        let received = 0, next = 0, windowEnd = 0
        // ArduPilot ignores a request while it still answers the last one, so one window is open at a time.
        const request = () => {
          while (have[next]) next++
          windowEnd = next
          while (windowEnd < packets && windowEnd - next < services.logWindowPackets && !have[windowEnd]) windowEnd++
          emit(119, logDataPayload(id, offset + next * size, Math.min(windowEnd * size, length) - next * size, systemId, componentId))
        }
        o.receive(frame => {
          if (frame.id !== 120) return
          const packet = parseLogData(frame), at = packet.offset - offset
          if (packet.id !== id || at < 0 || at >= length || at % size !== 0) return
          const index = at / size
          // PX4 fills the last packet past the requested range, so a longer one is normal and a shorter one is not.
          const needed = Math.min(size, length - at)
          if (packet.data.length < needed) return o.fail('invalid-response', 'Log ended before its listed size')
          if (!have[index]) {
            have[index] = 1
            received++
            bytes.set(packet.data.subarray(0, needed), at)
            o.alive()
            if (received === packets) o.success(bytes)
            else if (index === windowEnd - 1) o.phase(request)
          }
        })
        o.phase(request)
      })
    },
    /** Lists one directory. An entry added or removed meanwhile can shift the rest, because offsets count entries. */
    async listFiles(directory: string, operationOptions: DriverOperationOptions = {}) {
      const data = filePath(directory)
      return runFiles<DriverFile[]>(operationOptions, (o, step) => {
        const found: DriverFile[] = []
        let offset = 0
        const next = () => step({ session: 0, operation: fileOperations.list, offset, data }, reply => {
          if (reply.refusal === endOfFile) return o.success(found)
          if (!reply.accepted) return refusedFile(o, reply)
          const page = parseFileEntries(reply.data)
          offset += page.count
          if (offset > files.entries) return o.fail('invalid-response', 'Directory exceeds its bound')
          found.push(...page.files)
          next()
        })
        next()
      })
    },
    /** Reads part of a file in one open session. Fewer bytes than asked for means the file ended. */
    async readFile(path: string, offset: number, length: number, operationOptions: DriverOperationOptions = {}) {
      const data = filePath(path)
      const isGenerated = /^@(?:PARAM|SYS|MISSION|FENCE|RALLY)(?:\/|$)/i.test(path)
      if (![offset, length].every(Number.isInteger) || offset < 0 || offset > 0xFFFFFFFF || length < 1 || length > files.readBytes || offset + length > 0xFFFFFFFF) throw new RangeError('File range is invalid or above its 64 KiB limit')
      return runFiles<DriverFilePart>(operationOptions, (o, step) => {
        const bytes = new Uint8Array(length)
        let session = 0, sizeBytes = 0, received = 0
        const terminate = () => { emit(110, fileRequestPayload({ sequence: fileSequence, session, operation: fileOperations.terminate }, systemId, componentId)); fileSequence = (fileSequence + 1) & 0xFFFF }
        // A lost terminate is harmless: the next read resets the session and both firmwares close idle ones.
        const finish = (ended: boolean) => { terminate(); o.success({ bytes: bytes.slice(0, received), sizeBytes, ended }) }
        const read = () => step({ session, operation: fileOperations.read, offset: offset + received, size: Math.min(files.dataBytes, length - received) }, reply => {
          if (reply.refusal === endOfFile) return finish(true)
          if (!reply.accepted) return refusedFile(o, reply)
          if (reply.session !== session || reply.offset !== offset + received || reply.data.length < 1 || reply.data.length > length - received) return o.fail('invalid-response', 'File bytes do not match the request')
          if ((!isGenerated || sizeBytes > 0) && offset + received + reply.data.length > sizeBytes) return o.fail('invalid-response', 'File exceeded its reported size')
          bytes.set(reply.data, received); received += reply.data.length
          if (received === length) {
            // For generated files with reported sizeBytes === 0, probe 1 extra byte to distinguish exact-length EOF from oversized files.
            if (isGenerated && sizeBytes === 0) {
              step({ session, operation: fileOperations.read, offset: offset + received, size: 1 }, probe => {
                if (probe.refusal === endOfFile) return finish(true)
                if (!probe.accepted) return refusedFile(o, probe)
                return finish(false)
              })
              return
            }
            finish(false)
          }
          else if ((!isGenerated || sizeBytes > 0) && offset + received === sizeBytes) finish(false)
          else read()
        })
        step({ session: 0, operation: fileOperations.reset }, cleared => {
          if (!cleared.accepted) return refusedFile(o, cleared)
          step({ session: 0, operation: fileOperations.open, data }, opened => {
            if (!opened.accepted) return refusedFile(o, opened)
            if (opened.data.length !== 4) return o.fail('invalid-response', 'Vehicle did not report the file size')
            session = opened.session
            sizeBytes = new DataView(opened.data.buffer, opened.data.byteOffset, 4).getUint32(0, true)
            pending!.abandon = terminate
            if ((!isGenerated || sizeBytes > 0) && offset >= sizeBytes) finish(true); else read()
          })
        })
      })
    },
    /** The vehicle reads its whole file to answer, so this waits longer between retries. */
    async readFileChecksum(path: string, operationOptions: DriverOperationOptions = {}) {
      const data = filePath(path)
      return runFiles<number>(operationOptions, (o, step) => step({ session: 0, operation: fileOperations.checksum, data }, reply => {
        if (!reply.accepted) return refusedFile(o, reply)
        if (reply.data.length !== 4) return o.fail('invalid-response', 'Vehicle did not report a checksum')
        o.success(new DataView(reply.data.buffer, reply.data.byteOffset, 4).getUint32(0, true))
      }, files.checksumRetryMs))
    },
    /** Compares clocks over several round trips and keeps the fastest, which bounds the error best. */
    async measureClockOffset(operationOptions: DriverOperationOptions = {}) {
      return run<DriverClockOffset>('clock', operationOptions, o => {
        pending!.keys.clear()
        let samples = 0, sentAt = 0, sentNs = 0n, best: DriverClockOffset | null = null
        // A repeat carries a new time, so a late answer cannot be measured against the wrong request.
        const request = () => { sentAt = lastNow; const ns = BigInt(Math.round(sentAt * 1e6)); sentNs = ns > sentNs ? ns : sentNs + 1n; emit(111, clockRequestPayload(sentNs)) }
        o.receive(frame => {
          if (frame.id !== 111) return
          const clock = parseClock(frame)
          if (clock.vehicleNs === 0n || clock.localNs !== sentNs) return
          if (clock.vehicleNs < 0n) return o.fail('invalid-response', 'Vehicle clock is negative')
          const roundTripMs = lastNow - sentAt
          samples++
          if (!best || roundTripMs / 2 < best.uncertaintyMs) best = { offsetMs: Number(clock.vehicleNs) / 1e6 - (sentAt + roundTripMs / 2), uncertaintyMs: roundTripMs / 2, samples, measuredAtMs: lastNow }
          if (samples === services.clockSamples) o.success({ ...best, samples })
          else o.phase(request)
        })
        o.phase(request)
      })
    },
    /**
     * Gives a disarmed simulator a new signing key. No firmware acknowledges this message, so it
     * waits until this session can no longer read the vehicle, which then signs with that key. Open a
     * new session with the same options to confirm it. Against a signed vehicle, call it from a
     * session that still has the earlier key.
     */
    async provisionSigning(target: MavlinkSigningOptions, operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      if (operationOptions.signal?.aborted) throw new DriverProtocolError('cancelled', 'Operation cancelled before transmission')
      if (pending || compositeLock !== null) throw new DriverProtocolError('busy', 'One protocol transaction is allowed at a time')
      if (!Number.isFinite(heartbeatAt) || !capabilities) throw new DriverProtocolError('unavailable', 'Fresh matching heartbeat and capability discovery required')
      if (armed) throw new DriverProtocolError('unavailable', 'Change a signing key only while the vehicle is disarmed')
      const candidate = createMavlinkSigning(target)
      let next: bigint
      try { next = candidate.latest() }
      finally { candidate.close?.() }
      let current = 0n
      if (options.signed) {
        try { current = options.signed.latest() }
        catch (error) {
          close('transport-lost', error instanceof Error ? error.message : String(error))
          throw terminal!
        }
      }
      // The vehicle starts here. An earlier start would repeat times that either side has already used.
      const payload = signingSetupPayload(target.key, next > current ? next : current, systemId, componentId)
      try {
        await run<never>('signing', operationOptions, o => {
          pending!.keys.clear()
          pending!.deadline = lastNow + 2 * limits.heartbeatMs
          o.phase(() => emit(256, payload), Infinity)
        })
      }
      catch (error) {
        if (heartbeatExpired) return
        if (error instanceof DriverProtocolError && error.code === 'timeout') throw new DriverProtocolError('timeout', 'The vehicle did not start using the new signing key')
        throw error
      }
      finally { payload.fill(0) }
    },
    async readParameter(id: string, operationOptions: DriverOperationOptions = {}) {
      return readParameterInternal(id, operationOptions)
    },
    async writeParameter(id: string, value: number, type: ParameterType, operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      parameterId(id)
      if (!capabilities) throw new DriverProtocolError('unavailable', 'Capability discovery required')
      const encoding = capabilities.parameterEncoding
      parameterBytes(value, type, encoding)
      const set = setParameterPayload(id, value, type, encoding, systemId, componentId), expected = type === 9 ? Math.fround(value) : value
      return run<DriverParameter>(`parameter:${id}`, operationOptions, o => {
        let writing = false
        o.receive(frame => {
          if (frame.id !== 22 || parameterResponsePrefix(frame) !== id) return
          const current = parseParameter(frame, encoding, driver)
          if (current.id !== id || mistyped(current)) return
          if (current.type !== type) return o.fail('rejected', 'Parameter metadata type does not match requested write', false)
          if (!writing) {
            writing = true
            writtenTypes.set(id, type)
            // Explicit readback also supports ArduPilot versions that omit a PARAM_SET echo.
            o.phase(() => { emit(23, set); emit(20, readParameterPayload(id, systemId, componentId)) })
          }
          else if (current.value === expected) o.success(current)
        })
        o.phase(() => emit(20, readParameterPayload(id, systemId, componentId)))
      })
    },
    /**
     * Replaces the stored plan. An empty list removes it.
     *
     * ArduCopter 4.7 stores the direction of turns, then flies them all by the sign of its `CIRCLE_RATE` setting.
     * Turns it would fly the wrong way, or never finish, are refused before anything is sent, unless
     * `allowWrongTurns` is set. The setting can still change after the upload.
     */
    async uploadMission(items: readonly MissionItem[], operationOptions: DriverOperationOptions & { allowWrongTurns?: boolean } = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      requireMission()
      if (!Array.isArray(items) || items.length > limits.missionItems) throw new RangeError('Mission exceeds 128 item budget')
      const sent = missionItems(items, driver)
      // The upper half of the version is its major and minor number. 4.6 and older, and the code after 4.7, use the plan's direction.
      if (driver === 'ardupilot' && capabilities!.flightSoftwareVersion >>> 16 === 0x0407 && sent.some(item => item.command === 18) && operationOptions.allowWrongTurns !== true) {
        return runComposite(async lockToken => {
          const { value } = await readParameterInternal('CIRCLE_RATE', operationOptions, lockToken), flown = value > 0 ? 'clockwise' : 'counterclockwise'
          const wrong = sent.flatMap((item, index) => item.command === 18 && (value === 0 || item.direction !== flown) ? [index] : [])
          if (wrong.length > 0) throw new DriverProtocolError('unavailable', `ArduCopter 4.7 would ${value === 0 ? 'never finish the turns' : `fly the turns ${flown}`} in item ${wrong.join(', ')}, because CIRCLE_RATE is ${value}`)
          const accepted = await upload('mission', sent.length, seq => missionItemPayload(sent[seq]!, seq, systemId, componentId), operationOptions, lockToken)
          planItems = sent
          return accepted
        })
      }
      const accepted = await upload('mission', sent.length, seq => missionItemPayload(sent[seq]!, seq, systemId, componentId), operationOptions)
      planItems = sent
      return accepted
    },
    async downloadMission(operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      requireMission()
      const stored = await downloadMissionItems(operationOptions)
      planItems = stored
      return stored
    },
    /**
     * Reads the stored plan back and compares it with the one this session transferred, so an edit by
     * another client shows on firmware that does not report one. It proves the plan at that moment only.
     * An edited plan blocks `resumeMission` until it is transferred again.
     */
    async checkPlan(operationOptions: DriverOperationOptions = {}): Promise<DriverPlan> {
      requireSitl()
      requireMission()
      const expected = planItems, before = plan, edited = before?.changed && (planSeen || before.id === null)
      if (!expected || !before) throw new DriverProtocolError('unavailable', 'Transfer a plan in this session before checking it')
      const stored = await downloadMissionItems(operationOptions, true), after = plan as DriverPlan | null
      if (!after) throw new DriverProtocolError('unavailable', 'The plan was replaced while it was checked')
      const unchanged = samePlan(expected, stored, driver) && !edited
      if (!unchanged) planSeen = true // A proven edit stays one, whatever is reported next.
      plan = unchanged ? { ...after, checkedAtMs: lastNow } : { ...before, changed: true }
      return { ...plan }
    },
    /**
     * Replaces every stored fence region. An empty list removes the fence. It does not switch fence checking on or off.
     *
     * PX4 accepts and stores a region whose rule home breaks, then ignores it. Such a fence is refused before
     * anything is sent, unless `allowIgnoredRegions` is set. Home can still move after the upload.
     */
    async uploadFence(regions: readonly GeofenceRegion[], operationOptions: DriverOperationOptions & { allowIgnoredRegions?: boolean } = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      requirePlanKind('fence')
      const items = fenceItems(regions)
      if (driver === 'px4' && items.length > 0 && operationOptions.allowIgnoredRegions !== true) {
        return runComposite(async lockToken => {
          // PX4 refuses this request only while it has no home. It then has nothing to compare and keeps every region.
          const home = await requestMessage<DriverHome>(242, parseHome, operationOptions, { lockToken }).catch((error: unknown) => {
            if (error instanceof DriverProtocolError && error.code === 'rejected') return null
            throw error
          })
          const ignored = home ? regionsBrokenAt(home, fenceRegions(items)) : []
          if (ignored.length > 0) throw new DriverProtocolError('unavailable', `PX4 would ignore fence region ${ignored.join(', ')}, because home breaks its rule`)
          return upload('fence', items.length, seq => planItemPayload(items[seq]!, seq, planTypes.fence, systemId, componentId), operationOptions, lockToken)
        })
      }
      return upload('fence', items.length, seq => planItemPayload(items[seq]!, seq, planTypes.fence, systemId, componentId), operationOptions)
    },
    async downloadFence(operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePlanKind('fence')
      return download('fence', parsePlanItem, fenceRegions, operationOptions)
    },
    /** Replaces every stored rally point. The autopilot's own settings decide whether a return uses one. */
    async uploadRally(points: readonly RallyPoint[], operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePlanKind('rally')
      const items = rallyItems(points, driver)
      return upload('rally', items.length, seq => planItemPayload(items[seq]!, seq, planTypes.rally, systemId, componentId), operationOptions)
    },
    async downloadRally(operationOptions: DriverOperationOptions = {}) {
      requireSitl()
      requirePlanKind('rally')
      return download('rally', parsePlanItem, rallyPoints, operationOptions)
    },
    async resumeMission(index: number, operationOptions: DriverOperationOptions = {}) {
      tick()
      requireSitl()
      if (terminal) throw terminal
      requireMission()
      if (!Number.isInteger(index) || index < 0 || plan === null || index >= plan.count) throw new RangeError('Resume requires a valid index in a mission transferred this session')
      requirePlan()
      // PX4 has no continue command. Its MISSION_START also arms, so this selects the item and then
      // Mission mode. That would leave a disarmed vehicle ready to fly on its next arming.
      if (driver === 'px4' && kind === 'sitl' && !armed) throw new DriverProtocolError('unavailable', 'PX4 resumes only an armed vehicle')
      return run<{ index: number, accepted: true, executionConfirmed: false }>('mission', operationOptions, o => {
        if (driver === 'px4') {
          o.receive(frame => {
            if (frame.id !== 42 || messageView(frame).getUint16(0, true) !== index) return
            if (plan?.changed) return o.fail('unavailable', 'Another client changed the plan. Transfer it again before resuming', false)
            if (!armed) return o.fail('unavailable', 'Vehicle disarmed before it could resume', false)
            commandStage(o, 176, long(176, [1, 4, 4]), () => o.success({ index, accepted: true, executionConfirmed: false }))
          })
          return o.phase(() => emit(41, new Uint8Array([index & 0xFF, index >> 8, systemId, componentId])))
        }
        let acked = false, current = false, resumed = false
        const proceed = () => {
          if (plan?.changed) return o.fail('unavailable', 'Another client changed the plan. Transfer it again before resuming', false)
          if (!acked || !current || resumed) return
          resumed = true
          commandStage(o, 193, long(193, [1]), () => o.success({ index, accepted: true, executionConfirmed: false }))
        }
        commandStage(o, 224, long(224, [index, 0]), () => { acked = true; proceed() })
        if (!pending) return
        const handleAck = pending.receive
        o.receive(frame => { if (frame.id === 42 && messageView(frame).getUint16(0, true) === index) { current = true; proceed() } else handleAck(frame) })
      })
    },
  }
  return api
}
export type AutopilotProtocol = ReturnType<typeof createDriverProtocol>

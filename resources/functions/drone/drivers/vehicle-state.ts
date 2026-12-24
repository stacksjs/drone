import type { MavlinkFrame } from '../mavlink'
import type { Telemetry } from '../types'
import type { AutopilotDriverId } from './profiles'

/** Modes this driver can ask for and recognize again in the vehicle's heartbeat. */
export type AutopilotModeName = 'guided' | 'hold' | 'mission' | 'return' | 'land' | 'takeoff'
/** What the vehicle says about touching the ground. `unknown` means it does not say. */
export type LandedState = 'unknown' | 'on-ground' | 'in-air' | 'taking-off' | 'landing'
/** Taken from a heartbeat that arrived after the command was accepted. */
export interface ConfirmedVehicleState { armed: boolean, mode: Telemetry['mode'], confirmed: true }

export const vehicleStateLimits = Object.freeze({ contradictingReports: 3, reportMs: 1500, landedPollMs: 1000, minTakeoffM: 2, maxTakeoffM: 120 })

/**
 * Mode parameters for command 176, after the leading 1. ArduCopter holds in Brake, because Loiter obeys the
 * throttle stick and descends without one. PX4 has no Guided mode, only streamed Offboard control.
 */
const modes: Record<AutopilotDriverId, Partial<Record<AutopilotModeName, readonly number[]>>> = {
  ardupilot: { guided: [4], hold: [17], mission: [3], return: [6], land: [9] },
  px4: { hold: [4, 3], mission: [4, 4], return: [4, 5], land: [4, 6], takeoff: [4, 2] },
}

/** The command parameters for a mode, and the number the heartbeat then carries. Null when the firmware lacks it. */
export function modeRequest(driver: AutopilotDriverId, mode: AutopilotModeName) {
  const numbers = Object.hasOwn(modes[driver], mode) ? modes[driver][mode]! : null
  if (!numbers) return null
  const [main, sub = 0] = numbers as [number, number?]
  return { params: [1, ...numbers], customMode: driver === 'px4' ? main * 0x10000 + sub * 0x1000000 : main }
}

const landedStates: readonly LandedState[] = ['unknown', 'on-ground', 'in-air', 'taking-off', 'landing']
export function parseLandedState(frame: MavlinkFrame): LandedState {
  const state = landedStates[frame.payload[1] ?? 0]
  if (!state) throw new RangeError('Invalid landed state')
  return state
}

/**
 * Why a raw command must not be sent, or null. These are requests whose meaning a caller cannot see:
 * one skips every safety check, the other flies PX4 to latitude 0, longitude 0.
 */
export function unsafeCommand(driver: AutopilotDriverId, command: number, params: readonly number[]) {
  if (command === 400 && [21196, 2989].includes(Math.round(params[1] ?? 0))) return 'Forced arming and disarming skip the safety checks of the vehicle and are not offered'
  if (command === 22 && driver === 'px4') return 'PX4 reads zeros in this command as a real place. Use the takeoff mode instead'
  return null
}

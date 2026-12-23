import type { Telemetry } from '../types'

export type AutopilotDriverId = 'ardupilot' | 'px4'
export const driverProfiles = Object.freeze({
  ardupilot: Object.freeze({ id: 'ardupilot', autopilotId: 3, vehicleType: 2, externalMode: 'Guided', parameterEncodingFallback: 'c-cast' as const, offboardPriming: false, physicalCommands: false }),
  px4: Object.freeze({ id: 'px4', autopilotId: 12, vehicleType: 2, externalMode: 'Offboard', parameterEncodingFallback: 'bytewise' as const, offboardPriming: true, physicalCommands: false }),
})

/** ArduCopter mode numbers where the autopilot, not the pilot, chooses the path. */
const copterModes: Readonly<Record<number, Telemetry['mode']>> = Object.freeze({
  3: 'mission', 4: 'guided', 6: 'rtl', 7: 'auto', 9: 'land', 17: 'auto', 18: 'auto', 19: 'auto', 21: 'rtl', 23: 'auto', 27: 'rtl',
})
/** 'guided' is the existing library's external-velocity authority mode. */
export function decodeAutopilotMode(driver: AutopilotDriverId, customMode: number): Telemetry['mode'] {
  if (driver === 'ardupilot') return copterModes[customMode] ?? 'manual'
  const main = (customMode >>> 16) & 0xFF
  const sub = (customMode >>> 24) & 0xFF
  if (main !== 4) return main === 6 ? 'guided' : 'manual'
  if (sub === 4) return 'mission'
  return sub === 5 ? 'rtl' : sub === 6 ? 'land' : 'auto'
}

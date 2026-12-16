import type { Telemetry } from '../types'

export type AutopilotDriverId = 'ardupilot' | 'px4'
export const driverProfiles = Object.freeze({
  ardupilot: Object.freeze({ id: 'ardupilot', autopilotId: 3, vehicleType: 2, externalMode: 'Guided', parameterEncodingFallback: 'c-cast' as const, offboardPriming: false, physicalCommands: false }),
  px4: Object.freeze({ id: 'px4', autopilotId: 12, vehicleType: 2, externalMode: 'Offboard', parameterEncodingFallback: 'bytewise' as const, offboardPriming: true, physicalCommands: false }),
})

/** 'guided' is the existing library's external-velocity authority mode. */
export function decodeAutopilotMode(driver: AutopilotDriverId, customMode: number): Telemetry['mode'] {
  if (driver === 'ardupilot') return customMode === 4 ? 'guided' : customMode === 6 ? 'rtl' : customMode === 9 ? 'land' : 'manual'
  const main = (customMode >>> 16) & 0xFF
  const sub = (customMode >>> 24) & 0xFF
  if (main !== 4) return main === 6 ? 'guided' : 'manual'
  if (sub === 4) return 'mission'
  return sub === 5 ? 'rtl' : sub === 6 ? 'land' : 'auto'
}

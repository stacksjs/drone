import type { MissionItem } from './mission-items'
import type { AutopilotDriverId } from './profiles'
import { missionItems } from './mission-items'

export interface TooHighItem {
  index: number
  /** Above home. */
  heightM: number
  /** What is left below the limit. Zero or less when the item reaches it. */
  clearanceM: number
}
export interface UncheckedHeight {
  index: number
  /** The autopilot picks the height of a return. The others need the height of home or of the ground. */
  reason: 'return' | 'sea-level' | 'terrain'
}
export interface HeightLimitReport {
  /** True only when the plan has heights, every one was checked, and each keeps the margin. */
  clear: boolean
  limitM: number
  marginM: number
  checkedItems: number
  blocked: TooHighItem[]
  unchecked: UncheckedHeight[]
}

/**
 * Checks the heights in a plan against a height limit before it is uploaded. ArduCopter accepts a plan that climbs
 * through its limit and reacts in the air. This sends nothing and does not stop an upload.
 *
 * `limitM` is above home, as in `GF_MAX_VER_DIST` on PX4 and `FENCE_ALT_MAX` with its default reference on ArduCopter.
 * `marginM` has to cover how far the vehicle rises above a planned height. `homeAltitudeM` is above sea level, for
 * items that use it. Every item counts, also one that the plan never reaches. A leg is never higher than both its ends.
 */
export function checkHeightLimit(items: readonly MissionItem[], options: { driver: AutopilotDriverId, limitM: number, marginM: number, homeAltitudeM?: number }): HeightLimitReport {
  const { driver, limitM, marginM, homeAltitudeM } = options
  if (driver !== 'ardupilot' && driver !== 'px4') throw new TypeError('A height check needs the autopilot that will fly it')
  // Zero switches the limit off on PX4, so it cannot mean a limit here.
  if (!(limitM > 0 && limitM <= 10_000)) throw new RangeError('A height check needs a limit above 0 and at most 10000 m')
  if (!(marginM >= 0 && marginM <= 1000)) throw new RangeError('A height check needs a margin of 0 to 1000 m')
  if (homeAltitudeM !== undefined && !(Math.abs(homeAltitudeM) <= 10_000)) throw new RangeError('A height check needs a home altitude within 10000 m of sea level')

  const report: HeightLimitReport = { clear: false, limitM, marginM, checkedItems: 0, blocked: [], unchecked: [] }
  // The same rounding and refusals as an upload, so this checks what the vehicle would store.
  missionItems(items, driver).forEach((item, index) => {
    // ArduPilot keeps home in the first item and does not fly to it.
    if (driver === 'ardupilot' && index === 0) return
    if (item.command === 20) return report.unchecked.push({ index, reason: 'return' })
    if (item.command === 195 || !('altitudeM' in item)) return
    if (item.frame === 11) return report.unchecked.push({ index, reason: 'terrain' })
    if (item.frame === 5 && homeAltitudeM === undefined) return report.unchecked.push({ index, reason: 'sea-level' })
    const heightM = item.frame === 5 ? item.altitudeM - homeAltitudeM! : item.altitudeM, clearanceM = limitM - heightM
    report.checkedItems++
    // Both firmwares count reaching the limit as breaking it.
    if (clearanceM < marginM || clearanceM <= 0) report.blocked.push({ index, heightM, clearanceM })
  })
  report.clear = report.checkedItems > 0 && report.blocked.length === 0 && report.unchecked.length === 0
  return report
}

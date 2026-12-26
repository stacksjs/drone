import { expect, test } from 'bun:test'
import type { MissionItem } from '../../resources/functions/drone/drivers'
import { checkHeightLimit } from '../../resources/functions/drone/drivers'

const place = { latitudeDeg: 52, longitudeDeg: 5 } as const
const waypoint = (altitudeM: number, frame: 5 | 6 | 11 = 6) => ({ command: 16, frame, ...place, altitudeM } as const)
const takeoff = { command: 22, frame: 6, ...place, altitudeM: 12 } as const, land = { command: 21, frame: 6, ...place, altitudeM: 0 } as const
const px4 = { driver: 'px4', limitM: 15, marginM: 1 } as const

test('each item above the limit is named with its height', () => {
  const plan: MissionItem[] = [takeoff, { command: 178, speedMps: 2 }, waypoint(18), waypoint(12), land]
  expect(checkHeightLimit(plan, px4)).toEqual({ clear: false, limitM: 15, marginM: 1, checkedItems: 4, blocked: [{ index: 2, heightM: 18, clearanceM: -3 }], unchecked: [] })
  expect(checkHeightLimit(plan, { ...px4, limitM: 25 })).toMatchObject({ clear: true, blocked: [], unchecked: [] })
  expect(checkHeightLimit([{ ...takeoff, altitudeM: 16 }, land], px4).blocked.map(item => item.index)).toEqual([0])
})

test('reaching the limit breaks it, and the margin is kept below it', () => {
  expect(checkHeightLimit([waypoint(15)], { ...px4, marginM: 0 }).blocked).toEqual([{ index: 0, heightM: 15, clearanceM: 0 }])
  expect(checkHeightLimit([waypoint(14)], { ...px4, marginM: 0 }).clear).toBe(true)
  expect(checkHeightLimit([waypoint(14)], px4).clear).toBe(true)
  expect(checkHeightLimit([waypoint(14)], { ...px4, marginM: 1.5 }).blocked).toEqual([{ index: 0, heightM: 14, clearanceM: 1 }])
})

test('a height above sea level needs the altitude of home', () => {
  expect(checkHeightLimit([waypoint(112, 5)], px4)).toMatchObject({ clear: false, checkedItems: 0, blocked: [], unchecked: [{ index: 0, reason: 'sea-level' }] })
  expect(checkHeightLimit([waypoint(112, 5)], { ...px4, homeAltitudeM: 100 }).clear).toBe(true)
  expect(checkHeightLimit([waypoint(112, 5)], { ...px4, homeAltitudeM: 90 }).blocked).toEqual([{ index: 0, heightM: 22, clearanceM: -7 }])
  expect(checkHeightLimit([waypoint(12, 5)], { ...px4, homeAltitudeM: -5 }).blocked).toEqual([{ index: 0, heightM: 17, clearanceM: -2 }])
})

test('what cannot be checked is named and is never clear', () => {
  const plan: MissionItem[] = [waypoint(500, 5), takeoff, waypoint(10, 11), { command: 20 }]
  // ArduPilot does not fly to its first item, which holds home.
  expect(checkHeightLimit(plan, { ...px4, driver: 'ardupilot' })).toEqual({ clear: false, limitM: 15, marginM: 1, checkedItems: 1, blocked: [], unchecked: [{ index: 2, reason: 'terrain' }, { index: 3, reason: 'return' }] })
  expect(checkHeightLimit([waypoint(10, 5)], { ...px4, driver: 'ardupilot' })).toMatchObject({ clear: false, checkedItems: 0 })
})

test('turns count and a camera target does not', () => {
  const turns = { command: 18, frame: 6, ...place, altitudeM: 20, turns: 1, radiusM: 5, direction: 'clockwise' } as const
  expect(checkHeightLimit([waypoint(0, 5), takeoff, turns], { ...px4, driver: 'ardupilot' }).blocked.map(item => item.index)).toEqual([2])
  expect(checkHeightLimit([takeoff, { command: 195, frame: 6, ...place, altitudeM: 40 }], px4)).toMatchObject({ clear: true, checkedItems: 1 })
})

test('unusable input is refused instead of passing', () => {
  for (const limitM of [Number.NaN, 0, -1, 10_001]) expect(() => checkHeightLimit([takeoff], { ...px4, limitM })).toThrow('limit')
  for (const marginM of [Number.NaN, -1, 1001]) expect(() => checkHeightLimit([takeoff], { ...px4, marginM })).toThrow('margin')
  for (const homeAltitudeM of [Number.NaN, 10_001]) expect(() => checkHeightLimit([takeoff], { ...px4, homeAltitudeM })).toThrow('home altitude')
  expect(() => checkHeightLimit([takeoff], { ...px4, driver: 'other' as 'px4' })).toThrow('autopilot')
  expect(() => checkHeightLimit([takeoff], { ...px4, driver: 'ardupilot' })).toThrow('home')
})

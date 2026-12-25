import { expect, test } from 'bun:test'
import type { GeofenceRegion, MissionItem } from '../../resources/functions/drone/drivers'
import { checkRouteAgainstFence } from '../../resources/functions/drone/drivers'

const perDegree = Math.PI * 6371000 / 180
/** Metres north and east of a place at 52 degrees north, where a degree east is much shorter than one north. */
const at = (north: number, east: number, origin = { latitudeDeg: 52, longitudeDeg: 5 }) => ({
  latitudeDeg: origin.latitudeDeg + north / perDegree,
  longitudeDeg: ((origin.longitudeDeg + east / (perDegree * Math.cos(origin.latitudeDeg * Math.PI / 180))) + 540) % 360 - 180,
})
const start = at(0, 0)
const waypoint = (north: number, east: number) => ({ command: 16, frame: 6, ...at(north, east), altitudeM: 12 } as const)
const takeoff = { command: 22, frame: 6, ...start, altitudeM: 12 } as const, land = { command: 21, frame: 6, ...start, altitudeM: 0 } as const
const circle: GeofenceRegion = { kind: 'circle', rule: 'stay-outside', center: at(20, 0), radiusM: 6 }
const polygon = (rule: GeofenceRegion['rule'], corners: [number, number][]): GeofenceRegion => ({ kind: 'polygon', rule, vertices: corners.map(corner => at(...corner)) })
const notch = polygon('stay-inside', [[-8, -18], [38, -18], [38, 20], [26, 20], [26, -6], [14, -6], [14, 20], [-8, 20]])
const px4 = { driver: 'px4', start, marginM: 0 } as const
const legs = (report: ReturnType<typeof checkRouteAgainstFence>) => report.blocked.map(leg => [leg.fromIndex, leg.toIndex])

test('a leg through a closed circle is found although every place is allowed', () => {
  const plan: MissionItem[] = [takeoff, { command: 178, speedMps: 2 }, waypoint(30, 0), land]
  const report = checkRouteAgainstFence(plan, [circle], px4)
  expect(report).toMatchObject({ clear: false, checkedLegs: 3, unchecked: [] })
  expect(report.blocked).toEqual([{ fromIndex: 0, toIndex: 2, region: 0, clearanceM: 0 }, { fromIndex: 2, toIndex: 3, region: 0, clearanceM: 0 }])
})

test('a leg that leaves a stay-inside area through a notch is found', () => {
  expect(legs(checkRouteAgainstFence([takeoff, waypoint(30, 0), land], [notch], px4))).toEqual([[0, 1], [1, 2]])
  // Around the west side of the notch, 6 m from its edge.
  const around = [takeoff, waypoint(0, -12), waypoint(30, -12), waypoint(30, 0)]
  expect(checkRouteAgainstFence(around, [notch], px4)).toMatchObject({ clear: true, blocked: [], unchecked: [] })
  expect(checkRouteAgainstFence(around, [notch], { ...px4, marginM: 3.9 }).clear).toBe(true)
  const close = checkRouteAgainstFence(around, [notch], { ...px4, marginM: 4.1 })
  expect(legs(close)).toEqual([[2, 3]])
  expect(close.blocked[0]!.clearanceM).toBeCloseTo(4, 1)
})

test('the margin is measured from the edge in metres in every direction', () => {
  for (const [from, to] of [[[-50, 16], [50, 16]], [[36, -50], [36, 50]]] as [number, number][][]) {
    const plan = [waypoint(...from!), waypoint(...to!)], inner = { ...px4, start: at(...from!) }
    expect(checkRouteAgainstFence(plan, [circle], { ...inner, marginM: 9.9 }).clear).toBe(true)
    expect(legs(checkRouteAgainstFence(plan, [circle], { ...inner, marginM: 10.1 }))).toEqual([[0, 1]])
  }
})

test('stay-outside polygons and stay-inside circles use the right side', () => {
  const shed = polygon('stay-outside', [[10, -5], [20, -5], [20, 5], [10, 5]]), field: GeofenceRegion = { kind: 'circle', rule: 'stay-inside', center: start, radiusM: 40 }
  expect(legs(checkRouteAgainstFence([waypoint(30, 0)], [shed], px4))).toEqual([[null, 0]])
  expect(checkRouteAgainstFence([waypoint(0, 30)], [shed], px4).clear).toBe(true)
  // Both ends inside a stay-outside polygon, so no edge is crossed.
  expect(legs(checkRouteAgainstFence([waypoint(16, 0)], [shed], { ...px4, start: at(14, 0) }))).toEqual([[null, 0]])
  expect(checkRouteAgainstFence([waypoint(0, 30)], [field], { ...px4, marginM: 9 }).clear).toBe(true)
  expect(legs(checkRouteAgainstFence([waypoint(0, 30)], [field], { ...px4, marginM: 11 }))).toEqual([[null, 0]])
  expect(legs(checkRouteAgainstFence([waypoint(0, 45)], [field], px4))).toEqual([[null, 0]])
})

test('every region has to allow the leg and the report names the one that does not', () => {
  const field: GeofenceRegion = { kind: 'circle', rule: 'stay-inside', center: start, radiusM: 100 }
  expect(checkRouteAgainstFence([waypoint(30, 0)], [field, circle], px4).blocked).toEqual([{ fromIndex: null, toIndex: 0, region: 1, clearanceM: 0 }])
  const other: GeofenceRegion = { kind: 'circle', rule: 'stay-inside', center: at(0, 500), radiusM: 100 }
  expect(checkRouteAgainstFence([waypoint(30, 0)], [field, other], px4).blocked.map(leg => leg.region)).toEqual([1])
})

test('a leg through two opposite corners is found without a margin', () => {
  // The same coordinates for the corners and the leg, so it meets no edge between its ends.
  const corners = [[10, 10], [10, 20], [20, 20], [20, 10]] as [number, number][]
  expect(legs(checkRouteAgainstFence([waypoint(30, 30)], [polygon('stay-outside', corners)], px4))).toEqual([[null, 0]])
  const onCorners = { ...px4, start: at(10, 10) }
  expect(legs(checkRouteAgainstFence([waypoint(20, 20)], [polygon('stay-outside', corners)], onCorners))).toEqual([[null, 0]])
})

test('ArduPilot climbs where it stands and does not fly to its first item', () => {
  const elsewhere = { command: 16, frame: 5, ...at(500, 500), altitudeM: 10 } as const
  const plan: MissionItem[] = [elsewhere, { ...takeoff, ...at(30, 0) }, waypoint(0, 30)]
  expect(checkRouteAgainstFence(plan, [circle], { ...px4, driver: 'ardupilot' })).toMatchObject({ clear: true, checkedLegs: 1 })
  // PX4 flies to the place in its takeoff item.
  expect(legs(checkRouteAgainstFence(plan.slice(1), [circle], px4))).toEqual([[null, 0]])
})

test('a jump adds the leg back to its target', () => {
  // Out along the east side. Only the way back to item 1 crosses the circle.
  const plan: MissionItem[] = [takeoff, waypoint(5, 0), waypoint(20, 30), waypoint(35, 0), { command: 177, toIndex: 1, repeats: 2 }, waypoint(35, -30)]
  const report = checkRouteAgainstFence(plan, [circle], px4)
  expect(legs(report)).toEqual([[3, 1]])
  expect(report.checkedLegs).toBe(6)
  expect(checkRouteAgainstFence(plan.toSpliced(4, 1), [circle], px4).clear).toBe(true)
})

test('a camera target is not part of the route', () => {
  expect(checkRouteAgainstFence([waypoint(0, 10), { command: 195, frame: 6, ...at(20, 0), altitudeM: 0 }, waypoint(0, 20)], [circle], px4)).toMatchObject({ clear: true, checkedLegs: 2 })
})

test('what cannot be checked is named and is never clear', () => {
  const far: GeofenceRegion = { kind: 'circle', rule: 'stay-outside', center: at(0, -900), radiusM: 5 }
  expect(checkRouteAgainstFence([waypoint(0, 30), { command: 20 }], [far], px4)).toMatchObject({ clear: false, blocked: [], unchecked: [{ fromIndex: 0, toIndex: 1, reason: 'return' }] })
  expect(checkRouteAgainstFence([waypoint(0, 2500)], [far], px4)).toMatchObject({ clear: false, checkedLegs: 0, unchecked: [{ fromIndex: null, toIndex: 0, reason: 'length' }] })
  const turns: MissionItem[] = [waypoint(0, 0), { ...takeoff }, { command: 18, frame: 6, ...at(0, 30), altitudeM: 12, turns: 1, radiusM: 5, direction: 'clockwise' }, waypoint(0, 60)]
  expect(checkRouteAgainstFence(turns, [far], { ...px4, driver: 'ardupilot' })).toMatchObject({ clear: false, unchecked: [{ fromIndex: null, toIndex: 2, reason: 'turns' }, { fromIndex: 2, toIndex: 3, reason: 'turns' }] })
})

test('a route across the date line is measured the short way', () => {
  const origin = { latitudeDeg: -17, longitudeDeg: 179.9999 }, place = (north: number, east: number) => ({ command: 16, frame: 6, ...at(north, east, origin), altitudeM: 12 } as const)
  const closed: GeofenceRegion = { kind: 'circle', rule: 'stay-outside', center: at(0, 30, origin), radiusM: 5 }
  expect(place(0, 60).longitudeDeg).toBeLessThan(0)
  expect(legs(checkRouteAgainstFence([place(0, 60)], [closed], { ...px4, start: origin }))).toEqual([[null, 0]])
  expect(checkRouteAgainstFence([place(60, 0)], [closed], { ...px4, start: origin }).clear).toBe(true)
})

test('unusable input is refused instead of passing', () => {
  const plan = [waypoint(0, 30)]
  expect(() => checkRouteAgainstFence(plan, [], px4)).toThrow('needs a fence')
  for (const marginM of [Number.NaN, -1, 1001]) expect(() => checkRouteAgainstFence(plan, [circle], { ...px4, marginM })).toThrow('margin')
  for (const latitudeDeg of [Number.NaN, 71]) expect(() => checkRouteAgainstFence(plan, [circle], { ...px4, start: { latitudeDeg, longitudeDeg: 5 } })).toThrow('start')
  expect(() => checkRouteAgainstFence(plan, [circle], { ...px4, driver: 'other' as 'px4' })).toThrow('autopilot')
  // Only home, so there is no route to call clear.
  expect(checkRouteAgainstFence(plan, [circle], { ...px4, driver: 'ardupilot' })).toMatchObject({ clear: false, checkedLegs: 0 })
  expect(() => checkRouteAgainstFence([takeoff], [circle], { ...px4, driver: 'ardupilot' })).toThrow('home')
})

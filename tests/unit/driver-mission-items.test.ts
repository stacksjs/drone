import { expect, test } from 'bun:test'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import type { MissionItem, StoredMissionItem } from '../../resources/functions/drone/drivers/mission-items'
import { missionItemPayload, missionItems, normalizeMissionItem, parseMissionItem } from '../../resources/functions/drone/drivers/mission-items'

const place = { frame: 6 as const, latitudeDeg: 47.3977418, longitudeDeg: 8.5455938, altitudeM: 10 }
const steps: [keyof typeof vectors.packets, number, StoredMissionItem][] = [
  ['takeoff', 1, { command: 22, ...place }],
  ['hold', 2, { command: 19, ...place, frame: 5, altitudeM: 500, holdSeconds: 15 }],
  ['speed', 3, { command: 178, speedMps: 2.5 }],
  ['delay', 4, { command: 93, delaySeconds: 5 }],
  ['land', 5, { command: 21, ...place, altitudeM: 0 }],
  ['returnHome', 6, { command: 20 }],
  ['turns', 7, { command: 18, ...place, turns: 3, radiusM: 20, direction: 'counterclockwise' }],
  ['terrain', 8, { command: 19, ...place, frame: 11, altitudeM: 25, holdSeconds: 15 }],
  ['lookAt', 9, { command: 195, ...place, altitudeM: 0 }],
  ['lookAhead', 10, { command: 197 }],
  ['jump', 11, { command: 177, toIndex: 2, repeats: 3 }],
  ['photoDistance', 12, { command: 206, distanceM: 7.5, photoAtStart: true }],
  ['photos', 13, { command: 2000, photos: 5, intervalSeconds: 2, sequence: 0 }],
  ['photo', 14, { command: 2000, photos: 1, intervalSeconds: 0, sequence: 4 }],
]
const step = (name: string) => steps.find(entry => entry[0] === name)![2]
const frame = (payload: Uint8Array) => decodeDatagram(encodeFrameV2(73, payload, 1, 1, 1))[0]!
/** One stored item after `change` edits its raw fields. */
function stored(item: StoredMissionItem, change: (v: DataView, bytes: Uint8Array) => void) {
  const bytes = missionItemPayload(item, 1, 245, 191)
  change(new DataView(bytes.buffer), bytes)
  return frame(bytes)
}

test('every mission step matches an independent pymavlink vector', () => {
  for (const [name, seq, item] of steps) {
    expect(encodeFrameV2(73, missionItemPayload(item, seq, 1, 1), 11).toHex()).toBe(vectors.packets[name])
    const packet = decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
    expect(parseMissionItem(packet, 'ardupilot')).toEqual(item)
    if (name === 'terrain') expect(() => parseMissionItem(packet, 'px4')).toThrow('Only ArduPilot')
    else expect(parseMissionItem(packet, 'px4')).toEqual(item)
  }
})

test('ArduPilot readback values are accepted for ArduPilot only', () => {
  const answers: [StoredMissionItem, (v: DataView, bytes: Uint8Array) => void][] = [
    [steps[0]![2], (v, b) => { b[34] = 3; v.setFloat32(12, 0, true) }],
    [steps[1]![2], (v, b) => { b[34] = 0; v.setFloat32(8, 1, true) }],
    [steps[2]![2], (_, b) => { b[34] = 0 }],
    [steps[3]![2], (_, b) => { b[34] = 0 }],
    [steps[4]![2], (v, b) => { b[34] = 3; v.setFloat32(12, 1, true) }],
    [steps[5]![2], (_, b) => { b[34] = 0 }],
    [step('turns'), (_, b) => { b[34] = 3 }],
    [step('terrain'), (_, b) => { b[34] = 10 }],
    [step('lookAt'), (_, b) => { b[34] = 3 }],
    [step('jump'), (_, b) => { b[34] = 0 }],
    [step('photo'), (_, b) => { b[34] = 0 }],
  ]
  for (const [item, change] of answers) {
    expect(parseMissionItem(stored(item, change), 'ardupilot')).toEqual(item)
    expect(() => parseMissionItem(stored(item, change), 'px4')).toThrow()
  }
})

test('stored settings that would be lost are refused', () => {
  const [takeoff, hold, speed, delay, land, home, turns, lookAt, jump, distance, photos] = ['takeoff', 'hold', 'speed', 'delay', 'land', 'returnHome', 'turns', 'lookAt', 'jump', 'photoDistance', 'photos'].map(step) as [StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem]
  const param = (index: number, value: number) => (v: DataView) => v.setFloat32(index * 4, value, true)
  for (const [item, change] of [
    [takeoff, param(0, 15)], [takeoff, param(3, 90)], [land, param(0, 20)], [land, param(1, 1)], [land, param(3, -1)],
    [hold, param(2, 25)], [hold, param(2, -1)], [hold, param(3, 1)], [hold, param(0, 1.5)],
    [speed, param(0, 0)], [speed, param(2, 40)], [speed, param(1, -1)], [delay, param(1, 12)], [home, param(0, 1)],
    [home, (_: DataView, b: Uint8Array) => { b[36] = 0 }], [home, (_: DataView, b: Uint8Array) => { b[34] = 6 }],
    [hold, (_: DataView, b: Uint8Array) => { b[34] = 7 }],
    [home, (v: DataView) => v.setUint16(30, 177, true)], [home, (v: DataView) => v.setUint16(30, 203, true)],
    // A radius of zero means the autopilot's own setting, and part turns are stored differently.
    [turns, param(2, 0)], [turns, param(0, 0.5)], [turns, param(1, 1)], [turns, param(3, 1)],
    [lookAt, param(0, 2)], [jump, param(1, -1)], [jump, param(0, 2.5)], [jump, param(3, 1)], [distance, param(1, 20)], [distance, param(2, 2)],
    [photos, param(0, 1)], [photos, param(2, 0)], [photos, param(3, 3)], [jump, (v: DataView) => v.setInt32(16, 1, true)], [distance, (v: DataView) => v.setFloat32(24, 1, true)],
  ] as const) for (const driver of ['ardupilot', 'px4'] as const) expect(() => parseMissionItem(stored(item, change), driver)).toThrow()
})

test('invalid steps are refused before encoding', () => {
  for (const item of [
    { command: 19, ...place, holdSeconds: 1.5 }, { command: 19, ...place, holdSeconds: 0 }, { command: 93, delaySeconds: 3601 },
    { command: 178, speedMps: 0 }, { command: 178, speedMps: Number.NaN }, { command: 22, ...place, latitudeDeg: 91 },
    { command: 21, ...place, frame: 10 }, { command: 400 }, null,
    { command: 18, ...place, turns: 0.5, radiusM: 20, direction: 'clockwise' }, { command: 18, ...place, turns: 1, radiusM: 256, direction: 'clockwise' },
    { command: 18, ...place, turns: 1, radiusM: 20 }, { command: 177, toIndex: 1, repeats: -1 }, { command: 177, toIndex: 128, repeats: 1 },
    { command: 206, distanceM: -1 }, { command: 206, distanceM: 0, photoAtStart: true }, { command: 2000, photos: 0 }, { command: 2000, photos: 1 },
    { command: 2000, photos: 3 }, { command: 2000, photos: 3, intervalSeconds: 1, sequence: 1 },
  ]) expect(() => normalizeMissionItem(item as unknown as MissionItem)).toThrow()
})

test('ArduPilot keeps home in the first item, so only a waypoint may go there', () => {
  const plan: MissionItem[] = [{ command: 22, ...place }, { command: 20 }]
  expect(() => missionItems(plan, 'ardupilot')).toThrow('keeps home')
  expect(missionItems(plan, 'px4')).toHaveLength(2)
  expect(missionItems([{ command: 16, ...place }, ...plan], 'ardupilot')).toHaveLength(3)
  expect(missionItems([], 'ardupilot')).toEqual([])
})

test('a plan is refused whole when its firmware would lose or reject part of it', () => {
  const home: MissionItem = { command: 16, ...place }, jump = (toIndex: number): MissionItem => ({ command: 177, toIndex, repeats: 1 })
  const turns: MissionItem = { command: 18, ...place, turns: 1, radiusM: 20, direction: 'clockwise' }
  expect(() => missionItems([home, turns], 'px4')).toThrow('no mission item for turns')
  expect(missionItems([home, turns], 'ardupilot')).toHaveLength(2)
  expect(() => missionItems([{ ...home, frame: 11 }], 'px4')).toThrow('no terrain altitude')
  expect(missionItems([home, { ...home, frame: 11 }], 'ardupilot')).toHaveLength(2)
  for (const driver of ['ardupilot', 'px4'] as const) {
    expect(missionItems([home, home, jump(1), home], driver)).toHaveLength(4)
    expect(() => missionItems([home, home, jump(4)], driver)).toThrow('another item of this plan')
    expect(() => missionItems([home, home, jump(2)], driver)).toThrow('another item of this plan')
    expect(() => missionItems([home, home, jump(3), jump(1)], driver)).toThrow('another item of this plan')
    expect(() => missionItems([home, home, ...Array.from({ length: 16 }, () => jump(1))], driver)).toThrow('at most 15 jumps')
    const photo = (sequence: number): MissionItem => ({ command: 2000, photos: 1, sequence })
    expect(missionItems([home, photo(1), photo(2)], driver)).toHaveLength(3)
    expect(() => missionItems([home, photo(1), photo(1)], driver)).toThrow('its own sequence number')
  }
  // Home is item 0 on ArduPilot, which ignores a jump to it.
  expect(() => missionItems([home, home, jump(0)], 'ardupilot')).toThrow('another item of this plan')
  expect(missionItems([home, home, jump(0)], 'px4')).toHaveLength(3)
})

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
]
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
    expect(parseMissionItem(decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!, 'px4')).toEqual(item)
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
  ]
  for (const [item, change] of answers) {
    expect(parseMissionItem(stored(item, change), 'ardupilot')).toEqual(item)
    expect(() => parseMissionItem(stored(item, change), 'px4')).toThrow()
  }
})

test('stored settings that would be lost are refused', () => {
  const [takeoff, hold, speed, delay, land, home] = steps.map(step => step[2]) as [StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem, StoredMissionItem]
  const param = (index: number, value: number) => (v: DataView) => v.setFloat32(index * 4, value, true)
  for (const [item, change] of [
    [takeoff, param(0, 15)], [takeoff, param(3, 90)], [land, param(0, 20)], [land, param(1, 1)], [land, param(3, -1)],
    [hold, param(2, 25)], [hold, param(2, -1)], [hold, param(3, 1)], [hold, param(0, 1.5)],
    [speed, param(0, 0)], [speed, param(2, 40)], [speed, param(1, -1)], [delay, param(1, 12)], [home, param(0, 1)],
    [home, (_: DataView, b: Uint8Array) => { b[36] = 0 }], [home, (_: DataView, b: Uint8Array) => { b[34] = 6 }],
    [hold, (_: DataView, b: Uint8Array) => { b[34] = 11 }],
    [home, (v: DataView) => v.setUint16(30, 177, true)],
  ] as const) for (const driver of ['ardupilot', 'px4'] as const) expect(() => parseMissionItem(stored(item, change), driver)).toThrow()
})

test('invalid steps are refused before encoding', () => {
  for (const item of [
    { command: 19, ...place, holdSeconds: 1.5 }, { command: 19, ...place, holdSeconds: 0 }, { command: 93, delaySeconds: 3601 },
    { command: 178, speedMps: 0 }, { command: 178, speedMps: Number.NaN }, { command: 22, ...place, latitudeDeg: 91 },
    { command: 21, ...place, frame: 11 }, { command: 400 }, null,
  ]) expect(() => normalizeMissionItem(item as unknown as MissionItem)).toThrow()
})

test('ArduPilot keeps home in the first item, so only a waypoint may go there', () => {
  const plan: MissionItem[] = [{ command: 22, ...place }, { command: 20 }]
  expect(() => missionItems(plan, 'ardupilot')).toThrow('keeps home')
  expect(missionItems(plan, 'px4')).toHaveLength(2)
  expect(missionItems([{ command: 16, ...place }, ...plan], 'ardupilot')).toHaveLength(3)
  expect(missionItems([], 'ardupilot')).toEqual([])
})

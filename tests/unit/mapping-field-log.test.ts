import { expect, test } from 'bun:test'
import { readFieldLog } from '../../resources/functions/drone/mapping/field-log'
import { registerPlane } from '../../resources/functions/drone/mapping/registration'

const hash = 'a'.repeat(64)
const utc = 'requestId,exposureUtcMs\nsession:1,1796000000000\n'
const crs = 'EPSG:32611'
const points = [
  ['northwest', 0, 0], ['northeast', 5000, 0], ['southeast', 5000, 5000], ['southwest', 0, 5000],
  ['a', 500, 500], ['b', 4500, 500], ['c', 2500, 4500],
] as const
const ground = 'pointId,role,crs,eastMm,northMm,boundMm\n' + points.map(([name, x, y], i) =>
  [name, i < 4 ? 'control' : 'check', crs, 500000000 + x, 4100000000 - y, 1].join(',')).reverse().join('\n') + '\n'
const header = 'requestId,imageSha256,pointId,x,y\n'
const rows = points.map(([name, x, y]) => ['session:1', hash, name, 20.5 + x / 10, 30.25 + y / 20].join(','))
const marks = header + rows.join('\n') + '\n'

test('reordered marks retain their camera coordinates, independent checks and clockwise polygon', () => {
  const shuffled = [6, 0, 4, 2, 5, 3, 1].map(i => rows[i]).join('\r\n')
  const log = readFieldLog(crs, utc, ground, header + shuffled)
  const observation = log.take('session:1', hash)
  expect(observation.exposureUtcMs).toBe(1796000000000)
  expect(observation.registration.control.map(p => p.id)).toEqual(points.slice(0, 4).map(p => p[0]))
  expect(observation.registration.checks.map(p => p.id)).toEqual(['a', 'b', 'c'])
  expect(registerPlane(observation.registration, 640, 480, 20).sample(500002500, 4099997500)).toMatchObject({ x: 270, y: 155 })
  expect(() => log.take('session:1', hash)).toThrow()
  log.finish()
})

test('reject ambiguous survey evidence, missing records, stray requests and changes of role or CRS', () => {
  for (const bad of [utc + 'session:1,1796000000000\n', utc.replace('1796000000000', '12345'),
    utc.replace('session', '=session'), utc.replace('session', 'other'), utc.replace('1796000000000', '1.796e12')])
    expect(() => readFieldLog(crs, bad, ground, marks)).toThrow()
  for (const bad of [ground.replace('northwest,control', 'northwest,check'), ground.replace('a,check', 'a,control'),
    ground.replace(crs, 'EPSG:32612'), ground + 'extra,check,EPSG:32611,500000001,4100000000,1\n',
    ground.replace('500005000,4100000000', '500000000,4100000000'), ground.replace('a,check', 'b,check')])
    expect(() => readFieldLog(crs, utc, bad, marks)).toThrow()
  for (const bad of [marks.replace(hash, 'b'.repeat(64)), marks.replace('session:1', 'session:2'),
    marks + rows[0], marks.replace('20.5,30.25', '640.1,30.25'), marks.replace('20.5,30.25', '20.5,481'),
    marks.replace('20.5', '=20.5'), marks.replace('20.5', 'NaN'), header + rows.slice(0, 6).join('\n')])
    expect(() => readFieldLog(crs, utc, ground, bad)).toThrow()
  const log = readFieldLog(crs, utc, ground, marks)
  expect(() => log.take('unknown:1', hash)).toThrow()
  expect(() => log.take('session:1', 'b'.repeat(64))).toThrow()
  expect(() => log.finish()).toThrow()
})

test('join three 560-frame logs by request even when identical images repeat across sessions', () => {
  const times = [], observations = []
  for (let i = 0; i < 1680; i++) {
    const key = 's-' + Math.floor(i / 40) + ':' + (i % 40 + 1)
    times.push(key + ',' + (1796000000000 + i * 1000))
    observations.push(...rows.map(row => row.replace('session:1', key)))
  }
  const log = readFieldLog(crs, 'requestId,exposureUtcMs\n' + times.reverse().join('\n'), ground,
    header + observations.reverse().join('\n'))
  for (let i = 0; i < 1680; i++) {
    const observation = log.take('s-' + Math.floor(i / 40) + ':' + (i % 40 + 1), hash)
    expect(observation.exposureUtcMs).toBe(1796000000000 + i * 1000)
    expect(observation.registration.checks[0]!.id).toBe('a')
  }
  log.finish()
})

test('only full still logs accept native coordinates beyond the preview bounds', () => {
  const table = header + points.map(([name, x, y]) => ['session:1', hash, name, 1056 + .6 * x, 1040 + .4 * y].join(',')).join('\n')
  expect(() => readFieldLog(crs, utc, ground, table)).toThrow()
  const log = readFieldLog(crs, utc, ground, table, 'full')
  const { registration } = log.take('session:1', hash)
  log.finish()
  const plane = registerPlane(registration, 4056, 3040, 20)
  expect(plane.residuals).toHaveLength(3)
  expect(plane.residuals.every(row => row.errorMm < .001)).toBe(true)
  for (const bad of [table.replace('4056', '4056.1'), table.replace('3040', '3041')])
    expect(() => readFieldLog(crs, utc, ground, bad, 'full')).toThrow()
})

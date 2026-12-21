import { expect, test } from 'bun:test'
import campaign from '../../examples/registration/campaign.json'
import { registerPlane } from '../../resources/functions/drone/mapping/registration'
import { stripStations } from '../../scripts/qualify-strip-map'
import { sharedControlPlan } from '../../resources/functions/drone/mapping/shared-control'
import { checkerCentres, checkerSearchMargin as margin } from '../../resources/functions/drone/mapping/checker-centres'

function checker(angle = 0, mode = 'clear') {
  const width = 128, height = 96, data = new Uint8Array(width * height * 4)
  const cos = Math.cos(angle), sin = Math.sin(angle)
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const x = i - 64, y = j - 48
    const u = x * cos - y * sin, v = x * sin + y * cos
    const bright = Math.max(Math.abs(u), Math.abs(v)) <= 17 && u * v > 0
    let value = bright ? 235 : 115
    if (mode === 'glare' && y < 0) value = 255
    if (mode === 'occluded' && x <= 0) value = 100
    if (mode === 'edge') value = x > 0 ? 230 : 120
    if (mode === 'blur') {
      let total = 0
      for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
        total += Math.max(Math.abs(x + dx), Math.abs(y + dy)) <= 17 && (x + dx) * (y + dy) > 0 ? 235 : 115
      }
      value = total / 441
    }
    const alpha = mode === 'masked' && x === 15 && y === -12 ? 0 : 255
    data.set([value, value, value, alpha], (j * width + i) * 4)
  }
  return { width, height, data }
}

test('rotated uncoded checker centres are review only, even for a single candidate', () => {
  for (let degrees = 0; degrees < 180; degrees += 5) {
    const scan = checkerCentres(checker(degrees * Math.PI / 180))
    expect(scan.registrationAllowed).toBe(false)
    expect(scan.candidates).toHaveLength(1)
    const p = scan.candidates[0]!
    expect(Math.hypot(p.x - 64.5, p.y - 48.5)).toBeLessThan(4)
    expect(p).not.toHaveProperty('id')
  }
})

test('rejects incomplete support, degraded quadrants and a single edge', () => {
  for (const mode of ['masked', 'occluded', 'glare', 'blur', 'edge'])
    expect(checkerCentres(checker(0, mode)).candidates).toEqual([])
  expect(() => checkerCentres({ ...checker(), width: 64 })).toThrow('RGBA')
})

test('an excessive number of peaks never produces a partial shortlist', () => {
  const width = 1024, height = 1024, data = new Uint8Array(width * height * 4).fill(255)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    if (((x >> 4) + (y >> 4)) % 2) data.fill(50, i, i + 3)
  }
  expect(checkerCentres({ width, height, data })).toEqual({ status: 'overloaded', candidates: [], registrationAllowed: false })
})

test('centre proposals cannot supply survey assignments or override held-out checks', () => {
  const scan = checkerCentres(checker())
  const { control, checks } = campaign.visits[0]!.images[0]!.registration
  const fit = (points: unknown[]) => registerPlane({ control: points, checks }, 120, 120, 20)
  expect(() => fit(control)).not.toThrow()
  expect(() => fit([scan.candidates[0], ...control.slice(1)])).toThrow()
  expect(() => fit([{ ...control[0], id: checks[0]!.id }, ...control.slice(1)])).toThrow()
  // A cyclic misassignment remains convex. Separate checks must catch it.
  const shifted = control.map((p, i) => {
    const { x, y } = control[(i + 1) % 4]!
    return { ...p, x, y }
  })
  expect(() => fit(shifted)).toThrow()
  expect(() => fit([{ ...control[0], x: 60, y: 60 }, ...control.slice(1)])).toThrow()
})

test('quantifies the checker search margin on the planned preview before assuming labour savings', () => {
  const stations = stripStations()
  for (const station of stations) {
    expect((34 * station.dx).toFixed(2)).toBe('4.22')
    expect((34 * station.dy).toFixed(2)).toBe('4.22')
  }
  for (const layout of ['inside', 'extended'] as const) {
    const { photos } = sharedControlPlan(stations, layout)
    const supported = photos.filter(({ control }, i) => {
      const { west, north, dx, dy } = stations[i]!
      return control.every(p => {
        const x = (p.eastMm / 1000 - west) / dx, y = (p.southMm / 1000 - north) / dy
        return x >= margin && x <= 640 - margin && y >= margin && y <= 480 - margin
      })
    })
    expect(supported.length).toBe(layout === 'inside' ? 360 : 504)
  }
})

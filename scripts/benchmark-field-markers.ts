import assert from 'node:assert/strict'
import { createMarkerScanner } from '../resources/functions/drone/mapping/coded-survey'
import { fieldMarkerWords } from '../resources/functions/drone/mapping/field-markers'
import { measurePlanarOffsets } from '../resources/functions/drone/mapping/registration'
import { sharedControlPlan, type MarkerLayout } from '../resources/functions/drone/mapping/shared-control'
import { stripStations } from './qualify-strip-map'

type Site = { eastMm: number, southMm: number }
type Offset = { eastMm: number, northMm: number }
const delta = (a: Offset, b: Offset) => Math.hypot(a.eastMm - b.eastMm, a.northMm - b.northMm)
const preview = { width: 640, height: 480, sideM: 4.2 }
const full = { width: 4056, height: 3040, sideM: .7 }
const visits = [[0, 0], [.4, -.35]] as const

function stats(values: number[]) {
  if (!values.length) return { count: 0, maximumMm: null, rmsMm: null }
  return { count: values.length, maximumMm: Math.max(...values),
    rmsMm: Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length) }
}

export function benchmarkFieldMarkers(layout: MarkerLayout, inset = false, mode: 'preview' | 'full' | 'rotated' = 'preview') {
  const { width, height, sideM } = mode === 'preview' ? preview : full
  const angles = mode === 'rotated' ? [0, .5, -1, 3, -15, 30, 45] : [0]
  const stations = stripStations()
  const original = sharedControlPlan(stations, layout)
  // Station bounds already reserve 500 mm. Add 2 m for a total of 2.5 m
  // from the image edge without moving the physical targets or changing roles.
  const plan = inset ? sharedControlPlan(stations.map(p => ({ left: p.left + 2000, right: p.right - 2000,
    top: p.top + 2000, bottom: p.bottom - 2000 })), layout) : original
  const positions: Site[] = [...original.controls, ...original.checks]
  const ids = new Map<Site, number>()
  for (const role of ['controls', 'checks'] as const) {
    assert.equal(original[role].length, plan[role].length)
    for (const p of plan[role]) {
      const same = original[role].find(q => p.eastMm === q.eastMm && p.southMm === q.southMm)
      assert(same)
      ids.set(p, positions.indexOf(same))
    }
  }
  const words = fieldMarkerWords()
  assert(positions.length <= words.length && ids.size === positions.length)
  const scanner = createMarkerScanner(width, height, 'field-6-v1')
  const data = new Uint8Array(width * height * 4)
  const repeat: number[] = []
  const baseline = new Map<string, Offset>()
  const runs = visits.map(([shiftX, shiftY], visit) => {
    const residuals: number[] = [], joins: number[] = []
    const prior = new Map<number, { strip: number, offset: Offset }[]>()
    let visible = 0, wrong = 0, four = 0, complete = 0
    for (const [slot, station] of stations.entries()) {
      const { west, north } = station
      // Same ground footprint, independently rasterized at the chosen resolution.
      const dx = station.dx * preview.width / width, dy = station.dy * preview.height / height
      const strip = Math.floor(slot / 80)
      if (mode !== 'preview' && slot % 8 === 0) {
        Bun.gc(true)
        if (import.meta.main && slot % 80 === 0)
          console.error(JSON.stringify({ layout, visit, strip, rssBytes: process.memoryUsage().rss }))
      }
      data.fill(255)
      const centres = new Map<number, { x: number, y: number }>()
      const w = sideM / dx, h = sideM / dy
      // Paint every physical target in view, including clipped and unrequested faces.
      for (const [code, p] of positions.entries()) {
        const x = (p.eastMm / 1000 - west) / dx + shiftX, y = (p.southMm / 1000 - north) / dy + shiftY
        // Fix each target's orientation in ground coordinates across
        // both visits. Project the full black square, including corners.
        const angle = angles[code % angles.length]! * Math.PI / 180
        const c = Math.cos(angle), s = Math.sin(angle), span = Math.abs(c) + Math.abs(s)
        const l = x - w * span / 2, t = y - h * span / 2
        if (l >= width || t >= height || l + w * span <= 0 || t + h * span <= 0) continue
        centres.set(code, { x, y })
        for (let j = Math.max(0, Math.ceil(t - .5)); j < Math.min(height, t + h * span - .5); j++) {
          for (let i = Math.max(0, Math.ceil(l - .5)); i < Math.min(width, l + w * span - .5); i++) {
            const rx = (i + .5 - x) / w, ry = (j + .5 - y) / h
            const u = angle ? Math.floor(4 + 8 * (c * rx + s * ry)) : Math.floor(8 * (i + .5 - l) / w)
            const v = angle ? Math.floor(4 + 8 * (c * ry - s * rx)) : Math.floor(8 * (j + .5 - t) / h)
            if (u < 0 || v < 0 || u >= 8 || v >= 8) continue
            if (u > 0 && v > 0 && u < 7 && v < 7 && words[code]![(v - 1) * 6 + u - 1] === '1') continue
            const offset = 4 * (j * width + i)
            data.fill(0, offset, offset + 3)
          }
        }
      }
      const scan = scanner.scan({ width, height, data })
      assert.equal(scan.status, 'review')
      assert.equal(scan.registrationAllowed, false)
      const matches = new Map<number, { x: number, y: number }>()
      for (const r of scan.readings) {
        const p = centres.get(r.code)
        if (!p || scan.duplicates.includes(r.code) || Math.hypot(p.x - r.x, p.y - r.y) > 1) wrong++
        else matches.set(r.code, r)
      }
      const photo = plan.photos[slot]!
      function observations(points: Site[]) {
        return points.flatMap((p) => {
          const code = ids.get(p)!, found = matches.get(code)
          if (!found) return []
          return [{ code, x: found.x, y: found.y, eastMm: 500000000 + p.eastMm, northMm: 5000000000 - p.southMm }]
        })
      }
      const controls = observations(photo.control), checks = observations(photo.checks)
      visible += controls.length + checks.length
      if (controls.length !== 4) continue
      four++
      if (checks.length !== photo.checks.length) continue
      complete++
      // Oracle correspondence for diagnostics only. Never register or fill a missing mark.
      const errors = measurePlanarOffsets(controls, checks)
      for (const [i, offset] of errors.entries()) {
        residuals.push(offset.errorMm)
        const code = checks[i]!.code, key = slot + '/' + code
        if (!visit) baseline.set(key, offset)
        else if (baseline.has(key)) repeat.push(delta(offset, baseline.get(key)!))
        const seen = prior.get(code) ?? []
        for (const other of seen) if (other.strip === strip - 1) joins.push(delta(offset, other.offset))
        seen.push({ strip, offset })
        prior.set(code, seen)
      }
    }
    return { shiftX, shiftY, visible, wrong, four, complete, heldOut: stats(residuals), adjacentStripPairs: stats(joins) }
  })
  return { layout, angles, width, height, captureVerified: false, decodedPixelsPerVisit: width * height * stations.length,
    insetMm: inset ? 2500 : 500, evidence: 'synthetic', registrationAllowed: false, sideM, photos: stations.length,
    positions: positions.length, requested: plan.summary.observations, runs, repeatedChecks: stats(repeat) }
}

if (import.meta.main && process.argv[2] === '--rotated') {
  console.log(JSON.stringify([benchmarkFieldMarkers('inside', false, 'rotated'),
    benchmarkFieldMarkers('extended', false, 'rotated')], null, 2))
}
else if (import.meta.main && process.argv[2] === '--full') {
  console.log(JSON.stringify([benchmarkFieldMarkers('inside', false, 'full'),
    benchmarkFieldMarkers('extended', false, 'full')], null, 2))
}
else if (import.meta.main) {
  assert.throws(() => benchmarkFieldMarkers('inside', true), /Too little shared control in frame/)
  console.log(JSON.stringify([benchmarkFieldMarkers('inside'), benchmarkFieldMarkers('extended'),
    benchmarkFieldMarkers('extended', true)], null, 2))
}

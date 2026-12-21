import { expect, test } from 'bun:test'
import { agricultureImagePreview, agricultureLayerPreview } from '../../resources/functions/drone/agriculture/presentation'
import { capturePixel } from '../../resources/functions/drone/agriculture/photo-pixel'
import { simulateAgriculture } from '../../resources/functions/drone/agriculture/runtime'
import { calibrateAgricultureImage } from '../../resources/functions/drone/agriculture/radiometry'
import { processAgriculture } from '../../resources/functions/drone/agriculture/layer'

test('agriculture previews use actual retained visible bytes, fixed numeric index colours and grey uncovered support', () => {
  const run = simulateAgriculture({ seconds: 10 })
  const frame = run.captures[0]!
  const calibrated = calibrateAgricultureImage(run.plan.config.radiometry, frame.image, frame.capturedAtMs)
  const visible = decodeURIComponent(agricultureImagePreview(frame, calibrated, 'visible'))
  expect(visible).toContain('width="96" height="72"')
  const rgb = [...frame.image.rgba.slice(0, 3)].map(n => n.toString(16).padStart(2, '0')).join('')
  expect(visible).toContain(`fill="#${rgb}"`)
  const index = decodeURIComponent(agricultureImagePreview(frame, calibrated, 'ndvi'))
  expect(index).not.toBe(visible)
  const empty = processAgriculture(simulateAgriculture({ seconds: 8 }))
  expect(empty.observedAreaM2).toBe(0)
  expect(decodeURIComponent(agricultureLayerPreview(empty))).toContain('fill="#262626"')
  expect(() => agricultureLayerPreview({ ...empty, cells: [] })).toThrow()
})

test('a photo tap requires the displayed capture and maps the half-open viewport to sensor pixels', () => {
  const source = { width: 96, height: 72 }
  const rect = { left: -40.5, top: 20.25, width: 288, height: 216 }
  const target = { complete: true, currentSrc: 'photo-a', naturalWidth: 96, naturalHeight: 72, getBoundingClientRect: () => rect }
  const tap = (clientX: number, clientY: number, overrides = {}) => capturePixel(source, 'photo-a',
    { target: { ...target, ...overrides }, clientX, clientY } as unknown as MouseEvent)
  expect(tap(-40.5, 20.25)).toEqual({ x: 0, y: 0 })
  expect(tap(247.49, 236.24)).toEqual({ x: 95, y: 71 })
  expect(tap(141, 120.75)).toEqual({ x: 60, y: 33 })
  expect(tap(247.5, 22)).toBeNull()
  expect(tap(10, 236.25)).toBeNull()
  expect(tap(10, 25, { currentSrc: 'photo-b' })).toBeNull()
  expect(tap(10, 25, { complete: false })).toBeNull()
  expect(tap(10, 25, { naturalWidth: 0 })).toBeNull()
  expect(tap(10, 25, { naturalHeight: 71 })).toBeNull()
})

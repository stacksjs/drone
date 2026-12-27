import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { VisionCalibration, VisionCalibrationReport, VisionValidationSample } from '../vision/types'

function fail(message: string): never { throw new RangeError(`Unqualified vision measurement: ${message}`) }
function record(value: unknown, fields: string[], name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(value, key))) fail(`${name} fields`)
}
function number(value: unknown, min: number, max: number, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(name)
}
function identifier(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512 || /[\u0000-\u001F\u007F]/.test(value)) fail(name)
}
function tuple(value: unknown, length: number, limit: number, name: string): void {
  if (!Array.isArray(value) || value.length !== length) fail(name)
  for (const n of value) number(n, -limit, limit, name)
}
function quaternion(value: unknown): asserts value is Quaternion {
  tuple(value, 4, 1, 'quaternion')
  if (Math.abs(Math.hypot(...value as number[]) - 1) > 1e-6) fail('quaternion norm')
}
function rotate(q: Quaternion, vector: SensorVector): SensorVector {
  const [w, x, y, z] = q, [a, b, c] = vector
  return [(1 - 2 * (y * y + z * z)) * a + 2 * (x * y - z * w) * b + 2 * (x * z + y * w) * c, 2 * (x * y + z * w) * a + (1 - 2 * (x * x + z * z)) * b + 2 * (y * z - x * w) * c, 2 * (x * z - y * w) * a + 2 * (y * z + x * w) * b + (1 - 2 * (x * x + y * y)) * c]
}
function dimension(value: unknown): void { number(value, 16, 8192, 'image dimension'); if (!Number.isInteger(value)) fail('integer image dimension') }
function evidence(value: unknown): void { if (value !== 'synthetic' && value !== 'declared-bench') fail('evidence') }

/** Brown5 Jacobian is symmetric. This conservative norm bound certifies no folds on radius <=2. */
function jacobianLowerBound(c: VisionCalibration): number {
  const [k1, k2, p1, p2, k3] = c.intrinsics.distortion
  return 1 - 12 * Math.abs(k1) - 80 * Math.abs(k2) - 448 * Math.abs(k3) - 16 * (Math.abs(p1) + Math.abs(p2))
}
function forward(x: number, y: number, c: VisionCalibration, point: [number, number]) {
  const k = c.intrinsics.distortion
  const r2 = x * x + y * y, radial = 1 + k[0] * r2 + k[1] * r2 ** 2 + k[4] * r2 ** 3
  point[0] = x * radial + 2 * k[2] * x * y + k[3] * (r2 + 2 * x * x)
  point[1] = y * radial + k[2] * (r2 + 2 * y * y) + 2 * k[3] * x * y
  return radial
}
function distort(x: number, y: number, c: VisionCalibration): [number, number, number, number, number] {
  const [k1, k2, p1, p2, k3] = c.intrinsics.distortion
  const point: [number, number] = [0, 0]
  const r2 = x * x + y * y, radial = forward(x, y, c, point)
  const slope = 2 * (k1 + 2 * k2 * r2 + 3 * k3 * r2 ** 2)
  return [point[0], point[1], radial + x * x * slope + 2 * p1 * y + 6 * p2 * x, x * y * slope + 2 * p1 * x + 2 * p2 * y, radial + y * y * slope + 6 * p1 * y + 2 * p2 * x]
}
function ray(pixel: [number, number], c: VisionCalibration): SensorVector {
  tuple(pixel, 2, 8192, 'pixel')
  if (pixel[0] < 0 || pixel[1] < 0 || pixel[0] > c.output.width || pixel[1] > c.output.height) fail('pixel outside calibrated output')
  const i = c.intrinsics, crop = c.output.crop
  const u = (crop[0] + pixel[0] * crop[2] / c.output.width - i.cx) / i.fx
  const v = (crop[1] + pixel[1] * crop[3] / c.output.height - i.cy) / i.fy
  let x = u, y = v
  for (let iteration = 0; iteration < 30; iteration++) {
    if (Math.hypot(x, y) > 2) fail('ray outside certified lens domain')
    const [dx, dy, a, b, d] = distort(x, y, c)
    const ex = dx - u, ey = dy - v, det = a * d - b * b
    if (det <= 0.01 || !Number.isFinite(det)) fail('distortion Jacobian')
    if (Math.hypot(ex * i.fx, ey * i.fy) < 1e-7) return [x, y, 1]
    x -= (d * ex - b * ey) / det
    y -= (a * ey - b * ex) / det
  }
  return fail('distortion inversion did not converge')
}
function bodyPoint(pixel: [number, number], depth: number, c: VisionCalibration): SensorVector {
  const result = rotate(c.extrinsics.quaternionWxyz, ray(pixel, c).map(n => n * depth) as SensorVector)
  return result.map((n, index) => n + c.extrinsics.translationM[index]!) as SensorVector
}
function validateCalibration(value: VisionCalibration): VisionCalibration {
  record(value, ['version', 'id', 'cameraId', 'modeId', 'evidence', 'intrinsics', 'output', 'extrinsics', 'uncertainty', 'timing'], 'calibration')
  if (value.version !== 1) fail('calibration version')
  identifier(value.id, 'calibration id'); identifier(value.cameraId, 'camera id'); identifier(value.modeId, 'mode id'); evidence(value.evidence)
  const i = value.intrinsics, o = value.output, e = value.extrinsics, u = value.uncertainty, t = value.timing
  record(i, ['width', 'height', 'fx', 'fy', 'cx', 'cy', 'distortion'], 'intrinsics')
  dimension(i.width); dimension(i.height)
  number(i.fx, i.width / 10, i.width * 10, 'fx'); number(i.fy, i.height / 10, i.height * 10, 'fy')
  number(i.cx, 0, i.width, 'cx'); number(i.cy, 0, i.height, 'cy'); tuple(i.distortion, 5, 1, 'Brown5 distortion')
  record(o, ['width', 'height', 'crop'], 'output'); dimension(o.width); dimension(o.height); tuple(o.crop, 4, 8192, 'crop')
  if (o.crop.some(n => !Number.isInteger(n)) || o.crop[0] < 0 || o.crop[1] < 0 || o.crop[2] < 16 || o.crop[3] < 16 || o.crop[0] + o.crop[2] > i.width || o.crop[1] + o.crop[3] > i.height) fail('crop outside calibrated sensor mode')
  record(e, ['quaternionWxyz', 'translationM'], 'extrinsics'); quaternion(e.quaternionWxyz); tuple(e.translationM, 3, 2, 'extrinsic translation')
  record(u, ['pixelSigmaPx', 'depthSigmaM', 'translationSigmaM', 'rotationSigmaRad', 'modelSigmaM'], 'uncertainty')
  number(u.pixelSigmaPx, 0.1, 10, 'pixel uncertainty'); number(u.depthSigmaM, 0.0001, 1, 'depth uncertainty'); number(u.translationSigmaM, 0.0001, 0.5, 'translation uncertainty'); number(u.rotationSigmaRad, 0.00001, 0.2, 'rotation uncertainty'); number(u.modelSigmaM, 0.0001, 0.05, 'model uncertainty')
  record(t, ['clockUncertaintyMs', 'maxSkewMs', 'maxAgeMs'], 'timing'); number(t.clockUncertaintyMs, 0, 20, 'camera clock uncertainty'); number(t.maxSkewMs, 0, 20, 'synchronization budget'); number(t.maxAgeMs, 1, 200, 'age budget')
  if (jacobianLowerBound(value) < 0.1) fail('lens may fold inside certified domain')
  for (const pixel of [[0, 0], [o.width, 0], [0, o.height], [o.width, o.height]] as [number, number][]) ray(pixel, value)
  return structuredClone(value)
}

/** Certified Brown5 camera geometry shared by tracking and survey collection. */
export function createCalibratedCamera(calibration: VisionCalibration, heldOut: VisionValidationSample[]) {
  const c = validateCalibration(calibration)
  if (!Array.isArray(heldOut) || heldOut.length < 6 || heldOut.length > 256) fail('six to 256 independent held-out samples required')
  const ids = new Set<string>(), depths: number[] = [], xs: number[] = [], ys: number[] = [], errors: number[] = []
  for (const sample of heldOut) {
    record(sample, ['id', 'pixel', 'opticalDepthM', 'bodyPointM'], 'validation sample'); identifier(sample.id, 'validation id')
    if (ids.has(sample.id)) fail('duplicate held-out sample'); ids.add(sample.id)
    number(sample.opticalDepthM, 0.25, 100, 'validation depth'); tuple(sample.bodyPointM, 3, 5000, 'validation body point')
    const calculated = bodyPoint(sample.pixel, sample.opticalDepthM, c)
    errors.push(Math.hypot(...calculated.map((n, index) => n - sample.bodyPointM[index]!)))
    depths.push(sample.opticalDepthM); xs.push(sample.pixel[0]); ys.push(sample.pixel[1])
  }
  const principalX = (c.intrinsics.cx - c.output.crop[0]) * c.output.width / c.output.crop[2], principalY = (c.intrinsics.cy - c.output.crop[1]) * c.output.height / c.output.crop[3]
  if (!(Math.min(...xs) < principalX && Math.max(...xs) > principalX && Math.min(...ys) < principalY && Math.max(...ys) > principalY) || Math.max(...xs) - Math.min(...xs) < c.output.width / 4 || Math.max(...ys) - Math.min(...ys) < c.output.height / 4 || Math.max(...depths) / Math.min(...depths) < 1.5) fail('held-out coverage needs both image axes and multiple depths')
  const report: VisionCalibrationReport = { calibrationId: c.id, evidence: c.evidence, samples: heldOut.length, rmsErrorM: Math.sqrt(errors.reduce((sum, n) => sum + n * n, 0) / errors.length), maxErrorM: Math.max(...errors), minDepthM: Math.min(...depths), maxDepthM: Math.max(...depths), physicalCalibrationVerified: false }
  if (report.maxErrorM > 0.15 || report.maxErrorM > c.uncertainty.modelSigmaM * 3) fail('held-out residual exceeds declared model budget')
  const pixelRaySigma = c.uncertainty.pixelSigmaPx * Math.hypot(c.output.crop[2] / c.output.width / c.intrinsics.fx, c.output.crop[3] / c.output.height / c.intrinsics.fy) / jacobianLowerBound(c)
  const { width, height, crop } = c.output, i = c.intrinsics
  function projectInto(x: number, y: number, pixel: [number, number]) {
    forward(x, y, c, pixel)
    pixel[0] = (pixel[0] * i.fx + i.cx - crop[0]) * width / crop[2]
    pixel[1] = (pixel[1] * i.fy + i.cy - crop[1]) * height / crop[3]
  }
  function projectEdge(x: number, y: number): [number, number] | null {
    const pixel: [number, number] = [0, 0]
    projectInto(x, y, pixel)
    return pixel[0] >= 0 && pixel[0] <= c.output.width && pixel[1] >= 0 && pixel[1] <= c.output.height ? pixel : null
  }
  function projectRaster(x: number, y: number): [number, number] | null {
    const pixel: [number, number] = [0, 0]
    projectInto(x, y, pixel)
    return pixel[0] >= 0 && pixel[0] < c.output.width && pixel[1] >= 0 && pixel[1] < c.output.height ? pixel : null
  }
  return {
    /** Map an ideal output pixel centre to the distorted source in outer-edge coordinates. */
    sourcePixel(u: number, v: number): [number, number] | null {
      number(u, 0, width, 'column')
      number(v, 0, height, 'row')
      const x = (crop[0] + u * crop[2] / width - i.cx) / i.fx
      const y = (crop[1] + v * crop[3] / height - i.cy) / i.fy
      return Math.hypot(x, y) <= 2 ? projectEdge(x, y) : null
    },
    /** Nearest source RGBA byte offsets. Pixel centres outside the lens or raster are gaps. */
    sourceOffsets() {
      const offsets = new Int32Array(width * height)
      const columns = new Float64Array(width)
      for (let u = 0; u < width; u++) columns[u] = (crop[0] + (u + 0.5) * crop[2] / width - i.cx) / i.fx
      const pixel: [number, number] = [0, 0]
      let masked = 0
      for (let v = 0; v < height; v++) {
        const y = (crop[1] + (v + 0.5) * crop[3] / height - i.cy) / i.fy
        for (let u = 0; u < width; u++) {
          const x = columns[u]!
          if (Math.hypot(x, y) <= 2) {
            projectInto(x, y, pixel)
            if (pixel[0] >= 0 && pixel[0] < width && pixel[1] >= 0 && pixel[1] < height) {
              offsets[v * width + u] = (Math.floor(pixel[1]) * width + Math.floor(pixel[0])) * 4
              continue
            }
          }
          offsets[v * width + u] = -1
          masked++
        }
      }
      return { offsets, masked }
    },
    get calibration() { return structuredClone(c) },
    get report() { return structuredClone(report) },
    get originBodyM(): SensorVector { return [...c.extrinsics.translationM] },
    pixelRaySigma,
    opticalRay(pixel: [number, number]): SensorVector { return ray(pixel, c) },
    bodyRay(pixel: [number, number]): SensorVector { return rotate(c.extrinsics.quaternionWxyz, ray(pixel, c)) },
    bodyPoint(pixel: [number, number], opticalZ: number): SensorVector {
      number(opticalZ, report.minDepthM, report.maxDepthM, 'depth outside held-out coverage')
      return bodyPoint(pixel, opticalZ, c)
    },
    projectBodyPoint(point: SensorVector): [number, number] | null {
      tuple(point, 3, 5000, 'body point')
      const translated = point.map((n, i) => n - c.extrinsics.translationM[i]!) as SensorVector
      const [w, x, y, z] = c.extrinsics.quaternionWxyz
      const optical = rotate([w, -x, -y, -z], translated)
      if (optical[2] < report.minDepthM || optical[2] > report.maxDepthM || Math.hypot(optical[0], optical[1]) / optical[2] > 2) return null
      return projectRaster(optical[0] / optical[2], optical[1] / optical[2])
    },
    projectBodyPointInto(dx: number, dy: number, dz: number, out: [number, number]): boolean {
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
        || Math.abs(dx) > 5000 || Math.abs(dy) > 5000 || Math.abs(dz) > 5000) fail('body point')
      const a = dx - c.extrinsics.translationM[0]
      const b = dy - c.extrinsics.translationM[1]
      const d = dz - c.extrinsics.translationM[2]
      const [w, qx, qy, qz] = c.extrinsics.quaternionWxyz
      const x = -qx, y = -qy, z = -qz
      const ox = (1 - 2 * (y * y + z * z)) * a + 2 * (x * y - z * w) * b + 2 * (x * z + y * w) * d
      const oy = 2 * (x * y + z * w) * a + (1 - 2 * (x * x + z * z)) * b + 2 * (y * z - x * w) * d
      const oz = 2 * (x * z - y * w) * a + 2 * (y * z + x * w) * b + (1 - 2 * (x * x + y * y)) * d
      if (oz < report.minDepthM || oz > report.maxDepthM || Math.hypot(ox, oy) / oz > 2) return false
      const nx = ox / oz, ny = oy / oz
      const k = c.intrinsics.distortion
      const r2 = nx * nx + ny * ny
      const radial = 1 + k[0] * r2 + k[1] * r2 * r2 + k[4] * r2 * r2 * r2
      const distX = nx * radial + 2 * k[2] * nx * ny + k[3] * (r2 + 2 * nx * nx)
      const distY = ny * radial + k[2] * (r2 + 2 * ny * ny) + 2 * k[3] * nx * ny
      const px = (distX * i.fx + i.cx - crop[0]) * width / crop[2]
      const py = (distY * i.fy + i.cy - crop[1]) * height / crop[3]
      if (px >= 0 && px < width && py >= 0 && py < height) {
        out[0] = px
        out[1] = py
        return true
      }
      return false
    },
    projectBodyPointVisible(dx: number, dy: number, dz: number): boolean {
      const out: [number, number] = [0, 0]
      return this.projectBodyPointInto(dx, dy, dz, out)
    },
  }
}

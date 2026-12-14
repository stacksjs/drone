import { expect, test } from 'bun:test'
import { utmPoint } from '../../resources/functions/drone/mapping/utm'

test('cell centres match independent Proj4js 2.23.0 WGS84 fixtures including false northing and longitude wrap', () => {
  const cases = [
    ['EPSG:32611', 500000.5, 4099999.5, -116.9999943771062, 37.04621796872878],
    ['EPSG:32611', 500011.5, 4099992.5, -116.99987067354985, 37.04615486814247],
    ['EPSG:32756', 334368.634, 6250948.345, 151.20930000373045, -33.868800003526],
    ['EPSG:32632', 691875.632, 6098907.825, 11.999999997766233, 54.99999999889382],
    ['EPSG:32601', 465000, 9300000, -179.87644592088833, 83.74052071901255],
    ['EPSG:32760', 545000, 1150000, 179.25693554966304, -79.70919515953757],
    ['EPSG:32660', 834000, 100, -179.9998075619695, 0.0009034829444413916],
  ] as const
  for (const [crs, east, north, lon, lat] of cases) {
    const point = utmPoint(crs, east, north)
    expect(point[0]).toBeCloseTo(lon, 8)
    expect(point[1]).toBeCloseTo(lat, 8)
  }
})

test('reject malformed zones, unsupported grids, non-finite and polar positions', () => {
  for (const crs of ['EPSG:32600', 'EPSG:32761', 'EPSG:4326', '32611']) expect(() => utmPoint(crs, 500000, 4100000)).toThrow()
  for (const east of [NaN, Infinity, 99999, 900001]) expect(() => utmPoint('EPSG:32611', east, 4100000)).toThrow()
  for (const north of [NaN, -1, 9500000, 10000000]) expect(() => utmPoint('EPSG:32611', 500000, north)).toThrow()
  expect(() => utmPoint('EPSG:32756', 500000, 1000000)).toThrow()
})

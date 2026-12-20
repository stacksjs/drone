// Synthetic rectangle away from the equator. These capacities bracket a numerical
// cutoff for the second pack, far more closely than any physical measurement.
export const reserveField = JSON.stringify({
  type: 'Polygon',
  coordinates: [[[4.9995, 51.9998], [5.0005, 51.9998], [5.0005, 52.0002], [4.9995, 52.0002], [4.9995, 51.9998]]],
})

export const reserveCases = [
  { availableWh: 69.4209603904005, ends: ['lane-8', 'lane-12', 'lane-17', 'lane-21', 'lane-29'] },
  { availableWh: 69.4209603904007, ends: ['lane-8', 'lane-15', 'lane-21', 'lane-29'] },
]

export function reserveCamera(camera: { power: object }, availableWh: number) {
  const origin = { latitudeDeg: 52, longitudeDeg: 5, ellipsoidHeightM: 0 }
  return { ...camera, headingDeg: 165, origin, power: { ...camera.power, availableWh } }
}

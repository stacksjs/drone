import { numericPacket } from './packets'
import { electricalSupply, fictionalPack, renderElectricalMeasurement } from '../electrical'

/** Fictional electrical law, not identified motor, propeller, cell or thermal behavior. */
export const vtolElectricalModel = Object.freeze({ auxiliaryW: 12, liftWPerN32: 4, pusherWPerN32: 5, surfaceWAtFullDeflection: 3, ...fictionalPack })

export function vtolElectricalLoad(rotorInput: readonly number[], pusherN: number, surfaceInput: readonly number[]) {
  const rotors = numericPacket(rotorInput, 4), surfaces = numericPacket(surfaceInput, 3)
  if (rotors.some(n => n < 0 || n > 100) || !Number.isFinite(pusherN) || pusherN < 0 || pusherN > 100 || surfaces.some(n => Math.abs(n) > 0.4)) throw new RangeError('Invalid fictional VTOL electrical load')
  return vtolElectricalModel.auxiliaryW + rotors.reduce((sum, n) => sum + vtolElectricalModel.liftWPerN32 * n ** 1.5, 0) + vtolElectricalModel.pusherWPerN32 * pusherN ** 1.5 + surfaces.reduce((sum, n) => sum + vtolElectricalModel.surfaceWAtFullDeflection * Math.abs(n) / 0.4, 0)
}

export const vtolElectricalSupply = (loadW: number, remainingFraction: number) => electricalSupply(loadW, remainingFraction, 'VTOL')

/** All lift rotors, pusher and surfaces together, at the lowest declared source voltage. */
export function vtolElectricalMaximumW(maxRotorN: number, maxPusherN: number) {
  if (!Number.isFinite(maxRotorN) || maxRotorN <= 0 || !Number.isFinite(maxPusherN) || maxPusherN <= 0) throw new RangeError('Invalid VTOL electrical envelope')
  const loadW = vtolElectricalLoad([maxRotorN, maxRotorN, maxRotorN, maxRotorN], maxPusherN, [0.4, 0.4, 0.4])
  return Math.ceil(vtolElectricalSupply(loadW, 0).sourceW)
}

export const renderVtolElectricalMeasurement = renderElectricalMeasurement

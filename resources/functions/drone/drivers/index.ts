import type { UdpOptions } from '../udp'
import { createUdpAdapter } from '../udp'
import type { TcpAdapter, TcpOptions } from '../tcp'
import { createTcpAdapter } from '../tcp'
import type { AutopilotAdapter } from './session'

export type TcpDriverOptions = Omit<TcpOptions, 'driver'> & { transport: 'tcp' }
export type AutopilotDriverOptions = (Omit<UdpOptions, 'driver'> & { transport?: 'udp' }) | TcpDriverOptions
function createDriver(driver: 'ardupilot' | 'px4', options: AutopilotDriverOptions) {
  if (options.transport === 'tcp') return createTcpAdapter({ ...options, driver })
  if (options.transport !== undefined && options.transport !== 'udp') throw new TypeError('Unknown autopilot transport')
  return createUdpAdapter({ ...options, driver })
}

/** Explicit factories prevent guessing an autopilot from whichever packet arrives first. */
export function createArduPilotDriver(options: TcpDriverOptions): Promise<TcpAdapter>
export function createArduPilotDriver(options: AutopilotDriverOptions): Promise<AutopilotAdapter>
export function createArduPilotDriver(options: AutopilotDriverOptions) { return createDriver('ardupilot', options) }
export function createPx4Driver(options: TcpDriverOptions): Promise<TcpAdapter>
export function createPx4Driver(options: AutopilotDriverOptions): Promise<AutopilotAdapter>
export function createPx4Driver(options: AutopilotDriverOptions) { return createDriver('px4', options) }

export type { TcpAdapter, TcpTransportSnapshot } from '../tcp'

export type { AutopilotProtocol, DriverOperationOptions, CommandAcknowledgement, DriverProtocolError } from './protocol'
export type { DriverCapabilities, DriverMissionProgress, DriverParameter, LocationCommand, MissionWaypoint, ParameterType } from './messages'
export type { MissionDelay, MissionHold, MissionItem, MissionJump, MissionLand, MissionLookAhead, MissionLookAt, MissionPhotoDistance, MissionPhotos, MissionReturn, MissionSpeed, MissionTakeoff, MissionTurns, StoredMissionItem } from './mission-items'
export type { DriverPosition, GeofenceRegion, RallyPoint } from './plan-items'
export { checkHeightLimit } from './height-limit'
export type { HeightLimitReport, TooHighItem, UncheckedHeight } from './height-limit'
export { checkRouteAgainstFence } from './route-fence'
export type { BlockedLeg, RouteFenceReport, RouteLeg, UncheckedLeg } from './route-fence'
export { downloadVehicleFile } from './vehicle-files'
export { parameterValueProblem, readParameterCatalog, writeDescribedParameter } from './parameter-metadata'
export type { ParameterCatalog, ParameterDescription } from './parameter-metadata'
export type { DriverFile, DriverFilePart, FileCopyPoint } from './vehicle-files'
export { downloadVehicleLog } from './vehicle-services'
export type { DriverClockOffset, DriverDate, DriverLog } from './vehicle-services'
export { createDriverConnection, reconnectLimits } from './reconnect'
export type { DriverConnection, DriverConnectionSnapshot, DriverConnectionState } from './reconnect'
export { correctionLimits, createCorrectionReader } from './corrections'
export type { CorrectionCounts, CorrectionFrame } from './corrections'
export type { VehicleMessage, VehicleMessageSeverity } from './vehicle-messages'
export type { VehicleEvent, VehicleEventCounts } from './vehicle-events'
export { px4EventId } from './vehicle-events'
export type { AutopilotModeName, ConfirmedVehicleState, LandedState } from './vehicle-state'
export { describeVehicleEvent, readEventCatalog } from './event-descriptions'
export type { DescribedEvent, EventCatalog } from './event-descriptions'
export type { GimbalAttitude, GimbalControl, GimbalOutput, GimbalTarget } from './gimbal'

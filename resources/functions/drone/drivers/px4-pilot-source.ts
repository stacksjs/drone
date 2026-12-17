import { createHash } from 'node:crypto'

const sources = [
  'rc-only', 'mavlink-only', 'fallback', 'keep-first', 'disabled',
  'rc-priority-ascending', 'mavlink-priority-ascending', 'rc-priority-descending', 'mavlink-priority-descending',
] as const

/** Review a QGroundControl text export against the X500 v2 commissioning reference. No live vehicle state. */
export function inspectPilotSource(text: string) {
  const rows = new Map<string, { value: string, type: number }>()
  const headers = new Map<string, string>()
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith('#')) {
      const header = /^# (Stack: |Version: |Onboard parameters for Vehicle )(.*)$/.exec(line)
      if (header) {
        if (headers.has(header[1]!)) throw new Error('Duplicate parameter header')
        headers.set(header[1]!, header[2]!)
      }
      continue
    }
    const fields = line.split('\t')
    const [system, component, name, value, type] = fields
    if (fields.length !== 5 || system !== '1' || !component || !/^[1-9]\d{0,2}$/.test(component) || Number(component) > 255
      || !name || !/^[A-Za-z0-9_]{1,16}$/.test(name) || !value || !/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
      || !Number.isFinite(Number(value)) || !type || !/^(?:[1-9]|10)$/.test(type))
      throw new Error('Expected five tab-separated QGroundControl fields for vehicle 1')
    if (component !== '1') continue
    if (rows.has(name)) throw new Error('Duplicate autopilot parameter')
    rows.set(name, { value, type: Number(type) })
  }
  const version = headers.get('Version: ')?.trim()
  if (headers.get('Onboard parameters for Vehicle ') !== '1' || !/^PX4(?: Pro)?$/.test(headers.get('Stack: ') ?? '')
    || !version || !/^\d+\.\d+\.\d+(?: [A-Za-z0-9.-]+)?$/.test(version))
    throw new Error('Expected PX4 vehicle 1 export with firmware version')

  function integer(name: string) {
    const row = rows.get(name)
    if (row?.type !== 6 || !/^\d{1,10}$/.test(row.value) || Number(row.value) > 2147483647)
      throw new Error('Missing or invalid nonnegative INT32 ' + name)
    return Number(row.value)
  }
  if (integer('MAV_SYS_ID') !== 1 || integer('MAV_COMP_ID') !== 1) throw new Error('Expected autopilot 1/1')
  const airframe = integer('SYS_AUTOSTART')
  const mode = integer('COM_RC_IN_MODE')
  const source = sources[mode]
  if (!source) throw new Error('Unknown manual source mode')
  function seconds(name: string, limit: number) {
    const row = rows.get(name)
    if (row?.type !== 9 || Number(row.value) < 0 || Number(row.value) > limit)
      throw new Error('Missing or invalid REAL32 ' + name)
    return Number(row.value)
  }
  const lossTimeoutSeconds = seconds('COM_RC_LOSS_T', 35)
  const actionDelaySeconds = seconds('COM_FAIL_ACT_T', 25)
  const lossExceptions = integer('COM_RCL_EXCEPT')
  const lossAction = integer('NAV_RCL_ACT')
  const concerns: string[] = []
  if (!/^1\.18\.0(?: Stable)?$/.test(version)) concerns.push('review-firmware-version')
  if (airframe !== 4019) concerns.push('review-airframe')
  if (source !== 'rc-only') concerns.push('manual-source-is-not-rc-only')
  if (lossTimeoutSeconds !== 0.5) concerns.push('review-loss-timeout')
  if (actionDelaySeconds !== 5) concerns.push('review-action-delay')
  if (lossExceptions !== 0) concerns.push('review-loss-exceptions')
  if (lossAction !== 2) concerns.push('review-loss-action')
  return {
    kind: 'px4-pilot-source-export-v1', sha256: createHash('sha256').update(text).digest('hex'),
    version, airframe, mode, source, lossTimeoutSeconds, actionDelaySeconds, lossExceptions, lossAction, concerns,
    pilotAuthorityVerified: false, physicalFlightEnabled: false,
  }
}

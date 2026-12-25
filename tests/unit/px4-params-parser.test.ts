import { describe, expect, test } from 'bun:test'
import { parsePx4ParamsText } from '../../resources/functions/drone/drivers/px4-params-parser'

function buildValidParams(overrides: Record<string, { value: string, type: number }> = {}, headerOverrides: { version?: string, stack?: string, vehicle?: string } = {}): string {
  const rows: Record<string, { value: string, type: number }> = {
    MAV_SYS_ID: { value: '1', type: 6 },
    MAV_COMP_ID: { value: '1', type: 6 },
    SYS_AUTOSTART: { value: '4019', type: 6 },
    COM_RC_IN_MODE: { value: '0', type: 6 },
    COM_RC_LOSS_T: { value: '0.5', type: 9 },
    COM_FAIL_ACT_T: { value: '5', type: 9 },
    COM_RCL_EXCEPT: { value: '0', type: 6 },
    NAV_RCL_ACT: { value: '2', type: 6 },
    SYS_USB_AUTO: { value: '2', type: 6 },
    USB_MAV_MODE: { value: '2', type: 6 },
    MAV_TYPE: { value: '2', type: 6 },
    ...overrides,
  }
  const lines = [
    `# Onboard parameters for Vehicle ${headerOverrides.vehicle ?? '1'}`,
    `# Stack: ${headerOverrides.stack ?? 'PX4 Pro'}`,
    `# Version: ${headerOverrides.version ?? '1.18.0 Stable'}`,
    ...Object.entries(rows).map(([name, { value, type }]) => `1\t1\t${name}\t${value}\t${type}`),
  ]
  return lines.join('\n')
}

describe('parsePx4ParamsText edge cases', () => {
  test('accepts BOM, CRLF, and ignores non-autopilot component rows cleanly', () => {
    const text = `\uFEFF${buildValidParams().replaceAll('\n', '\r\n')}\r\n1\t100\tCAM_TRIG_DIST\t2.5\t9\r\n`
    const review = parsePx4ParamsText(text)
    expect(review.concerns).toEqual([])
    expect(review.airframe).toBe(4019)
    expect(review.source).toBe('rc-only')
    expect(review.usb).toEqual({ autoStart: 2, mavlinkMode: 2, vehicleType: 2, telemetryVerified: false })
  })

  test('rejects oversized input, duplicate headers, duplicate params, and malformed rows', () => {
    expect(() => parsePx4ParamsText('a'.repeat(1024 * 1024 + 1))).toThrow('exceeds 1 MiB')
    expect(() => parsePx4ParamsText(`# Version: 1.18.0 Stable\n${buildValidParams()}`)).toThrow('Duplicate parameter header')
    expect(() => parsePx4ParamsText(`${buildValidParams()}\n1\t1\tSYS_AUTOSTART\t4019\t6`)).toThrow('Duplicate autopilot parameter')
    expect(() => parsePx4ParamsText(`${buildValidParams()}\n1\t1\tBAD_ROW\t1`)).toThrow('five tab-separated')
    expect(() => parsePx4ParamsText(`${buildValidParams()}\n2\t1\tSYS_AUTOSTART\t4019\t6`)).toThrow('five tab-separated')
    expect(() => parsePx4ParamsText(buildValidParams({}, { stack: 'ArduPilot' }))).toThrow('Expected PX4 vehicle 1 export')
    expect(() => parsePx4ParamsText(buildValidParams({ MAV_SYS_ID: { value: '2', type: 6 } }))).toThrow('Expected autopilot 1/1')
    expect(() => parsePx4ParamsText(buildValidParams({ COM_RC_IN_MODE: { value: '99', type: 6 } }))).toThrow('Unknown manual source mode')
    expect(() => parsePx4ParamsText(buildValidParams({ COM_RC_LOSS_T: { value: '99', type: 9 } }))).toThrow('Missing or invalid REAL32 COM_RC_LOSS_T')
  })

  test('flags USB, airframe, version, failsafe, and PM02 battery concerns accurately', () => {
    const partial = buildValidParams({
      SYS_AUTOSTART: { value: '4001', type: 6 },
      COM_RC_IN_MODE: { value: '1', type: 6 },
      COM_RC_LOSS_T: { value: '1.5', type: 9 },
      COM_FAIL_ACT_T: { value: '10', type: 9 },
      COM_RCL_EXCEPT: { value: '4', type: 6 },
      NAV_RCL_ACT: { value: '3', type: 6 },
      SYS_USB_AUTO: { value: '1', type: 6 },
      USB_MAV_MODE: { value: '0', type: 6 },
      MAV_TYPE: { value: '0', type: 6 },
    }, { version: '1.15.4 Stable' })
    const review = parsePx4ParamsText(partial, { pm02: true })
    expect(review.concerns).toEqual(expect.arrayContaining([
      'review-firmware-version',
      'review-airframe',
      'manual-source-is-not-rc-only',
      'review-loss-timeout',
      'review-action-delay',
      'review-loss-exceptions',
      'review-loss-action',
      'usb-waits-for-host-bytes',
      'review-usb-mavlink-mode',
      'review-vehicle-type',
      'missing-BAT1_SOURCE',
    ]))
  })

  test('rejects REAL32 underflow-to-zero in PM02 battery parameters', () => {
    const underflow = buildValidParams({
      BAT1_SOURCE: { value: '0', type: 6 },
      BAT1_V_CHANNEL: { value: '-1', type: 6 },
      BAT1_N_CELLS: { value: '4', type: 6 },
      BAT1_CAPACITY: { value: '5000', type: 9 },
      BAT1_V_DIV: { value: '1e-46', type: 9 },
      BAT1_A_PER_V: { value: '36.364', type: 9 },
      BAT_V_OFFS_CURR: { value: '0', type: 9 },
      BAT1_I_OVERWRITE: { value: '0', type: 9 },
    })
    expect(() => parsePx4ParamsText(underflow, { pm02: true })).toThrow('Invalid PX4 battery parameter BAT1_V_DIV')
  })
})

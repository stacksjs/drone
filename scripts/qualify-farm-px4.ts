// Offline inspection of the two official v1.18.0 packages. No device access.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { inspectPilotSource } from '../resources/functions/drone/drivers/px4-pilot-source'

const directory = Bun.argv[2]
assert(directory && Bun.argv.length === 3, 'Pass a directory containing both original PX4 release files')

const targets = [
  ['v6c', 56, '540af208d5ef19f0cd3531a79ec4ee2bf6eb1b2dd570a46ae3fd1fdf7069f0fa'],
  ['v6x', 53, '5ceed73f42ec423e9b178e9518a0aa0b5553e7538b52cd6a217ce2bced788ea8'],
] as const

// Only for these digest-pinned Thumb images. Follow the CDC ACM string
// descriptor switch so an unrelated "0" in the image cannot pass this check.
function applicationUsb(image: Buffer, board: number, target: string) {
  const descriptor = Buffer.from([18, 1, 0, 2, 2, 0, 0, 64, 0x85, 0x31, board, 0, 1, 1, 1, 2, 3, 1])
  assert(image.includes(descriptor))
  const dispatch = Buffer.from('04282bd8dfe800f01503211d1f00', 'hex')
  const start = image.indexOf(dispatch)
  assert(start >= 0 && start === image.lastIndexOf(dispatch))
  const table = start + 8 // TBB [pc, r0] for string indices 0 through 4
  function readString(index: number) {
    const instruction = table + 2 * image[table + index]!
    assert.equal(image[instruction + 1], 0x4D) // LDR r5, [pc, #imm8 * 4]
    const literal = ((instruction + 4) & ~3) + 4 * image[instruction]!
    const offset = image.readUInt32LE(literal) - 0x08020000
    assert(offset >= 0 && offset < image.length)
    const end = image.indexOf(0, offset)
    assert(end > offset)
    return image.toString('utf8', offset, end)
  }
  const vendor = readString(descriptor[14]!)
  const product = readString(descriptor[15]!)
  const serial = readString(descriptor[16]!)
  assert.equal(vendor, 'Auterion')
  assert.equal(product, target === 'v6c' ? 'PX4 FMU v6C.x' : 'PX4 FMU v6X.x')
  assert.equal(serial, '0')
  return { vendor, product, serial, uniquePerBoard: false }
}

const reports = []
for (const [target, board, digest] of targets) {
  const filename = `px4_fmu-${target}_default.px4`
  const bytes: Uint8Array = await Bun.file(join(directory, filename)).bytes()
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, filename)
  const bundle = JSON.parse(new TextDecoder().decode(bytes))
  assert.equal(bundle.magic, 'PX4FWv1')
  assert.equal(bundle.git_identity, 'v1.18.0')
  assert.equal(bundle.git_hash, '935addf1d6bec6e955b155494a52e7eb4b750eb3')
  assert.equal(bundle.board_id, board)
  assert.equal(bundle.image_maxsize, 1966080)

  function unpack(key: string) {
    const data = inflateSync(Buffer.from(bundle[key], 'base64'))
    assert.equal(data.length, bundle[`${key}_size`], key)
    return data
  }

  const image = unpack('image')
  const remainingBytes = bundle.image_maxsize - image.length
  assert(remainingBytes >= 0)
  const airframes = unpack('airframe_xml').toString()
  const profiles = ['4015_holybro_s500', '4019_x500_v2']
  for (const profile of profiles) {
    assert(image.includes(`${profile}\0`), profile)
    assert(airframes.includes(` id="${profile.split('_')[0]}"`), profile)
  }

  const xml = unpack('parameter_xml').toString()
  const rows = Array.from(xml.matchAll(/<parameter name="([^"]+)" default="([^"]+)" type="([^"]+)"/g))
  assert.equal(rows.length, xml.match(/<parameter name="/g)?.length)
  const parameters = new Map(rows.map(match => [match[1], match[2]] as const))
  const defaults = { SYS_USB_AUTO: 2, USB_MAV_MODE: 2, MAV_SYS_ID: 1, MAV_COMP_ID: 1, SYS_AUTOSTART: 0, MAV_TYPE: 0, COM_RC_IN_MODE: 3, COM_RC_LOSS_T: 0.5, COM_FAIL_ACT_T: 5, COM_RCL_EXCEPT: 0, NAV_RCL_ACT: 2 }
  for (const [name, value] of Object.entries(defaults))
    assert.equal(Number(parameters.get(name) || 'NaN'), value, name)

  // Project package metadata into the export format. This is never a
  // controller readback. The generic default must still require review.
  const projected = rows.map(([, name, value, type]) => {
    assert(type === 'INT32' || type === 'FLOAT')
    return ['1', '1', name, value, type === 'INT32' ? 6 : 9].join('\t')
  })
  const text = ['# Onboard parameters for Vehicle 1', '# Stack: PX4',
    '# Version: ' + bundle.git_identity.slice(1), ...projected].join('\n')
  const review = inspectPilotSource(text)
  assert.deepEqual(review.usb, { autoStart: 2, mavlinkMode: 2, vehicleType: 0, telemetryVerified: false })
  assert.deepEqual(review.concerns, ['review-airframe', 'manual-source-is-not-rc-only', 'review-vehicle-type'])
  const battery = target === 'v6c' ? inspectPilotSource(text, true).battery : undefined
  if (target === 'v6c') {
    assert(battery)
    assert.deepEqual([battery.source, battery.voltageChannel, battery.cells, battery.capacityMah,
      battery.voltageDivider, battery.ampsPerVolt, battery.currentOffsetV, battery.idleCurrentOverrideA],
    [0, -1, 0, -1, -1, -1, 0, 0])
  }

  // Startup scripts can mention a parameter even when the module is absent.
  const dedicatedCrsf = image.includes('crsf_rc\0')
  assert.equal(dedicatedCrsf, target === 'v6x')
  for (const name of ['RC_CRSF_PRT_CFG', 'RC_CRSF_TEL_EN'])
    assert.equal(parameters.get(name), dedicatedCrsf ? '0' : undefined, name)

  reports.push({ filename, digest, board, imageBytes: image.length, remainingBytes, profiles, defaults,
    projectedExport: { rows: rows.length, concerns: review.concerns, usb: review.usb, batteryMetadata: battery },
    dedicatedCrsf, applicationUsb: applicationUsb(image, board, target) })
}

console.log(JSON.stringify({ scope: 'release packages only', reports }, null, 2))

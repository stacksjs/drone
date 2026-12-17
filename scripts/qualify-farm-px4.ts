// Offline inspection of the two official v1.18.0 packages. No device access.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'

const directory = Bun.argv[2]
assert(directory && Bun.argv.length === 3, 'Pass a directory containing both original PX4 release files')

const targets = [
  ['v6c', 56, '540af208d5ef19f0cd3531a79ec4ee2bf6eb1b2dd570a46ae3fd1fdf7069f0fa'],
  ['v6x', 53, '5ceed73f42ec423e9b178e9518a0aa0b5553e7538b52cd6a217ce2bced788ea8'],
] as const

const reports = []
for (const [target, board, digest] of targets) {
  const filename = `px4_fmu-${target}_default.px4`
  const bytes = await Bun.file(join(directory, filename)).bytes()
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
  const parameters = new Map(Array.from(xml.matchAll(/<parameter name="([^"]+)" default="([^"]+)"/g), match => [match[1], match[2]] as const))
  const defaults = { SYS_USB_AUTO: 2, USB_MAV_MODE: 2, MAV_SYS_ID: 1, MAV_COMP_ID: 1, SYS_AUTOSTART: 0, MAV_TYPE: 0, COM_RC_IN_MODE: 3, COM_RC_LOSS_T: 0.5, COM_FAIL_ACT_T: 5, COM_RCL_EXCEPT: 0, NAV_RCL_ACT: 2 }
  for (const [name, value] of Object.entries(defaults))
    assert.equal(Number(parameters.get(name) || 'NaN'), value, name)

  // Startup scripts can mention a parameter even when the module is absent.
  const dedicatedCrsf = image.includes('crsf_rc\0')
  assert.equal(dedicatedCrsf, target === 'v6x')
  for (const name of ['RC_CRSF_PRT_CFG', 'RC_CRSF_TEL_EN'])
    assert.equal(parameters.get(name), dedicatedCrsf ? '0' : undefined, name)

  reports.push({ filename, digest, board, imageBytes: image.length, remainingBytes, profiles, defaults, dedicatedCrsf })
}

console.log(JSON.stringify({ scope: 'release packages only', reports }, null, 2))

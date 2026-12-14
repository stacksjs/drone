import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { farmInstaller } from '../../scripts/farm-installer'

const label = 'drone-farm-linux-arm64-abcdef123456'
const digest = '12345678'.repeat(8)

test('installer contains only bounded build identities and rejects shell syntax', () => {
  for (const name of ['../' + label, label + '\n', label + ';false', label.slice(1), label + '1'])
    expect(() => farmInstaller(name, digest)).toThrow()
  for (const hash of [digest.slice(1), digest + '\n', digest.toUpperCase().replace('1', 'G'), '$(date)', digest + "'"])
    expect(() => farmInstaller(label, hash)).toThrow()
  const source = farmInstaller(label, digest)
  expect(source).toContain(label + '.tar.gz')
  expect(source).toContain(digest)
  expect(source.indexOf(digest)).toBeLessThan(source.indexOf('tar -xzf'))
})

test.skipIf(process.platform === 'win32')('generated shell parses and refuses arguments before any installation', () => {
  const input = farmInstaller(label, digest)
  expect(spawnSync('/bin/sh', ['-n'], { input }).status).toBe(0)
  const invalid = spawnSync('/bin/sh', ['-s', '--', 'unexpected'], { input, encoding: 'utf8' })
  expect(invalid.status).toBe(1)
  expect(invalid.stderr).toContain('without arguments')
})

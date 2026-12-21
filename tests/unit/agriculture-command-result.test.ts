import { expect, test } from 'bun:test'
import { checkFarmExit, farmCommandResult } from '../../scripts/farm-command-result'

const receipt = { status: 2, signal: null, stdout: '{"complete":false}\n', stderr: '' }
const read = (patch = {}) => farmCommandResult('buddy', 'farming:trial', 2, { ...receipt, ...patch }, 5021.3)

test('farm qualification distinguishes process failures without disclosing arguments or output', () => {
  const secret = '/private/walk/observer.json'
  const fail = (patch: object) => {
    try { read(patch) }
    catch (error) {
      const message = String(error)
      expect(message).toContain('buddy farming:trial')
      expect(message).toContain('5021 ms')
      expect(message).not.toContain(secret)
      return message
    }
    throw new Error('Expected qualification to reject')
  }
  expect(fail({ status: null, signal: 'SIGKILL', stderr: secret })).toContain('signal=SIGKILL')
  expect(fail({ status: 137, stderr: secret })).toContain('status=137')
  expect(fail({ status: null, error: Object.assign(new Error(secret), { code: 'ETIMEDOUT' }) })).toContain('error=ETIMEDOUT')
  expect(fail({ stderr: secret })).toContain('unexpected stderr')
  expect(fail({ stdout: secret + '\n' + receipt.stdout })).toContain('invalid JSON')
  expect(fail({ stdout: '{"note":"' + secret + '"}' })).toContain('framing')
})

test('farm checks accept only the requested result and the established mapping and report formats', () => {
  expect(read()).toEqual({ complete: false })
  const pretty = JSON.stringify({ complete: false }, null, 2) + '\n'
  expect(farmCommandResult('drone', 'mapping:plan', 0, { ...receipt, status: 0, stdout: pretty }, 12)).toEqual({ complete: false })
  expect(() => read({ stdout: pretty })).toThrow('framing')
  expect(() => read({ status: 0 })).toThrow('expected=2')
})

test('packaged browser reports distinguish timeouts, terminations and failed scenarios without printing private paths', () => {
  const check = (status: number | null, signal: string | null, error?: NodeJS.ErrnoException) =>
    checkFarmExit('browser', 'farm:workspace', 0, { status, signal, stdout: null, stderr: null, error }, 210001.3)
  const timeout = Object.assign(new Error('/private/observer.json'), { code: 'ETIMEDOUT' })
  expect(() => check(null, null, timeout)).toThrow('browser farm:workspace 210001 ms expected=0 status=null signal=none error=ETIMEDOUT stdio=inherited')
  expect(() => check(null, 'SIGKILL')).toThrow('signal=SIGKILL error=none')
  expect(() => check(1, null)).toThrow('status=1 signal=none')
  expect(() => check(0, null)).not.toThrow()
})

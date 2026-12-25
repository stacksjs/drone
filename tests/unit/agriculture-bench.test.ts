import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('offline farm bench retains actual replay, mapped scouting and zero-discharge evidence in an exclusive directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'companion-')), folder = join(root, 'trial')
  try {
    const run = (input: string) => spawnSync('./buddy', ['farming:bench', input, folder], { encoding: 'utf8', timeout: 90000 })
    const invalid = run(join(root, 'private-missing-examples'))
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).not.toContain(root)
    expect(existsSync(folder)).toBe(false)
    const result = run('examples')
    expect(result.status).toBe(0)
    const receipt = JSON.parse(result.stdout)
    const path = join(folder, 'receipt.json')
    expect(readFileSync(path, 'utf8')).toBe(result.stdout)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(receipt.standalone).toBe(false)
    const producer = JSON.parse(readFileSync(join(folder, 'collection/attempt/producer.json'), 'utf8'))
    expect(receipt.executableSha256).toBe(producer.process.executable.sha256)
    expect(receipt.physicalFlightEnabled).toBe(false)
    expect(receipt.hardwareVerified).toBe(false)
    expect(receipt.captures).toBe(32)
    expect(receipt.waterMode).toBe('dry-completed')
    expect(receipt.waterEmitted).toBe(0)
    expect(receipt.verifiedFiles).toBeGreaterThan(0)
    const hash = (name: string) => createHash('sha256').update(readFileSync(join(folder, name, 'manifest.json'))).digest('hex')
    expect(receipt.mapSha256).toBe(hash('maps'))
    expect(receipt.harvestSha256).toBe(hash('harvest'))
    expect(receipt.herdSha256).toBe(hash('herd'))
    expect(receipt.continuedSignatures).toBe(5)
    expect(receipt.fenceSha256).toBe(hash('fence'))
    expect(receipt.fencePhotos).toBe(7)
    expect(receipt.fenceUnknownMm).toBe(9000)
    expect(receipt.verifiedMapFiles).toBe(21)
    expect(receipt.scoutingSha256).toBe(hash('scouting'))
    expect(receipt.datasetSha256).toBe(hash('collection/dataset'))
    expect(receipt.attemptSha256).toBe(hash('collection/attempt'))
    expect(run('examples').status).toBe(1)
    expect(readFileSync(path, 'utf8')).toBe(result.stdout)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 120000)

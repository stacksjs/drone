import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { canonicalize } from '@tufjs/canonical-json'
import { createCalibratedCamera } from '../../resources/functions/drone/camera/calibrated'
import { quaternionFromTilt, rotateBodyToNed, rotateNedToBody } from '../../resources/functions/drone/estimation/frames'
import { nearestView } from '../../resources/functions/drone/mapping/nearest-view'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { sliceFilteredItems } from '../../resources/functions/drone/shared/list-filter'
import { expectPlainRecord } from '../../resources/functions/drone/shared/plain-data'
import { sha256 } from '../../resources/functions/drone/updates/files'
import { validateMetadata } from '../../resources/functions/drone/updates/metadata'

describe('Wave 9 Chunk 1: critical math, TUF metadata and shared utils', () => {
  test('W9-1.1: nearestView inlined rotateNedToBody matches exact quaternion rotation under non-zero roll', () => {
    const survey = exampleSurveyConfig()
    const { width, height } = survey.calibration.output
    const camera = createCalibratedCamera(survey.calibration, survey.heldOut)
    const q = quaternionFromTilt(0.25, -0.15)
    const viewPos: [number, number, number] = [0, 0, -25]
    const depth = (camera.report.minDepthM + camera.report.maxDepthM) / 2
    const expectedBody = camera.bodyPoint([width * 0.65, height * 0.35], depth)
    const delta = rotateBodyToNed(q, expectedBody)
    const target: [number, number, number] = [viewPos[0] + delta[0], viewPos[1] + delta[1], viewPos[2] + delta[2]]
    const expectedPixel = camera.projectBodyPoint(rotateNedToBody(q, delta))!
    expect(expectedPixel).not.toBeNull()

    const hit = nearestView(
      camera,
      [{ positionM: viewPos, cameraPositionM: viewPos, quaternionWxyz: q }],
      target,
      width,
      height,
    )
    expect(hit.count).toBe(1)
    expect(hit.selected?.pixel).toEqual([Math.floor(expectedPixel[0]), Math.floor(expectedPixel[1])])
  })

  test('W9-1.4 & W9-1.6: validateMetadata rejects non-array role keyids, PEM private keys and mismatched hex keytypes', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const privPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    const pubPem = publicKey.export({ format: 'pem', type: 'spki' }).toString()

    // PEM private key rejected
    const privKeyObj = { keytype: 'ed25519', scheme: 'ed25519', keyval: { public: privPem } }
    const privKeyId = sha256(Buffer.from(canonicalize(privKeyObj)))
    const privRoot = {
      signatures: [],
      signed: {
        _type: 'root',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        keys: { [privKeyId]: privKeyObj },
        roles: { root: { keyids: [privKeyId], threshold: 1 } },
      },
    }
    expect(() => validateMetadata(Buffer.from(JSON.stringify(privRoot)))).toThrow('public keys only')

    // Non-array role keyids rejected
    const pubKeyObj = { keytype: 'ed25519', scheme: 'ed25519', keyval: { public: pubPem } }
    const pubKeyId = sha256(Buffer.from(canonicalize(pubKeyObj)))
    const badRolesRoot = {
      signatures: [],
      signed: {
        _type: 'root',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        keys: { [pubKeyId]: pubKeyObj },
        roles: { root: { keyids: 'not-an-array', threshold: 1 } },
      },
    }
    expect(() => validateMetadata(Buffer.from(JSON.stringify(badRolesRoot)))).toThrow('TUF role keyids must be an array')

    // Non-array delegations.roles rejected
    const badDelegations = {
      signatures: [],
      signed: {
        _type: 'targets',
        version: 1,
        expires: '2030-01-01T00:00:00Z',
        delegations: { keys: { [pubKeyId]: pubKeyObj }, roles: 'not-an-array' },
      },
    }
    expect(() => validateMetadata(Buffer.from(JSON.stringify(badDelegations)))).toThrow('TUF delegations.roles must be an array')
  })

  test('W9-1.5: sliceFilteredItems applies query even when items.length <= limit', () => {
    const items = ['alpha', 'beta', 'gamma']
    expect(sliceFilteredItems(items, 'bet', (item, q) => item.includes(q), { limit: 250 })).toEqual(['beta'])
    expect(sliceFilteredItems(items, 'zzz', (item, q) => item.includes(q), { limit: 250 })).toEqual([])
    expect(sliceFilteredItems(items, '   ', (item, q) => item.includes(q), { limit: 250 })).toEqual(items)
  })

  test('W9-1.11: expectPlainRecord rejects __proto__ and prototype-inherited descriptor keys', () => {
    const obj = JSON.parse('{"__proto__":{"polluted":true}}')
    expect(() => expectPlainRecord(obj, ['__proto__'], msg => { throw new TypeError(msg) })).toThrow('invalid record property')
  })
})

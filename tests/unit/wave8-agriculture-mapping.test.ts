import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeHerd, herdDigest } from '../../resources/functions/drone/agriculture/herd'
import { herdHistory } from '../../resources/functions/drone/agriculture/herd-history'
import { auditHerdOriginals } from '../../resources/functions/drone/agriculture/herd-originals'
import { comparePhotoCounts } from '../../resources/functions/drone/agriculture/herd-photo-comparison'
import { intersectPieces } from '../../resources/functions/drone/agriculture/parcels'
import { analyzePests, pestHash } from '../../resources/functions/drone/agriculture/pests'
import { dispatchNormalizedImageClick } from '../../resources/functions/drone/agriculture/photo-pixel'

describe('Wave 8 Chunk 9: agriculture domain logic and performance', () => {
  it('W8-9.1: pests lists cells below the relative threshold without falsely triggering supportChanged or occlusion', () => {
    const planText = readFileSync('examples/pests/route.json', 'utf8')
    const routeSha256 = pestHash(planText)
    const now = 1796518500000
    const makeVisit = (seq: number, hot: number[], faint: number[] = []) => {
      const data = Buffer.alloc(36 * 24 * 4)
      for (let cell = 0; cell < 96; cell++) {
        const x = cell % 12 * 3, y = Math.floor(cell / 12) * 3
        let k = 0
        for (let v = y; v < y + 3; v++) {
          for (let u = x; u < x + 3; u++) {
            const brown = hot.includes(cell) || (faint.includes(cell) && k < 5)
            data.set(brown ? [120, 70, 20, 1] : [20, 120, 60, 1], 4 * (v * 36 + u))
            k++
          }
        }
      }
      const meta = { sequence: seq, visitId: 'v-' + seq, captureId: 'c-' + seq, capturedAtMs: now + seq * 1000, calibrationId: 'cal', registrationId: 'reg-' + seq, errorMm: 10 }
      const sha256 = pestHash(JSON.stringify([routeSha256, ...Object.values(meta), pestHash(data)]))
      return { ...meta, sha256, data: data.toString('base64') }
    }
    const hot = [0, 1, 2, 3, 40, 41, 42, 43, 44, 45, 46, 47]
    const visits = [
      makeVisit(0, []),
      makeVisit(1, hot),
      makeVisit(2, hot, [4]),
    ]
    const { report } = analyzePests(planText, JSON.stringify({ routeSha256, visits }), now + 5000)
    const last = report.timeline.at(-1)!
    // Retained reports use -1 for every withheld cell. The separate list says why this one was withheld.
    expect(last.grid[4]).toBe(-1)
    expect(last.belowRelativeThreshold).toContain(4)
    expect(last.patches[0]!.association).toBe('continued')
  })

  it('W8-9.2: auditHerdOriginals deduplicates repeated photo entries and rejects conflicting dimensions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wave8-herd-orig-'))
    try {
      const protocol = Buffer.from('protocol-v1\n')
      await writeFile(join(dir, 'protocol.txt'), protocol)
      const fakeHash = 'a'.repeat(64)
      await expect(
        auditHerdOriginals(dir, herdDigest(protocol), [
          { photo: fakeHash, width: 10, height: 10 },
          { photo: fakeHash, width: 12, height: 10 },
        ]),
      ).rejects.toThrow('Invalid cattle evidence')
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('W8-9.4: herdHistory evaluates prior patrols against their own capture window rather than current.asOfMs', () => {
    const read = (name: string) => readFileSync('examples/herd/' + name + '.json', 'utf8')
    const block = read('block'), currentText = read('complete'), seqText = read('history')
    const seq = JSON.parse(seqText)
    // Push current.asOfMs forward within maxAgeMs of current, while prior patrols stay chained within maxGapMs
    const currentObj = JSON.parse(currentText)
    const earliestCapture = Math.min(...currentObj.captures.map((c: { capturedAtMs: number, clockBoundMs: number }) => c.capturedAtMs - c.clockBoundMs))
    const blockObj = JSON.parse(block)
    // Set asOfMs so current is fresh (just inside maxAgeMs), while previous[0] is older than blockObj.maxAgeMs relative to asOfMs!
    const asOfMs = earliestCapture + blockObj.maxAgeMs - 10
    const latest = analyzeHerd(block, currentText, asOfMs).report
    const history = herdHistory(block, latest, seqText)
    expect(history.complete).toBe(true)
    expect(history.continued).toBe(5)
    expect(seq.previous.length).toBeGreaterThan(0)
  })

  it('W8-9.6: comparePhotoCounts sorted x-sweep produces exact pairing counts and statuses', () => {
    const photo = { photoSha256: 'a'.repeat(64), width: 1000, height: 1000 }
    const left = { profile: 'herd-photo-pixels-v1', ...photo, observerId: 'obs-a', followUpSeconds: 10, visibility: 'whole-photo', marks: [{ x: 100, y: 100 }, { x: 200, y: 200 }, { x: 500, y: 500 }] }
    const right = { profile: 'herd-photo-pixels-v1', ...photo, observerId: 'obs-b', followUpSeconds: 10, visibility: 'whole-photo', marks: [{ x: 502, y: 501 }, { x: 103, y: 104 }, { x: 800, y: 800 }] }
    const cmp = comparePhotoCounts(photo, left, right, 5)
    expect(cmp.paired).toBe(2)
    expect(cmp.observerA.marks[0]!.status).toBe('paired')
    expect(cmp.observerA.marks[0]!.pairedIndex).toBe(1)
    expect(cmp.observerA.marks[1]!.status).toBe('unpaired')
    expect(cmp.observerA.marks[2]!.status).toBe('paired')
    expect(cmp.observerA.marks[2]!.pairedIndex).toBe(0)
  })

  it('W8-9.8: intersectPieces filters out degenerate zero-area slivers', () => {
    const a = [{ ring: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][], weight: 1 }]
    const b = [{ ring: [[1, 0], [2, 0], [2, 1], [1, 1]] as [number, number][], weight: 1 }]
    expect(intersectPieces(a, b)).toEqual([])
  })

  it('W8-9.10: dispatchNormalizedImageClick sets currentTarget and resolves child img', () => {
    const img = { tagName: 'IMG', getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 50 }) }
    const wrapper = { tagName: 'DIV', querySelector: (sel: string) => sel === 'img' ? img : null }
    let seen: MouseEvent | null = null
    const ok = dispatchNormalizedImageClick(
      { key: 'Enter', preventDefault() {}, currentTarget: wrapper } as unknown as KeyboardEvent,
      { x: 0.5, y: 0.5 },
      e => { seen = e },
    )
    expect(ok).toBe(true)
    expect(seen!.target).toBe(img as unknown as EventTarget)
    expect(seen!.currentTarget).toBe(img as unknown as EventTarget)
  })
})

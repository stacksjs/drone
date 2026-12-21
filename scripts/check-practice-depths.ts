import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Review {
  mode: string
  participantVerified: boolean
  fieldAcceptanceVerified: boolean
  returns: {
    allFilesMatch: boolean
    results: { path: string, status: string, validatedDepthMm?: number }[]
  }
}

export function writePracticeObserver(path: string, revision: string) {
  writeFileSync(path, JSON.stringify({
    profile: 'grower-ground-v1', revision, mode: 'rehearsal', consent: true, disposition: 'needs-changes',
    steps: ['harvest', 'pests', 'fence', 'herd', 'soil'].map(task => ({
      task, durationMs: 10000, result: 'completed', requests: 0, hints: 0, corrections: 0, confusion: 'none',
    })),
  }), { flag: 'wx' })
}

// Exercise the shipped examples even on builders without a browser export.
export function checkPracticeDepths(root: string, kit: string, review: string, marks: string, observer: string,
  run: (exit: 0 | 2, ...args: string[]) => Review) {
  const shallow = join(root, 'soil/200.json'), deep = join(root, 'soil/450.json')
  mkdirSync(join(root, 'soil'), { recursive: true })
  for (const task of ['pests', 'fence'])
    copyFileSync(join(review, task, 'ground-checks.csv'), join(root, task + '.csv'))
  copyFileSync(marks, join(root, 'herd-marks.json'))
  function answer(depth: number) {
    const sheet = JSON.parse(readFileSync(join(review, 'irrigation', depth + '.json'), 'utf8'))
    const first = sheet.readings[0]
    assert.equal(first.depthMm, depth)
    assert.equal(first.index, 0)
    return JSON.stringify({ ...sheet, readings: [{ ...first, readingId: 'depth-' + depth }] })
  }
  const a = answer(200), b = answer(450)
  function check(left: string, right: string, expected: (number | null)[]) {
    writeFileSync(shallow, left)
    writeFileSync(deep, right)
    const valid = expected.every(depth => depth === null)
    const result = run(valid ? 0 : 2, 'farming:trial', observer, '--kit', kit, '--returns', root)
    assert.equal(result.mode, 'rehearsal')
    assert.equal(result.participantVerified, false)
    assert.equal(result.fieldAcceptanceVerified, false)
    assert.equal(result.returns.allFilesMatch, valid)
    const rows = result.returns.results
    assert.deepEqual(rows.map(row => row.path), ['pests.csv', 'fence.csv', 'herd-marks.json', 'soil/200.json', 'soil/450.json'])
    assert(rows.slice(0, 3).every(row => row.status === 'matched'))
    for (const [index, depth] of expected.entries()) {
      const row = rows[index + 3]!
      assert.equal(row.status, depth === null ? 'matched' : 'invalid')
      assert.equal(row.validatedDepthMm, depth ?? undefined)
    }
    assert.equal(readFileSync(shallow, 'utf8'), left)
    assert.equal(readFileSync(deep, 'utf8'), right)
    return rows.slice(3).map(row => row.status)
  }
  return {
    paired: check(a, b, [null, null]),
    repeatedShallow: check(a, a, [null, 200]),
    repeatedDeep: check(b, b, [450, null]),
    swapped: check(b, a, [450, 200]),
  }
}

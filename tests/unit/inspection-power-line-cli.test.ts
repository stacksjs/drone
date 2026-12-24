import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { examplePowerLineFlight } from '../../resources/functions/drone/inspection/power-line-flight'

test('power-line commands fly, review and compare recorded visits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inspection-line-'))
  const run = (...args: string[]) => command(args).withTimeout(60000)
  try {
    expect(JSON.parse(await readFile('examples/inspection-power-line.json', 'utf8'))).toEqual(JSON.parse(JSON.stringify(examplePowerLineFlight())))
    const first = await run('inspection:line', '--config', 'examples/inspection-power-line.json', '--output', join(root, 'before'))
    expect(first.exitCode).toBe(0)
    const before = JSON.parse(first.stdout)
    expect(before).toMatchObject({ status: 'completed', missingStations: [], approachDistanceKept: true, dataset: { images: 3 } })
    expect((await stat(before.dataset.manifest)).mode & 0o777).toBe(0o600)
    const second = await run('inspection:line', '--scenario', 'wind-toward-line', '--visit', 'line-visit-2', '--output', join(root, 'after'))
    expect(second.exitCode).toBe(0)
    const compared = await run('inspection:line-compare', before.dataset.recording, JSON.parse(second.stdout).dataset.recording)
    expect(JSON.parse(compared.stdout)).toMatchObject({ comparable: true, defectChangeDetermined: false })
    const fields = (id: string) => ['--id', id, '--capture', 'capture-2', '--conductor', 'phase-3', '--reviewer', 'test-operator', '--reviewed-at', '2026-12-23T12:00:00.000Z', '--decision', 'needs-follow-up', '--modality', 'thermal', '--x', '115', '--y', '95', '--note', 'Declared by a test, not a human finding']
    const reviewed = await run('inspection:line-review', before.dataset.recording, ...fields('review-1'), '--output', join(root, 'reviewed'))
    expect(reviewed.exitCode).toBe(0)
    const again = await run('inspection:line-review', before.dataset.recording, ...fields('review-2'), '--reviews', join(root, 'reviewed', 'reviews.json'), '--output', join(root, 'reviewed-again'))
    expect(JSON.parse(again.stdout).retainedReviews).toBe(1)
    expect(JSON.parse(await readFile(join(root, 'reviewed-again', 'reviews.json'), 'utf8'))).toHaveLength(2)

    const lost = await run('inspection:line', '--scenario', 'position-loss')
    expect(lost.exitCode).toBe(0)
    expect(JSON.parse(lost.stdout)).toMatchObject({ status: 'blocked', reason: 'estimator-loss', boardNeutral: true })

    // A design wind the airframe cannot hold within its bound is a failed run, even though it lands.
    const windy = examplePowerLineFlight()
    windy.line.wind.speedMps = 6
    await writeFile(join(root, 'windy.json'), JSON.stringify(windy))
    const failed = await run('inspection:line', '--config', join(root, 'windy.json'), '--scenario', 'wind-toward-line')
    expect(failed.exitCode).toBe(1)
    expect(JSON.parse(failed.stdout)).toMatchObject({ status: 'completed', positionBoundKept: false })
    await writeFile(join(root, 'private.json'), '{"location":PRIVATE_LINE_TOKEN}')
    const refused = await run('inspection:line-compare', join(root, 'private.json'), join(root, 'private.json'))
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).not.toContain('PRIVATE_LINE_TOKEN')
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 240000)

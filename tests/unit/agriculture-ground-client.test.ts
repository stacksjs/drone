import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { writeFenceReview } from '../../resources/functions/drone/agriculture/fence-export'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { blindDraw } from '../../resources/functions/drone/agriculture/blind-draw'
import { fenceProgress, GroundOverlap, groundDownload, openGroundWalk, openTeamGroundWalk, releaseGroundDownload, serializeGround } from '../../resources/functions/drone/agriculture/ground-client'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'
import { fieldPlot, pickSite } from '../../resources/functions/drone/agriculture/field-plot'

const source = (path: string) => readFileSync('examples/' + path + '.json', 'utf8')
const files = (map: string, sheet: string) => [new File([map], 'locations.geojson'), new File([sheet], 'checks.csv')]

async function fixture(pest: boolean, asOfMs = 1796518500000) {
  const root = mkdtempSync(join(tmpdir(), 'ground-client-')), dir = join(root, 'visit')
  try {
    if (pest) {
      const maps = join(root, 'maps')
      const summary = await registerRgbCampaign('examples/pests/route.json', 'examples/registration/campaign.json', maps)
      await scoutRegisteredMaps(maps, summary.manifestSha256, asOfMs, dir)
    }
    else await writeFenceReview(dir, source('fence/route'), source('fence/prior'), source('fence/today'), 1796631300000)
    const read = (name: string) => readFileSync(join(dir, name), 'utf8')
    return { manifest: read('manifest.json'), map: read('blind/locations.geojson'), sheet: read('blind/checks.csv'), survey: read('survey.csv') }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

test('offline map picks the closest cell or segment and refuses ambiguous or distant taps', () => {
  const cells = fieldPlot([{ paths: [[[0, 0]]] }, { paths: [[[1, 1]]] }])
  expect(pickSite(cells, 16, 304)).toBe(0)
  expect(pickSite(cells, 304, 16)).toBe(1)
  expect(pickSite(cells, 160, 160)).toBeNull()
  expect(cells[0]!.endpoints).toBe('')
  const fence = fieldPlot([
    { paths: [[[179, 0], [180, 0]], [[-180, 0], [-179, 0]]] },
    { paths: [[[-179, 0], [-179, 1]]] },
  ])
  expect(fence[0]!.path).toBe('M16,232 L160,232 M160,232 L304,232')
  expect(fence[0]!.endpoints).toBe('M16,232 h0 M304,232 h0')
  expect(pickSite(fence, 91, 235)).toBe(0)
  expect(pickSite(fence, 305, 170)).toBe(1)
  expect(pickSite(fence, 304, 232)).toBeNull()
  const split = fieldPlot([{ paths: [[[0, 0], [1, 0]], [[2, 0], [3, 0]]] }])
  expect(pickSite(split, 160, 160)).toBeNull()
  const duplicate = { paths: [[[0, 0] as const]] }
  expect(pickSite(fieldPlot([duplicate, duplicate]), 160, 160)).toBeNull()
})

test('blind fence progress weights whole responses by declared millimetres and respects withdrawals', async () => {
  const { map, sheet } = await fixture(false)
  const route = JSON.parse(map)
  const lengths = [500, 1001, 9755, 34000]
  for (const [i, feature] of route.features.entries()) feature.properties.lengthMm = lengths[i]
  const walk = await openGroundWalk(files(JSON.stringify(route), sheet))
  expect(fenceProgress(walk)).toEqual({ totalM: 45.256, answeredM: 0, pendingM: 45.256 })
  walk.sites[0]!.finding = 'present'
  walk.sites[1]!.finding = 'absent'
  expect(fenceProgress(walk)).toEqual({ totalM: 45.256, answeredM: 1.501, pendingM: 43.755 })
  walk.sites[0]!.finding = 'unchecked'
  expect(fenceProgress(walk)).toEqual({ totalM: 45.256, answeredM: 1.001, pendingM: 44.255 })
  for (const site of walk.sites) site.finding = 'absent'
  expect(fenceProgress(walk)).toEqual({ totalM: 45.256, answeredM: 45.256, pendingM: 0 })
  route.features[0].properties.lengthMm = 1000001
  await expect(openGroundWalk(files(JSON.stringify(route), sheet))).rejects.toThrow()
  const pest = await fixture(true)
  expect(fenceProgress(await openGroundWalk(files(pest.map, pest.sheet)))).toBeNull()
})

test('blank and resumed downloads preserve the full blind roster in the native format', async () => {
  for (const pest of [false, true]) {
    const { map, sheet, survey } = await fixture(pest)
    const walk = await openGroundWalk(files(map, sheet))
    expect(walk.sites.every(s => s.finding === 'unchecked')).toBe(true)
    const url = groundDownload(walk)
    try { expect(await (await fetch(url)).text()).toBe(sheet) }
    finally { releaseGroundDownload(url) }
    const saved = sheet.replace('unchecked', 'present')
    const resumed = await openGroundWalk(files(map, saved))
    expect(resumed.sites[0]!.finding).toBe('present')
    const other = groundDownload(resumed)
    try {
      const comparison = compareScouting(survey, await (await fetch(other)).text())
      expect(comparison.comparable).toBe(1)
      expect(comparison.unchecked).toBe(pest ? 95 : 3)
    }
    finally { releaseGroundDownload(other) }
  }
})

test('reject mismatched rosters, exposed labels, missing samples and invalid geometry', async () => {
  for (const pest of [false, true]) {
    const { map, sheet, survey } = await fixture(pest)
    const badSheets = [survey, sheet.replace('unchecked', 'flagged'), sheet.replace(/checks-v1,\w+/, 'checks-v1,' + '0'.repeat(64)),
      sheet.replace(/^[^,]+,unchecked$/m, 'wrong,absent'), sheet.trim().split('\n').slice(0, -1).join('\n')]
    for (const bad of badSheets) await expect(openGroundWalk(files(map, bad))).rejects.toThrow()
    const features = JSON.parse(map).features
    const first = features[0]
    for (const changed of [
      { ...first, properties: { ...first.properties, prediction: 'flagged' } },
      { ...first, properties: { ...first.properties, source: 'field' } },
      { ...first, geometry: { ...first.geometry, coordinates: pest ? [1, 1] : [[181, 0], [0, 0]] } },
      features[1],
    ]) {
      const altered = JSON.stringify({ type: 'FeatureCollection', features: [changed, ...features.slice(1)] })
      await expect(openGroundWalk(files(altered, sheet))).rejects.toThrow()
    }
  }
})

test('weed and damage observations remain independent of the pest check through export and resume', async () => {
  const { map, sheet, survey } = await fixture(true)
  const walk = await openGroundWalk(files(map, sheet))
  walk.sites[0]!.weeds = 'present'
  walk.sites[1]!.damage = 'absent'
  const url = groundDownload(walk)
  try {
    const csv = await (await fetch(url)).text()
    expect(csv).toContain('cell-0,unchecked,present,unchecked\n')
    expect(csv).toContain('cell-1,unchecked,unchecked,absent\n')
    const result = compareScouting(survey, csv)
    expect(result.comparable).toBe(0)
    expect(result.bothGroupsChecked).toBe(false)
    expect(result.unchecked).toBe(96)
    const resumed = await openGroundWalk(files(map, csv))
    expect(resumed.sites).toEqual(walk.sites)
    expect(resumed.detailed).toBe(true)
  }
  finally { releaseGroundDownload(url) }
  const fence = await fixture(false)
  const bad = fence.sheet.replace('checks-v1', 'pest-checks-v2').replace('reference', 'reference,weeds,damage')
    .replaceAll(',unchecked\n', ',unchecked,present,absent\n')
  await expect(openGroundWalk(files(fence.map, bad))).rejects.toThrow()
  expect(() => compareScouting(fence.survey, bad)).toThrow()
})

import { cropShortcuts, pestCountRows, pixelReuseBySite, reviewDraw, reviewGround, surveyFollowUp } from '../../resources/functions/drone/agriculture/ground-review'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'

test('operator comparison binds both location and survey bytes and matches native totals', async () => {
  for (const crop of [true, false]) {
    const { manifest, survey, map, sheet } = await fixture(crop)
    const digest = pestHash(manifest)
    const checks = crop ? sheet.replace('cell-0,unchecked', 'cell-0,present').replace('cell-26,unchecked', 'cell-26,absent')
      : sheet.replace('span-01,unchecked', 'span-01,present').replace('span-03,unchecked', 'span-03,present')
    const selected = [new File([manifest], 'manifest.json'), new File([survey], 'survey.csv'),
      new File([map], 'locations.geojson'), new File([checks], 'ground-checks.csv')]
    const report = await reviewGround(selected.toReversed(), digest)
    expect(compareScouting(survey, checks)).toMatchObject(report.totals)
    expect(reviewDraw(report, '42', String(report.sites.length))?.totals).toEqual(report.totals)
    expect(reviewDraw(report, '42', '0')).toBeNull()
    const subset = reviewDraw(report, '42', '2')!
    expect(subset.samples).toEqual(crop ? ['cell-63', 'cell-78'] : ['span-01', 'span-03'])
    const receipt = scoutingWorksheet(survey, '42,2').receipt
    const plan = JSON.stringify(receipt)
    const file = (text: string) => new File([text], 'plan.json')
    const saved = await reviewGround([file(plan + '\r\n'), ...selected], digest)
    expect(compareScouting(survey, checks, plan)).toMatchObject({
      draw: { ...saved.saved, totals: subset.totals, extra: subset.extra },
    })
    expect(saved.saved).toMatchObject({ walkNumber: '42', size: 2 })
    expect(reviewDraw(saved, '7', '1')).toEqual(subset)
    expect(reviewDraw(saved, '', '')).toEqual(subset)
    for (const wrong of ['{}', plan.replace('"42"', '"43"'), plan.replace('"size":2', '"size":1'),
      plan.replace(/("worksheetSha256":")[a-f0-9]+/, '$1bad'), plan.replace(/("planSha256":")[a-f0-9]+/, '$1bad'),
      plan + '\n\n', plan.padEnd(1025)]) {
      await expect(reviewGround([...selected, file(wrong)], digest)).rejects.toThrow()
    }
    await expect(reviewGround([...selected, file(plan), file(plan)], digest)).rejects.toThrow()
    expect(subset.extra).toBe(crop ? 2 : 0)
    expect(subset.totals.unchecked).toBe(crop ? 2 : 0)
    expect(subset.totals.misses).toBe(0)
    expect(subset.totals.falseAlarms).toBe(0)
    const pendingGroups = surveyFollowUp(report, '')
    expect(pendingGroups.reduce((total, group) => total + group.pending, 0)).toBe(report.totals.unchecked)
    for (const group of pendingGroups) {
      const pending = report.sites.filter(site => site.prediction === group.prediction && site.finding === 'unchecked')
      expect(group.next).toBe(pending[0]?.sample ?? '')
      for (const [i, site] of pending.entries()) {
        const navigation = surveyFollowUp(report, site.sample).find(row => row.prediction === group.prediction)
        expect(navigation).toMatchObject({ position: i + 1, next: pending[(i + 1) % pending.length]!.sample })
      }
    }
    expect(pestCountRows(report)).toEqual([])
    expect(report.checksSha256).toBe(pestHash(checks))
    if (crop) {
      expect(report.sites[0]).toMatchObject({ sample: 'cell-0', status: 'Miss' })
      expect(report.sites[1]).toMatchObject({ sample: 'cell-26', status: 'False alarm' })
      expect(report.totals.unchecked).toBe(94)
      const pending = report.sites.filter(site => site.finding === 'unchecked')
      const groups = cropShortcuts(report, pending.at(-1)!.sample)
      expect(groups.map(group => group.id)).toEqual(['pests', 'unchecked', 'unknown'])
      expect(groups[1]).toMatchObject({ total: 94, position: 94, next: pending[0]!.sample })
      expect(cropShortcuts({ ...report, detailed: true }, '')[1]).toMatchObject({ id: 'weeds', total: 0, next: '' })
      const overlap = { ...report.sites[0]!, prediction: 'unknown' as const, weeds: 'present' as const }
      const matched = cropShortcuts({ ...report, detailed: true, sites: [overlap] }, overlap.sample)
      expect(matched.filter(group => group.total).map(group => group.id)).toEqual(['pests', 'weeds', 'context', 'unknown'])
    }
    else {
      expect(report.sites.find(s => s.sample === 'span-03')).toMatchObject({ status: 'Unknown survey', finding: 'present' })
      expect(cropShortcuts(report, 'span-03')).toEqual([])
      expect(report.totals).toMatchObject({ comparable: 1, misses: 0, falseAlarms: 0, unknownCoverage: 2, unchecked: 2 })
    }
    await expect(reviewGround(selected, '0'.repeat(64))).rejects.toThrow()
    for (const i of [0, 1, 2]) {
      const file = selected[i]!
      const altered = selected.with(i, new File([file, ' '], file.name))
      await expect(reviewGround(altered, digest)).rejects.toThrow()
    }
    await expect(reviewGround(selected.with(3, selected[1]!), digest)).rejects.toThrow()
    await expect(reviewGround(selected.with(3, new File([checks.replace(/[a-f0-9]{64}/, '0'.repeat(64))], 'ground-checks.csv')), digest)).rejects.toThrow()
  }
})

test('a flagged segment retains its masked stretch even when the scout finds damage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fence-coverage-')), dir = join(root, 'visit')
  try {
    const today = JSON.parse(source('fence/today'))
    const first = today.views[0]
    const strip = Buffer.from(first.strip, 'base64')
    strip.fill(0, 9 * 64, 9 * 64 + 8)
    first.strip = strip.toString('base64')
    first.sha256 = pestHash(strip)
    const receipt = await writeFenceReview(dir, source('fence/route'), source('fence/prior'), JSON.stringify(today), 1796631300000)
    const read = (name: string) => readFileSync(join(dir, name), 'utf8')
    const manifest = read('manifest.json'), report = read('report.json')
    const selected = (json: string, proof = manifest) => [
      new File([proof], 'manifest.json'), new File([read('survey.csv')], 'survey.csv'),
      new File([read('blind/locations.geojson')], 'locations.geojson'),
      new File([read('blind/checks.csv').replace('span-01,unchecked', 'span-01,present')], 'ground-checks.csv'),
      new File([json], 'report.json'),
    ]
    const result = await reviewGround(selected(report), receipt.manifestSha256)
    expect(result.coverage).toMatchObject({ totalM: 32, flaggedM: 2, stableM: 20, unknownM: 10 })
    expect(result.progress).toEqual({ totalM: 32, answeredM: 8, pendingM: 24 })
    expect(result.coverage?.pending).toEqual({ unknownM: 9, flaggedM: 0, stableM: 15, largestGap: 'span-04' })
    const blank = selected(report).with(3, new File([read('blind/checks.csv')], 'ground-checks.csv'))
    const unchecked = await reviewGround(blank, receipt.manifestSha256)
    expect(unchecked.coverage?.pending).toEqual({ unknownM: 10, flaggedM: 2, stableM: 20, largestGap: 'span-04' })
    const respond = async (...samples: string[]) => {
      let text = read('blind/checks.csv')
      for (const sample of samples) text = text.replace(sample + ',unchecked', sample + ',absent')
      const files = selected(report).with(3, new File([text], 'ground-checks.csv'))
      return (await reviewGround(files, receipt.manifestSha256)).coverage?.pending
    }
    expect(await respond('span-04')).toEqual({ unknownM: 2, flaggedM: 2, stableM: 20, largestGap: 'span-01' })
    expect(await respond('span-04', 'span-01', 'span-03')).toEqual({ unknownM: 0, flaggedM: 0, stableM: 8, largestGap: null })
    const checked = selected(report).with(3, new File([read('blind/checks.csv').replaceAll('unchecked', 'absent')], 'ground-checks.csv'))
    const complete = await reviewGround(checked, receipt.manifestSha256)
    expect(complete.coverage?.pending).toEqual({ unknownM: 0, flaggedM: 0, stableM: 0, largestGap: null })
    expect(complete.coverage?.unknownM).toBe(10)
    const noReport = await reviewGround(checked.slice(0, 4), receipt.manifestSha256)
    expect(noReport.progress?.pendingM).toBe(0)
    expect(noReport.coverage).toBeNull()
    expect(result.sites[0]).toMatchObject({ sample: 'span-01', status: 'Found', section: {
      pitchMm: 125, minSpanMm: 1000, requiredColumns: 8,
      flaggedM: 2, unknownM: 1, intervals: ['0 to 1 m · Unknown · masked', '3 to 5 m · Contrast loss'],
    } })
    await expect(reviewGround(selected(report + ' '), receipt.manifestSha256)).rejects.toThrow()
    for (const altered of [
      report.replace('"minSpanMm":1000', '"minSpanMm":2001'),
      report.replace('"start":0', '"start":1'), report.replace('"unknownMm":10000', '"unknownMm":10001'),
      report.replace(result.surveySha256, '0'.repeat(64)), report.replace('"masked"', '"stable"'),
      report.replace('"segment":"span-02"', '"segment":"span-01"'),
    ]) {
      expect(altered).not.toBe(report)
      const proof = JSON.parse(manifest)
      const row = proof.files.find((item: { path: string }) => item.path === 'report.json')
      row.sha256 = pestHash(altered)
      row.bytes = Buffer.byteLength(altered)
      const text = JSON.stringify(proof)
      await expect(reviewGround(selected(altered, text), pestHash(text))).rejects.toThrow()
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('a tiller worksheet stays blind and keeps its unit after withdrawal and resume', async () => {
  const { map, sheet, survey } = await fixture(true)
  const walk = await openGroundWalk(files(map, sheet))
  expect(walk.countUnit).toBeNull()
  const first = walk.sites[0]!
  first.finding = 'present'
  first.count = { unit: 'tillers', checked: 5, pests: 3 }
  expect(() => serializeGround(walk)).toThrow()
  expect(() => serializeGround({ ...walk, countUnit: 'plants' })).toThrow()
  const saved = serializeGround({ ...walk, countUnit: 'tillers' })
  expect(saved).not.toMatch(/flagged|clear|unknown|plants/)
  const resumed = await openGroundWalk(files(map, saved))
  expect(resumed.countUnit).toBe('tillers')
  expect(resumed.sites[0]!.count).toEqual(first.count)
  expect(serializeGround(resumed)).toBe(saved)
  resumed.sites[0]!.count = null
  const empty = serializeGround(resumed)
  expect((await openGroundWalk(files(map, empty))).countUnit).toBe('tillers')
  const result = compareScouting(survey, empty)
  expect(result).toMatchObject({ version: 4, counts: { uncountedSites: 96, clear: { tillers: 0, pestsPerTiller: null } } })
}, 30000)

test('measured fence damage can miss a flag on the same span or cross an image boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'measured-walk-')), dir = join(root, 'inspection')
  try {
    const receipt = await writeFenceReview(dir, source('fence/route'), source('fence/prior'), source('fence/today'), 1796631300000)
    const read = (name: string) => readFileSync(join(dir, name), 'utf8')
    const map = read('blind/locations.geojson')
    const checks = ['fence-gaps-v1,' + receipt.surveySha256, 'sample,reference,gapsMm',
      'span-01,present,40-65|2950-3050|5000-5100', 'span-02,absent,', 'span-03,unchecked,', 'span-04,present,0-8000', ''].join('\n')
    const walk = await openGroundWalk(files(map, checks))
    expect(serializeGround(walk)).toBe(checks)
    expect(serializeGround(walk, true)).toBe(read('blind/checks.csv'))
    expect(serializeGround(walk)).not.toMatch(/flagged|contrast|stable|unknown/)
    const input = ['manifest.json', 'survey.csv', 'blind/locations.geojson', 'report.json'].map(name => new File([read(name)], name.split('/').at(-1)!))
    input.push(new File([checks], 'ground-checks.csv'))
    const reviewed = await reviewGround(input, receipt.manifestSha256)
    const plan = new File([JSON.stringify(scoutingWorksheet(read('survey.csv'), '42,2').receipt)], 'plan.json')
    const planned = await reviewGround([...input, plan], receipt.manifestSha256)
    expect(reviewDraw(planned, '', '')?.samples).toEqual(['span-01', 'span-03'])
    expect(planned.coverage).toEqual(reviewed.coverage)
    await expect(reviewGround([...input.filter(file => file.name !== 'report.json'), plan], receipt.manifestSha256)).rejects.toThrow()
    expect(reviewed.totals.flagged.present).toBe(1)
    expect(reviewed.coverage?.measured).toEqual({ gaps: 4, measuredMm: 8225, lossMm: 50, stableMm: 175, unknownMm: 8000 })
    expect(reviewed.coverage?.gapReview).toEqual({
      minSpanMm: 1000,
      shorter: { fullyFlagged: 0, partlyFlagged: 1, stable: 2, unknown: 0 },
      atLeastMinimum: { fullyFlagged: 0, partlyFlagged: 0, stable: 0, unknown: 1 },
      longestStable: { sample: 'span-01', fromMm: 5000, toMm: 5100, lengthMm: 100 },
    })
    // All three 1 m gaps meet the minimum exactly. The 999 mm gaps do not.
    const boundary = checks.replace('40-65|2950-3050|5000-5100', '1-1000|2001-3001|3100-4100')
      .replace('span-02,absent,', 'span-02,present,0-1000').replace('0-8000', '0-999')
    const compared = await reviewGround(input.with(4, new File([boundary], 'ground-checks.csv')), receipt.manifestSha256)
    expect(compared.coverage?.gapReview).toEqual({
      minSpanMm: 1000,
      shorter: { fullyFlagged: 0, partlyFlagged: 0, stable: 1, unknown: 1 },
      atLeastMinimum: { fullyFlagged: 1, partlyFlagged: 1, stable: 1, unknown: 0 },
      longestStable: { sample: 'span-02', fromMm: 0, toMm: 1000, lengthMm: 1000 },
    })
    expect(reviewed.coverage?.sections.get('span-01')?.measurements).toEqual([
      { fromMm: 40, toMm: 65, lossMm: 0, stableMm: 25, unknownMm: 0 },
      { fromMm: 2950, toMm: 3050, lossMm: 50, stableMm: 50, unknownMm: 0 },
      { fromMm: 5000, toMm: 5100, lossMm: 0, stableMm: 100, unknownMm: 0 },
    ])
    await expect(reviewGround(input.filter(f => f.name !== 'report.json'), receipt.manifestSha256)).rejects.toThrow()
    for (const bad of ['0-0', '2-1', '-1-20', '42-8001', '0-20|19-40', '0-3|0-3', '2-4|0-2', '1-2|', '0.5-2', '05-9',
      Array.from({ length: 65 }, (_, i) => (2 * i) + '-' + (2 * i + 1)).join('|')])
      await expect(openGroundWalk(files(map, checks.replace('40-65|2950-3050|5000-5100', bad)))).rejects.toThrow()
    for (const value of ['absent', 'unchecked'])
      await expect(openGroundWalk(files(map, checks.replace('present', value)))).rejects.toThrow()
    expect(() => compareScouting(read('survey.csv'), checks)).toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('photo support counts each current cell once and ignores reuse confined to earlier follow-ups', () => {
  const observations = new Map([['cell-0', 'unknown'], ['cell-1', 'clear'], ['cell-2', 'unknown'], ['cell-3', 'unknown']])
  const read = (rows?: number[][], total = 5) => pixelReuseBySite(JSON.stringify({
    profile: 'plane-registration-v1', source: 'field', visits: 3, reusedPixelCells: total, reusedCellsByVisit: rows,
  }), observations, 'field')
  expect(read()).toBeUndefined()
  expect(read([[0, 2], [1], [2, 3]])).toEqual(new Map([
    ['cell-0', 'baseline'], ['cell-2', 'baseline and latest visit'], ['cell-3', 'latest visit'],
  ]))
  expect(read([[], [1], []], 1)?.size).toBe(0)
  expect(() => read([[0, 2], [1], [2, 3]], 6)).toThrow()
  expect(() => read([[0, 0], [1], [2, 3]])).toThrow()
  expect(() => read([[0, 2], [4], [2, 3]])).toThrow()
  expect(() => read([[0, 1], [1], [2, 3]])).toThrow()
  expect(() => read([[0, 2], [2, 3]], 4)).toThrow()
})

test('review pools inspected units, keeps zeroes and routes uncounted findings separately from unchecked sites', async () => {
  const { manifest, survey, map, sheet } = await fixture(true)
  const walk = await openGroundWalk(files(map, sheet))
  const clear = survey.split('\n').filter(row => row.endsWith(',clear')).map(row => row.split(',')[0]!)
  const site = (id: string) => walk.sites.find(entry => entry.sample === id)!
  for (const unit of ['tillers', 'plants'] as const) {
    const review = async () => {
      const checks = serializeGround({ ...walk, countUnit: unit })
      const report = await reviewGround([new File([manifest], 'manifest.json'), new File([survey], 'survey.csv'),
        new File([map], 'locations.geojson'), new File([checks], 'ground-checks.csv')], pestHash(manifest))
      expect(compareScouting(survey, checks)).toMatchObject({ counts: report.counts })
      return report
    }
    const first = site(clear[0]!), second = site(clear[1]!), third = site(clear[2]!)
    first.finding = 'present'
    first.count = { unit, checked: 2, pests: 3 }
    second.finding = 'absent'
    second.count = { unit, checked: 8, pests: 0 }
    third.finding = 'absent'
    const report = await review()
    const rows = pestCountRows(report)
    expect(rows[0]!.detail).toBe('No count recorded')
    expect(rows[1]!.detail).toBe('3 pests on 10 ' + unit + ' · 0.3 per ' + unit.slice(0, -1))
    expect(rows[1]!.zeroes).toBe('Zero pests at 1 site · 8 of 10 ' + unit)
    expect(rows[1]!.missing).toBe('Without counts · 0 present · 1 absent · ' + (clear.length - 3) + ' unchecked')
    const zero = (r: typeof report, current: string) => cropShortcuts(r, current).find(g => g.id === 'zero')
    expect(zero(report, '')).toMatchObject({ total: 1, next: second.sample })
    third.count = { unit, checked: 1, pests: 0 }
    const both = await review()
    expect(pestCountRows(both)[1]!.zeroes).toBe('Zero pests at 2 sites · 9 of 11 ' + unit)
    expect(zero(both, second.sample)).toMatchObject({ total: 2, next: third.sample })
    expect(zero(both, third.sample)?.next).toBe(second.sample)
    third.count = null
    expect(report.counts?.uncountedSites).toBe(94)
    expect(cropShortcuts(report, '').find(g => g.id === 'uncounted')).toMatchObject({ total: 1, next: third.sample })
    second.count = null
    expect(pestCountRows(await review())[1]!.detail).toContain('1.5 per ')
    first.count = null
    const withdrawn = await review()
    expect(pestCountRows(withdrawn)[1]).toMatchObject({ detail: 'No count recorded', zeroes: '',
      missing: 'Without counts · 1 present · 2 absent · ' + (clear.length - 3) + ' unchecked' })
    expect(zero(withdrawn, '')).toMatchObject({ total: 0, next: '' })
    expect(withdrawn.counts?.uncountedSites).toBe(96)
  }
}, 30000)

test('counts under stale imagery remain visible without creating a scored site or rounding rare observations to zero', async () => {
  const { manifest, survey, map, sheet } = await fixture(true, 1796518500000 + 86400000)
  const walk = await openGroundWalk(files(map, sheet))
  walk.sites[0]!.finding = 'present'
  walk.sites[0]!.count = { unit: 'plants', checked: 99999, pests: 1 }
  const checks = serializeGround({ ...walk, countUnit: 'plants' })
  const report = await reviewGround([new File([manifest], 'manifest.json'), new File([survey], 'survey.csv'),
    new File([map], 'locations.geojson'), new File([checks], 'ground-checks.csv')], pestHash(manifest))
  expect(report.totals).toMatchObject({ comparable: 0, unknownCoverage: 96, misses: 0, falseAlarms: 0 })
  expect(report.counts?.unknown).toEqual({ sites: 1, plants: 99999, pests: 1, pestsPerPlant: 1 / 99999 })
  expect(pestCountRows(report)[2]!.detail).toBe('1 pest on 99999 plants · 0.00001 per plant')
  expect(compareScouting(survey, checks)).toMatchObject({ counts: report.counts })
}, 30000)

test('blind draw keeps fixed membership across reordered maps, saved answers and inconclusive visits', () => {
  const sites = Array.from({ length: 96 }, (_, i) => ({ sample: 'cell-' + i, finding: 'unchecked' as const }))
  const ids = (list: typeof sites, seed: string, size: string) =>
    blindDraw(list, seed, size)?.map(i => list[i]!.sample)
  const all = ids(sites, '42', '96')!
  expect(all.slice(0, 5)).toEqual(['cell-63', 'cell-78', 'cell-23', 'cell-87', 'cell-72'])
  expect(new Set(all).size).toBe(96)
  expect(ids([...sites].reverse(), '42', '5')).toEqual(all.slice(0, 5))
  expect(ids(sites, '43', '5')).not.toEqual(all.slice(0, 5))
  const resumed = sites.map(s => ({ ...s, finding: s.sample === all[0] ? 'present' as const : s.finding }))
  expect(blindDraw(resumed, '42', '5')).toEqual(blindDraw(sites, '42', '5'))
  for (const invalid of ['', '0', '-1', '01', '1.2', '1e2', '4294967296', ' 1']) {
    expect(blindDraw(sites, invalid, '1')).toBeNull()
    expect(blindDraw(sites, '1', invalid)).toBeNull()
  }
  expect(blindDraw(sites, '1', '97')).toBeNull()
})

function teamFiles(map: string, a: string, b: string) {
  return [new File([b], 'checks-b.csv'), new File([map], 'locations.geojson'), new File([a], 'checks-a.csv')]
}

test('team scouting distinguishes context from pest checks and never splices one site across observers', async () => {
  const { map, sheet, survey } = await fixture(true)
  const a = await openGroundWalk(files(map, sheet)), b = await openGroundWalk(files(map, sheet))
  a.sites[0]!.weeds = 'present'
  b.sites[1]!.finding = 'absent'
  b.sites[1]!.count = { unit: 'plants', checked: 12, pests: 0 }
  b.countUnit = 'plants'
  const input = teamFiles(map, serializeGround(a), serializeGround(b))
  const combined = await openTeamGroundWalk(input)
  expect(await openTeamGroundWalk(input.reverse())).toEqual(combined)
  expect(combined.teams).toEqual([
    { file: 'checks-a.csv', checked: 0, contextOnly: 1 },
    { file: 'checks-b.csv', checked: 1, contextOnly: 0 },
  ])
  const csv = serializeGround(combined.walk)
  expect(csv).toContain('cell-0,unchecked,present,unchecked,,\n')
  expect(csv).toContain('cell-1,absent,unchecked,unchecked,12,0\n')
  expect(compareScouting(survey, csv).unchecked).toBe(95)
  a.countUnit = 'tillers'
  await expect(openTeamGroundWalk(teamFiles(map, serializeGround(a), serializeGround(b)))).rejects.toThrow()
  a.countUnit = null
  b.sites[0]!.finding = 'present'
  await expect(openTeamGroundWalk(teamFiles(map, serializeGround(a), serializeGround(b)))).rejects.toThrow(GroundOverlap)
})

test('combine whole spans, keep gap lengths, reject double visits and mismatched returns', async () => {
  const { map, sheet } = await fixture(false)
  const a = await openGroundWalk(files(map, sheet)), b = await openGroundWalk(files(map, sheet))
  a.sites[0]!.finding = 'present'
  a.sites[0]!.gaps = [{ fromMm: 40, toMm: 65 }]
  b.sites[1]!.finding = 'absent'
  const first = serializeGround(a), second = serializeGround(b)
  const { walk } = await openTeamGroundWalk(teamFiles(map, first, second))
  expect(fenceProgress(walk)).toEqual({ totalM: 32, answeredM: 16, pendingM: 16 })
  expect(walk.sites[0]!.gaps).toEqual(a.sites[0]!.gaps)
  expect(walk.sites[1]!.finding).toBe('absent')
  await expect(openTeamGroundWalk(teamFiles(map, first, first))).rejects.toThrow(GroundOverlap)
  for (const bad of [sheet, second.replace(b.surveySha256, '0'.repeat(64)), second.replace('span-02,absent\n', '')])
    await expect(openTeamGroundWalk(teamFiles(map, first, bad))).rejects.toThrow()
})

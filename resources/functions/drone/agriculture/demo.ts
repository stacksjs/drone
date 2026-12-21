import { defaultPrices, priceSeasons, sharingLedger, sharingReport } from './demo-costs'
import { calculateFarmCosts } from './cost-ledger'
import seed from './demo-seed.json'

const green = '#92d5a7', yellow = '#ffd178', grey = '#aec0bf', dark = '#387668', blue = '#8fd6f4'
function tile(x: number, y: number, w: number, h: number, fill: string, label = '') {
  return { x, y, w, h, fill, label }
}

function raster(grid: number[], width: number, colors: string[]) {
  const height = grid.length / width
  const size = Math.min(560 / width, 320 / height)
  return grid.map((value, i) => tile((600 - width * size) / 2 + i % width * size,
    (360 - height * size) / 2 + Math.floor(i / width) * size, size, size, colors[value]!))
}

const { survey, roots, harvest, pests, herd, fence, water } = seed
const edgeNames = ['West', 'Northwest', 'Strip west', 'Strip tip', 'Strip east', 'Northeast', 'East', 'South']
export const perimeterReplay = seed.perimeter.map(frame => ({
  ...frame, tab: 'Mapping', title: 'Did we miss the narrow strip?', tiles: [],
  metric: frame.edge.multiple + ' of ' + frame.edge.samples + ' edge points with multiple views',
  detail: 'All ' + frame.multiple + ' grid centres have multiple views. A 3 cm wide strip extends 3.5 m north between grid columns. '
    + frame.edge.missing + ' edge points are unseen and ' + frame.edge.single + ' have one view.',
  action: frame.edge.missing
    ? 'Find the unseen tip. Try the same field with the sweep turned 90 degrees.'
    : 'Check the strip on foot. Even six extra photos and a different direction cannot prove coverage between samples.',
  legend: '32 samples per side in walking order · Rows use equal widths regardless of distance',
  sides: frame.rows.map((row, i) => ({
    name: edgeNames[i]!,
    description: edgeNames[i] + ', ' + [...row].filter(v => v === '0').length + ' unseen, ' + [...row].filter(v => v === '1').length + ' single, ' + [...row].filter(v => v === '2').length + ' multiple',
    marks: [...row].map((v, x) => tile(x * 10, 0, 8, v === '0' ? 6 : v === '1' ? 14 : 22, v === '0' ? '#ff9578' : v === '1' ? yellow : green)),
  })),
}))

export const mapReplay = seed.rehearsal.frames.map((frame, i) => ({
  ...frame, tab: 'Mapping', title: 'What did the camera cover?', tiles: [],
  metric: frame.multiple + ' of ' + frame.total + ' cells with multiple views',
  detail: 'Flight ' + (i + 1) + ' captured ' + frame.added + ' of ' + frame.planned + ' expected photos. '
    + 'The combined map has ' + frame.missing + ' unseen cells and ' + frame.single + ' with just one view.',
  action: frame.single || frame.missing
    ? 'Find the red and yellow cells. Would you accept this map before flying the remaining passes?'
    : 'Check surveyed landmarks next. Even full sampled overlap cannot establish location accuracy.',
  legend: 'North at top · Red unseen · Yellow one view · Green multiple views',
}))
const { profile } = roots
export const depthReplay = [false, true].map(incomplete => {
  const height = 308 / profile.layers.reduce((sum, layer) => sum + layer.thicknessMm, 0)
  let top = 26
  const tiles = profile.layers.map(({ depthMm, thicknessMm, deficit, excess }) => {
    const value = incomplete ? (profile.missingDepthsMm.includes(depthMm) ? 'Missing' : 'Recorded')
      : excess ? excess + ' mm excess' : deficit + ' mm deficit'
    const band = tile(36, top, 528, thicknessMm * height, incomplete ? grey : excess ? blue : yellow, depthMm + ' mm   ·   ' + value)
    top += band.h
    return band
  })
  return {
    tab: 'Irrigation', title: 'Can wet topsoil hide a deficit?', tiles,
    metric: incomplete ? 'Deficit unknown' : profile.deficit + ' mm deficit',
    detail: incomplete ? 'The deepest reading is missing. The other three measurements cannot establish a total for the whole profile.'
      : 'The upper layers exceed field capacity. The two deeper layers are dry. This calculation totals their deficits without subtracting water held above them.',
    action: incomplete ? 'Repeat the missing depth before deciding whether to water.'
      : 'Check the active root depth and local conditions. The deficit alone cannot tell you how much to apply.',
    legend: incomplete ? 'Depth labels / grey means the whole profile needs review' : 'Depth labels / blue above capacity, yellow below, band height shows layer thickness',
  }
})

export const fenceWalk = fence.gaps.map(({ section, fromMm, toMm, lossMm, stableMm, unknownMm }, index) => {
  const length = toMm - fromMm
  const aerial = fence.sections[section - 1]!.flatMap(span => {
    const start = Math.max(fromMm, Math.round(span.start * 1000))
    const end = Math.min(toMm, Math.round(span.end * 1000))
    if (end <= start) return []
    const state = span.state === 'loss' ? 'change' : span.state === 'stable' ? 'stable' : 'unknown'
    return [tile(36 + 528 * (start - fromMm) / length, 192, 528 * (end - start) / length, 108,
      state === 'change' ? yellow : state === 'stable' ? green : grey, (end - start) + ' mm ' + state)]
  })
  return {
    index, tab: 'Fences', title: 'What did the camera miss?', metric: 'Gap ' + (index + 1) + ' of ' + fence.gaps.length,
    detail: 'On section ' + section + ', the simulated walk found a gap from ' + fromMm + ' to ' + toMm
      + ' mm from the start. The camera showed change over ' + lossMm + ' mm, stable contrast over ' + stableMm + ' mm and no usable view over ' + unknownMm + ' mm.',
    action: unknownMm ? 'Walk the unseen stretch before relying on this fence.' : 'Check beyond the yellow marks. Stable contrast can hide a real gap.',
    legend: 'Each view fits one gap / blue measured on foot, camera result below',
    tiles: [tile(36, 60, 528, 108, blue, length + ' mm measured'), ...aerial],
  }
})

const names: Record<string, string> = { one: 'One drone', two: 'Two drones', service: 'Service' }
const money = (value: number) => '$' + (value / 100).toFixed(2)

export function compareQuotes(equipment: string, common: string, contractor: string) {
  const scenarios = priceSeasons(equipment, common, contractor)
  if (!scenarios) return null
  const threshold = (key: 'first' | 'total') => {
    const first = scenarios.find(({ options }) => options.find(o => o.name === 'one')![key] < options.find(o => o.name === 'service')![key])
    return first ? 'after ' + first.jobs + (first.jobs === 1 ? ' visit' : ' visits') : 'never within 7 visits'
  }
  const savings = 'One drone beats service on annualized cost ' + threshold('total') + ' and on first-season cash ' + threshold('first') + '.'
  return scenarios.map(({ options, hectares, price, shared, life, ceiling, cashCeiling, jobs }) => {
    const cheapest = options.reduce((a, b) => a.total < b.total ? a : b)
    const winners = options.filter(o => o.total === cheapest.total).map(o => names[o.name])
    const single = options.find(o => o.name === 'one')!
    const service = options.find(o => o.name === 'service')!
    const difference = single.first - service.first
    const cash = difference === 0 ? 'matches the service' : 'costs ' + money(Math.abs(difference)) + (difference > 0 ? ' more' : ' less') + ' than service'
    const budget = ceiling === null
      ? 'Even a free aircraft would exceed the service cost over ' + life + ' seasons.'
      : 'After shared costs, spend at most ' + money(ceiling) + ' on the aircraft over ' + life + ' seasons. '
        + (cashCeiling === null ? 'Even a free aircraft costs more in year one.' : 'The year-one limit is ' + money(cashCeiling) + '.')
    return {
      hectares, savings, tab: 'Costs', title: 'Does ownership pay off?', metric: money(cheapest.perHa) + ' per accepted ha',
      detail: winners.join(' and ') + (winners.length === 1 ? ' costs least' : ' tie') + ' over ' + jobs + (jobs === 1 ? ' visit' : ' visits')
        + ' of 10 ha each. Equipment lasts ' + life + ' seasons at ' + money(price) + ' per drone plus ' + money(shared)
        + ' shared. One drone needs ' + single.retries + (single.retries === 1 ? ' retry.' : ' retries.'),
      action: 'In year one, buying one drone ' + cash + '. ' + budget,
      legend: 'USD per accepted hectare / repeated 10 ha jobs with the same costs and retries',
      tiles: options.map((o, i) => tile(30, 56 + i * 109, 540 * o.perHa / Math.max(...options.map(c => c.perHa)), 50,
        o.total === cheapest.total ? green : grey, names[o.name] + '   ' + money(o.perHa))),
    }
  })
}
export const spreadingLoss = pests.spreading.map(({ grid, lost, alerts, unknown }, index) => ({
  tab: 'Pests', title: index ? 'Did the crop recover?' : 'What if the loss spreads?',
  metric: (unknown ? unknown + ' m² unknown' : lost + ' m² flagged') + ', ' + alerts + (alerts === 1 ? ' alert' : ' alerts'),
  detail: index
    ? 'The loss grew from ' + pests.spreading[0]!.lost + ' to ' + lost + ' m². The screen compares each cell with the field. As more cells lost cover, none stood out enough to trigger the alert.'
    : 'In this separate soybean example, ' + lost + ' of ' + grid.length + ' cells lost green cover. Each cell covers one square metre.',
  action: index
    ? 'Check the grey cells and nearby rows on foot. The missing alert cannot confirm recovery or identify a pest.'
    : 'Compare the yellow area with nearby rows. Play the next visit and decide where to walk.',
  legend: (index ? 'Grey / inspect uncertain loss' : 'Yellow / reduced cover') + '     Green / comparison area',
  tiles: raster(grid.map(value => value + 1), pests.width, [grey, dark, yellow]),
}))

const walk = pests.walk
export const shortWalk = ['Draw', 'Stop 1', 'Stop 2', 'Reveal'].map((step, index) => {
  const reveal = index === 3
  const tiles = raster(reveal ? walk.grid : walk.grid.map(() => 0), pests.width, [dark, yellow])
  walk.stops.forEach((cell, i) => {
    tiles[cell]!.label = String(i + 1)
    tiles[cell]!.fill = index <= i ? blue : i ? green : '#ff9578'
  })
  const detail = [
    'Walk 42 selected two cells before the scout saw the predictions. The rest of the field is hidden during the walk.',
    'The scout found pests in cell ' + walk.stops[0] + '. The second stop is still unchecked.',
    'The scout found no pests in cell ' + walk.stops[1] + '. Both stops are complete. What can we conclude about the rest of the field?',
    'The image screen marked both stops clear. The scout found pests at stop 1. None of the ' + walk.flagged + ' flagged cells was checked.',
  ][index]!
  return {
    tab: 'Pests', step, index, tiles, detail,
    title: reveal ? 'What did the screen miss?' : 'Walk two sites without predictions',
    metric: reveal ? walk.misses + ' miss · ' + walk.unchecked + ' unchecked' : index + ' of 2 checked',
    action: reveal ? 'False alarms remain unassessed. Inspect flagged sites too before judging the screen.'
      : index === 2 ? 'Predict the result, then reveal the image flags.' : 'Keep the image flags hidden until both observations are recorded.',
    legend: reveal ? 'Coral / pests found · Mint / none found · Yellow / image flag · Dark green / unflagged'
      : ['Blue / selected stops · Dark green / other sites', 'Coral / pests found · Blue / next stop',
          'Coral / pests found · Mint / none found'][index]!,
  }
})

export const pestVisits = pests.visits.map(({ grid, patches, alerts }, index) => {
  const tiles = raster(grid, pests.width, [dark, yellow])
  const [a, b] = patches
  const previous = pests.visits[0]!.patches
  tiles[a!.cell]!.label = 'A'
  tiles[b!.cell]!.label = 'B'
  return {
    tab: 'Pests', title: 'Where should a scout walk?',
    metric: patches.length + ' patches, ' + alerts + (alerts === 1 ? ' alert' : ' alerts'),
    detail: (index
      ? 'Three days later, patch A grew from ' + previous[0]!.area + ' to ' + a!.area + ' m². B grew from ' + previous[1]!.area + ' to ' + b!.area + ' m².'
      : 'Compared with the baseline, soybean cover fell across ' + a!.area + ' m² at A and ' + b!.area + ' m² at B.')
      + ' The scouting threshold is ' + pests.threshold + ' m².',
    action: (index ? 'Inspect A first. Compare leaves with B and nearby healthy rows.' : 'Check both marked cells on foot and revisit the same grid.')
      + ' Cover loss alone cannot identify an insect.',
    legend: 'Yellow / reduced cover     Green / comparison area     A and B / inspection points',
    tiles,
  }
})

export const seasons = compareQuotes(defaultPrices[0]!, defaultPrices[1]!, defaultPrices[2]!)!
export const harvestReveal = {
  tab: 'Harvest', title: 'Do the independent samples agree?', metric: '2 disagreements in 2 comparisons',
  detail: 'Plot 01 was called ready but both readings exceed the 65 to 69% range. Plot 02 was on hold but both readings fall inside it.',
  action: 'Recheck 01 and 02 before acting. The new readings cannot settle the earlier conflict on 03. Sample 04. The grower decides.',
  legend: 'Independent moisture (%) / yellow disagreement, grey unresolved',
  tiles: harvest.map(({ name, decision, check, readings }, i) => {
    const comparable = decision !== 'unknown' && check !== 'unchecked'
    const agrees = (decision === 'ready') === (check === 'present')
    return tile(32 + i % 2 * 268, i < 2 ? 180 : 32, 268, 148,
      comparable ? agrees ? green : yellow : grey,
      name.slice(-2) + ' · ' + (readings.length ? readings.join(' / ') : 'No data'))
  }),
}

export const chapters = [
  {
    tab: 'Mapping', title: 'How do we cover a field?', metric: survey.estimatedPhotos + ' photos planned',
    detail: 'The planner divides a ' + survey.areaM2 + ' m² practice plot into ' + survey.lanes + ' passes. Arrows show alternating travel in this schematic.',
    action: 'Check the boundary and photo overlap before collection. This plan contains no captured images.',
    legend: 'Survey lanes / illustrative route',
    tiles: Array.from({ length: survey.lanes }, (_, i) => tile(30, 30 + i * 300 / survey.lanes, 540, 300 / survey.lanes,
      i % 2 ? green : '#c3e895', (i % 2 ? '←     ' : '') + 'Pass 0' + (i + 1) + (i % 2 ? '' : '     →'))),
  },
  {
    tab: 'Irrigation', title: 'Where should we check water?', metric: 'Review site 1',
    detail: 'Only site 1 stays above the ' + roots.trigger + ' mm deficit trigger. Site 3 crosses it and site 4 lacks a reading.',
    action: 'Check the soil at site 1 and repeat uncertain readings. These ranges describe a deficit, not a watering amount.',
    legend: 'Root-zone deficit / four sample sites',
    tiles: roots.sites.map(({ range, decision }, i) => tile(32 + i % 2 * 268, 32 + Math.floor(i / 2) * 148, 268, 148,
      decision === 'review-irrigation' ? yellow : decision === 'below-trigger' ? green : grey,
      'S' + (i + 1) + '   ' + (range ? Math.round(range.lowMm) + ' to ' + Math.round(range.highMm) + ' mm' : 'Missing'))),
  },
  {
    tab: 'Harvest', title: 'Which plot looks ready?', metric: 'Plot 01 meets criteria',
    detail: 'Corn silage samples support plot 01. Hold plot 02. The samples disagree on 03 and nobody sampled 04.',
    action: 'Resample the northern plots. The grower decides when to harvest.',
    legend: 'Silage review / north at top',
    tiles: harvest.map(({ name, decision }, i) => tile(32 + i % 2 * 268, i < 2 ? 180 : 32, 268, 148,
      decision === 'ready' ? green : decision === 'hold' ? yellow : grey, name.slice(-2) + '   ' + decision)),
  },
  pestVisits[0]!,
  {
    tab: 'Livestock', title: 'Where might animals be?', metric: herd.candidates + ' possible sightings',
    detail: herd.unresolved + ' groups remain unresolved and ' + herd.unseen + ' cells were unseen. Warm shapes can overlap or come from other heat sources.',
    action: 'Walk the blind spots and verify the warm areas. Do not use this as a herd count.',
    legend: 'Yellow / warm     Grey / unseen     Green / cool',
    tiles: raster(herd.grid, herd.width, [grey, dark, yellow]),
  },
  {
    tab: 'Fences', title: 'Which stretch needs a visit?', metric: fence.loss + ' m of possible loss',
    detail: 'Two visits cover a ' + fence.length + ' m fence route. The first section changed between metres 3 and 5. Another ' + fence.unknown + ' m cannot be assessed.',
    action: 'Inspect the yellow span on foot and revisit grey sections. A gap in coverage cannot confirm a break.',
    legend: 'Four 8 m sections / green stable, yellow change, grey unknown',
    tiles: fence.sections.flatMap((section, i) => section.map(s => tile(36 + s.start * 66, 32 + 74 * i, (s.end - s.start) * 66, 66,
      s.state === 'loss' ? yellow : s.state === 'stable' ? green : grey, (s.end - s.start) + ' m'))),
  },
  {
    tab: 'Dry run', title: 'Can we rehearse a water pass?', metric: water.emitted + ' ' + water.unit + ' released',
    detail: 'Blue marks a preselected water zone. Yellow marks cells touching an exclusion. This example uses a separate plan from the soil checks.',
    action: 'Review the exclusion with the grower. The simulation has no connection to a pump or aircraft.',
    legend: 'Blue / planned water     Yellow / excluded     Green / outside zone',
    tiles: raster(water.grid, 8, [dark, blue, yellow]),
  },
  seasons[0]!,
].map((chapter, index) => ({ ...chapter, index }))

export const duration = 120
export function startDemo(index = 0, tour = true, playing = false) {
  return { index, tour, playing, tick: 0 }
}

export function advanceDemo(current: ReturnType<typeof startDemo>, speed: number, loop: boolean) {
  if (!current.playing) return current
  const tick = current.tick + speed
  if (tick < duration) return { ...current, tick }
  if (current.tour && current.index + 1 < chapters.length) return startDemo(current.index + 1, true, true)
  if (loop) return startDemo(current.tour ? 0 : current.index, current.tour, true)
  return { ...current, tick: duration, playing: false }
}

// Use separate marks because the exclusion cuts through half-metre cells.
export const waterMaps = water.runs.map(run => {
  let field = '', protectedCells = '', wet = '', breaches = ''
  let hits = 0
  run.grid.forEach((value, index) => {
    const x = index % 8 * 20, y = Math.floor(index / 8) * 20
    const square = 'M' + x + ' ' + y + 'h20v20h-20Z'
    field += square
    if (water.grid[index] === 2) protectedCells += square
    if (value & 1) wet += 'M' + (x + 2) + ' ' + (y + 2) + 'h6v6h-6Z'
    if (value & 2) {
      hits++
      breaches += 'M' + (x + 9) + ' ' + (y + 9) + 'l9 9m0 -9l-9 9'
    }
  })
  return { ...run, field, protectedCells, wet, breaches, hits }
})

// Align the modeled probes at the stop request. Hold and label each last
// observation once the shorter recording ends.
export const lastWaterStep = Math.max(...water.runs.map(run => run.tail.length)) - 1
export const firstStripStep = Math.min(...water.runs.flatMap(run => run.arrivals.map(event => event.step)))
export function waterFrames(index: number) {
  return water.runs.map(run => {
    const step = Math.min(index, run.tail.length - 1)
    const [amount, flow] = run.tail[step]!
    const inside = run.arrivals.findLast(event => event.step <= step)?.ml ?? 0
    return {
      reached: inside > 0, strip: inside > 0 && inside < .001 ? 'Under 0.001' : inside.toFixed(3),
      name: run.name, verified: run.verified, width: amount! * 2, amount: amount!.toFixed(3), flow: flow!.toFixed(3),
      time: (step * 0.02).toFixed(2), ended: step === run.tail.length - 1,
    }
  })
}

const bids: Record<string, string> = {
  'shared-s500': 'Shared S500',
  'shared-x500': 'Shared X500, list',
  'dealer-x500': 'Shared X500, dealer',
  independent: 'Four X500s',
  service: 'Service',
}

function farmForecast(stage: 'planned' | 'missed' | 'returned', detailMm: number, remap: boolean) {
  const report = sharingReport(stage)
  const shared = report.results.find(row => row.name === 'shared-x500')!
  const service = report.results.find(row => row.name === 'service')!
  const ledger = sharingLedger(stage, detailMm, remap)
  const adjusted = calculateFarmCosts(ledger)
  const fleet = adjusted.results.find(row => row.name === shared.name)!
  const limit = adjusted.purchaseLimits.find(row => row.fleet === shared.name)
  const { lanes } = seed.capacity.detail.find(row => row.detailMm === detailMm)!
  const max = Math.max(...report.results.map(row => row.seasonalCents))
  return {
    csv: 'data:text/csv;charset=utf-8,' + encodeURIComponent(ledger),
    filename: 'four-farms-' + detailMm + 'mm-' + (remap ? 'remap-' : 'correction-') + stage + '.csv',
    tab: 'Costs', title: 'Can four farms share one drone?',
    metric: limit
      ? detailMm + ' mm · At least ' + money(fleet.seasonalCents) + ' per season for the shared X500'
      : 'Only ' + shared.accepted / 10000 + ' of ' + report.requested / 10000 + ' ha accepted',
    detail: !limit
      ? 'The fourth farm rejected the repeat map. Travel and labour still count. Compare prices again when all four farms have usable maps.'
      : (remap
        ? (4 + fleet.retries) + ' full visits need at least ' + lanes.minutes + ' minutes each at 60% side overlap.'
        : 'Four full visits need at least ' + lanes.minutes + ' minutes each at 60% side overlap. Keep '
        + (fleet.retries === 1 ? 'one hour for a correction.' : 'two one-hour corrections.'))
        + ' With ' + lanes.packs + ' packs, first-season cash starts at ' + money(fleet.firstSeasonCents) + '.',
    action: !limit
      ? 'Ask what went wrong on farm four. Can the crew return before the mapping window closes?'
      : (lanes.maxStationMs < lanes.cycleMs ? 'Disk capture is too slow. ' : '')
        + (lanes.exceedsWindow ? 'The two-hour visit does not fit. ' : '')
        + 'Operations alone cost at least ' + money(fleet.operatingCents) + ' versus ' + money(service.seasonalCents)
        + ' for service. ' + (limit.seasonalMaxEachCents === null
          ? 'Even free equipment cannot close the gap.' : 'Check a feasible route before pricing equipment.'),
    legend: 'Original bids in USD per season for 40 ha. The chart assumes two-hour shared visits.',
    savings: 'The chart excludes the extra mapping time and batteries priced in the X500 check. Only the list-price X500 changes.',
    tiles: report.results.map((row, i) => {
      const complete = row.accepted === report.requested
      return tile(30, 44 + i * 68, complete ? 540 * row.seasonalCents / max : 0, 29,
        row === shared ? yellow : row === service ? green : grey,
        bids[row.name] + '   ' + (complete ? money(row.seasonalCents) : 'Incomplete'))
    }),
  }
}

export const farmForecasts = seed.capacity.detail.map(({ detailMm }) => ({
  detailMm,
  stages: (['planned', 'missed', 'returned'] as const).map(stage => farmForecast(stage, detailMm, false)),
  remaps: (['planned', 'missed', 'returned'] as const).map(stage => farmForecast(stage, detailMm, true)),
}))

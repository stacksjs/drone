import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sharedControlPlan } from '../resources/functions/drone/mapping/shared-control'
import type { MarkerLayout } from '../resources/functions/drone/mapping/shared-control'
import { stripStations } from './qualify-strip-map'

export function controlReview(layout: MarkerLayout, twelve = false) {
  const frames = stripStations(twelve ? 'twelve-loaded' : 'seven-loaded')
  const { summary: s, controls, checks, cells } = sharedControlPlan(frames, layout)
  const outside = s.outsideControls + s.outsideChecks
  const minutes = Math.round(s.observations / 12)
  const x = (mm: number) => 70 + mm * .0015
  const y = (mm: number) => 120 + mm * .0015
  const map = [
    ...cells.filter(c => c.critical.length).map(c =>
      '<rect x="' + x(c.left) + '" y="' + y(c.top) + '" width="' + (c.right - c.left) * .0015 + '" height="' + (c.bottom - c.top) * .0015 + '" fill="#ffceab"/>'),
    ...checks.map(p => '<circle cx="' + x(p.eastMm) + '" cy="' + y(p.southMm) + '" r="2.6" fill="#476cbc"/>'),
    ...controls.map(p => '<circle cx="' + x(p.eastMm) + '" cy="' + y(p.southMm) + '" r="4.5" fill="' + (p.missingMm2 ? '#bc4025' : '#116452') + '"/>'),
  ]
  const lines = [
    frames.length + ' images per visit', s.observations + (twelve ? ' observations across twelve sites' : ' observations, down from 8,520'),
    'About ' + Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min at 5 seconds each',
    s.controls + ' controls and ' + s.checks + ' separate checks',
    outside + ' positions outside the field', '',
    'Lose one control', 'Minimum views fall from ' + s.minViews + ' to ' + s.minAfterLoss,
    s.criticalControls + ' controls can leave a gap',
    'Largest gap is ' + s.worstMissingM2.toFixed(1) + ' m²', '',
    'Lose one independent check', 'Up to ' + s.worstLostCheckCells + ' cells lose check coverage',
    'Each cell measures 5 × 5 m', '',
    'Green and red dots are controls.', 'Red dots can leave orange gaps.',
    'Each gap is a separate possibility.', 'Blue dots are independent checks.',
  ]
  return { summary: s, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 800" font-family="system-ui,sans-serif" fill="#153c34">
<title>Survey markers | ${outside ? 'Extended' : 'Field only'}</title>
<rect width="960" height="800" fill="#faf9f4"/>
<text x="30" y="52" font-size="28" font-weight="700">10 ha survey · ${outside ? 'Extended' : 'Field only'}</text>
<a href="${outside ? 'inside' : 'extended'}.svg"><rect x="527" y="17" width="388" height="52" rx="12" fill="#164f40"/>
<text x="721" y="51" text-anchor="middle" font-size="21" fill="white">Compare ${outside ? 'field only' : 'extended layout'} →</text></a>
<rect x="70" y="120" width="375" height="600" fill="#dcece0" stroke="#658675"/>
${map.join('\n')}
${lines.map((line, i) => '<text x="527" y="' + (114 + i * 33) + '" font-size="21" font-weight="' + ([0, 6, 11].includes(i) ? 700 : 400) + '">' + line + '</text>').join('\n')}
<text x="30" y="783" font-size="17">Synthetic flat field · Illustrative timing only · No field accuracy or flight approval</text>
</svg>` }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: bun scripts/qualify-control-layout.ts <output-dir> [--twelve]')
    process.exit(0)
  }
  const twelve = args[1] === '--twelve'
  assert(args.length === (twelve ? 2 : 1) && args[0] && !args[0].startsWith('-'), 'Supply a fresh output directory and optionally --twelve')
  const root = resolve(args[0])
  mkdirSync(root, { mode: 0o700 })
  const summaries = (['inside', 'extended'] as const).map((layout) => {
    const review = controlReview(layout, twelve)
    writeFileSync(join(root, layout + '.svg'), review.svg)
    return review.summary
  })
  writeFileSync(join(root, 'layout-summary.json'), JSON.stringify(summaries, null, 2))
  writeFileSync(join(root, 'README.txt'), 'Extract the folder and open inside.svg in a browser. Use Compare to switch layouts offline.\nEach loss is modeled separately. A missing control removes all dependent images from the model. A missing check affects repeat coverage within 20 m. Neither scenario qualifies the remaining map.\n')
}

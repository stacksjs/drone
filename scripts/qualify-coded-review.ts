import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { codedSurvey } from '../resources/functions/drone/mapping/coded-survey'
import { faces, render } from './coded-survey-fixture'

export function markerReview(covered: boolean) {
  const frame = render([faces[3]!], 0, covered ? 'occluded' : 'clear')
  const scan = codedSurvey(frame)
  const code = scan.readings[0]?.code
  assert.equal(scan.readings.length, 1)
  assert.equal(code, covered ? 23 : 3)
  assert.equal(scan.registrationAllowed, false)
  // Run-length draw the exact pixels supplied to the detector.
  const strips = []
  for (let y = 0; y < frame.height; y++) {
    let x = 0
    while (x < frame.width) {
      const start = x, grey = frame.data[4 * (y * frame.width + x)]!
      while (x < frame.width && frame.data[4 * (y * frame.width + x)] === grey) x++
      strips.push('<rect x="' + start + '" y="' + y + '" width="' + (x - start) + '" height="1" fill="rgb(' + [grey, grey, grey].join(',') + ')"/>')
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 740" font-family="system-ui,sans-serif" fill="#193f36">
<title>Survey marker 3 | ${covered ? 'Partly covered' : 'Clear'}</title>
<rect width="440" height="740" fill="#f7f6ee"/>
<text x="24" y="37" font-size="15" font-weight="700">SYNTHETIC SURVEY · ${covered ? '2 / 2' : '1 / 2'}</text>
<text x="24" y="81" font-size="28" font-weight="700">${covered ? 'The ID has changed' : 'Can we trust the ID?'}</text>
<g transform="translate(80 108) scale(3.5)" shape-rendering="crispEdges">${strips.join('')}</g>
<text x="24" y="429" font-size="19">Placed marker</text>
<text x="416" y="429" font-size="22" font-weight="700" text-anchor="end">3</text>
<text x="24" y="469" font-size="19">Camera reads</text>
<text id="result" x="416" y="469" font-size="22" font-weight="700" text-anchor="end" fill="${covered ? '#a23e22' : '#193f36'}">${code}</text>
<path d="M24 490H416" stroke="#b2c5ba"/>
<text x="24" y="527" font-size="19" font-weight="700">Registration withheld</text>
<text x="24" y="562" font-size="17">${covered ? 'Covering the left half hid two white cells.' : 'The code matches the marker we placed.'}</text>
<text x="24" y="588" font-size="17">${covered ? 'The new pattern is also a valid code.' : 'Now simulate a partially covered sign.'}</text>
<a href="${covered ? 'start' : 'covered'}.svg"><rect x="24" y="620" width="392" height="60" rx="12" fill="#165442"/>
<text x="220" y="658" text-anchor="middle" font-size="20" fill="white">${covered ? 'Replay from the start' : 'Cover the left half →'}</text></a>
<text x="220" y="716" text-anchor="middle" font-size="15">Confirm identity independently before mapping.</text>
</svg>`
}

if (import.meta.main) {
  assert(process.argv.length === 3, 'Supply a fresh private output directory')
  const root = resolve(process.argv[2]!)
  mkdirSync(root, { mode: 0o700 })
  for (const covered of [false, true]) writeFileSync(join(root, covered ? 'covered.svg' : 'start.svg'), markerReview(covered))
}

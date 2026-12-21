import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Only for the checked synthetic fixture. Keep explanatory artwork outside
// both verified file lists. Links work on an offline copy of the directory.
export function stripReview(root: string, counts: number[], photos: number) {
  const files = ['start.svg', 'first-check.svg', 'second-check.svg']
  const names = ['Baseline', 'First revisit', 'Second revisit']
  const notes = ['Watch the marked square.', 'Below the six-cell alert threshold.', 'One alert for a ground inspection.']
  const maps = ['field', 'day-1', 'day-2']
  const text = (x: number, y: number, label: string, size = 20, fill = '#183f37') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}">${label}</text>`
  for (const [day, file] of files.entries()) {
    const png = readFileSync(join(root, 'maps', maps[day] + '.png')).toString('base64')
    const cells = counts[day]!
    const tabs = files.map((target, i) => {
      const x = 40 + 300 * i
      return `<a href="${target}"><rect x="${x}" y="105" width="281" height="52" rx="10" fill="${day === i ? '#174e43' : '#dce8dc'}"/>
        ${text(x + 20, 138, (i + 1) + '   ' + names[i], 21, day === i ? 'white' : '#183f37')}</a>`
    }).join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 750" font-family="system-ui,sans-serif">
      <title>Ten hectares across three visits. ${names[day]}</title>
      <rect width="960" height="750" fill="#faf9f3"/>
      ${text(40, 35, 'SYNTHETIC FIELD    /    10 HA    /    ' + photos + ' PHOTOS PER VISIT', 16, '#95522a')}
      ${text(40, 81, 'Which patch needs a closer look?', 36)}
      ${tabs}
      <defs><image id="field" width="500" height="800" href="data:image/png;base64,${png}"/></defs>
      <svg x="40" y="188" width="300" height="480" viewBox="0 0 500 800">
        <use href="#field"/><rect x="200" y="250" width="100" height="100" stroke="white" stroke-width="4" fill="none"/>
      </svg>
      <svg x="375" y="188" width="260" height="260" viewBox="200 250 100 100" overflow="hidden">
        <use href="#field"/>
      </svg>
      ${text(660, 223, '50 m close-up', 22)}
      ${text(660, 278, day ? cells + ' cells' : 'Reference', 33)}
      ${text(660, 316, day ? cells * 25 + ' m² flagged' : 'No comparison yet')}
      ${text(375, 495, notes[day]!, 25)}
      ${text(375, 538, 'The two original brown areas stayed the same.')}
      ${text(375, 570, 'Only the new patch grew. Check the crop on foot.')}
      ${text(375, 602, 'Colour alone cannot identify pests or water stress.')}
      <a href="compare/cell.svg">${text(375, 656, 'Compare original samples in cell 1474 ↗', 22, '#126958')}</a>
      ${text(40, 716, 'Select a visit above. No physical flight, diagnosis or treatment.', 18)}
    </svg>`
    writeFileSync(join(root, file), svg)
  }
}

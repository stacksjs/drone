// Two synthetic exposures preceding complete.json. One signature moves
// one 0.5 m cell over 280 ms. The two close groups stay separate.
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const current = await Bun.file(join(import.meta.dir, 'complete.json')).text()
const previous = []
for (const step of [2, 1]) {
  const visit = JSON.parse(current)
  visit.visitId = 'earlier-' + step
  for (const frame of visit.captures) {
    frame.captureId = visit.visitId + '-' + frame.tileId
    frame.alignmentId = 'alignment-' + frame.captureId
    frame.capturedAtMs -= step * 140
    const bytes = Buffer.from(frame.data, 'base64')
    for (let cell = 0; cell < 400; cell++) {
      const x = cell % 20 + (frame.tileId === 'east' ? 12 : 0), y = Math.floor(cell / 20)
      const left = step === 2 ? 5 : 6
      const warm = ((y === 5 || y === 6) && ((x >= left && x < left + 3) || (x >= 25 && x < 28)))
        || (x >= 14 && x < 17 && y >= 10 && y < 12) || (x >= 18 && x < 21 && y >= 11 && y < 13)
        || (x >= 24 && x < 27 && y >= 14 && y < 16)
      bytes.writeUInt16LE((warm ? 31000 : 29200) + step + (x + 3 * y) % 10, cell * 2)
    }
    frame.data = bytes.toString('base64')
    frame.sha256 = digest(JSON.stringify([visit.blockSha256, visit.visitId, frame.tileId, frame.captureId, frame.calibrationId,
      frame.alignmentId, frame.capturedAtMs, frame.clockBoundMs, frame.errorCk, frame.positionBoundMm, digest(bytes)]))
  }
  previous.push(visit)
}
await Bun.write(join(import.meta.dir, 'history.json'), JSON.stringify({
  profile: 'thermal-sequence-v1', currentSha256: digest(current), maxGapMs: 200, previous,
}, null, 2) + '\n')

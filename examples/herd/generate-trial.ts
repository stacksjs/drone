// Synthetic rectangles only. No training, inference or independent observations.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { herdDigest } from '../../resources/functions/drone/agriculture/herd'

const root = process.argv[2]
if (!root || process.argv.length !== 3) throw new Error('Supply a new trial directory')
await mkdir(root, { mode: 0o700 })
await mkdir(join(root, 'originals'), { mode: 0o700 })
const save = (name: string, data: string | Uint8Array) => writeFile(join(root, name), data, { flag: 'wx', mode: 0o600 })
const method = ['mock model', 'mock preprocessing', 'mock merge'].map(text => herdDigest(text)).join(',') + ',800000'
const protocol = 'cattle-trial-v1,' + method + ',1,1,0,0,0\nSynthetic rectangles. No detector or field evidence.\n'
await save('originals/protocol.txt', protocol)
const inventory = ['cattle-split-v3,synthetic,6,' + herdDigest(protocol)]
const predictions = ['cattle-predictions-v1,synthetic,4,' + method]
const labels = ['cattle-labels-v1,synthetic,4']
const box = '10000,20000,30000,40000'
const misplaced = '60000,20000,80000,40000'
for (const [index, farm] of ['west', 'east', 'north', 'north', 'south', 'south'].entries()) {
  const image = createImageData(100, 100, { hasAlpha: false, bitDepth: 8 })
  const occupied = index % 2 === 0
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
    const shade = occupied && y >= 20 && y < 40 && x >= 10 && x < 30 ? 230 : 40 + index * 20
    image.data.set([shade, shade, shade, 255], (100 * y + x) * 4)
  }
  const jpeg = await encode(image, 'jpeg')
  const photo = herdDigest(jpeg)
  await save('originals/' + photo + '.jpg', jpeg)
  const frame = [farm, 'flight-' + index, photo, 100, 100].join(',')
  inventory.push([index === 0 ? 'train' : index === 1 ? 'tune' : 'test', frame].join(','))
  if (index < 2) continue
  labels.push('complete,' + frame + (occupied ? ',1\n' + box : ',0'))
  predictions.push('complete,' + frame + (index >= 4 ? ',1\n' + misplaced : occupied ? ',1\n' + box : ',0'))
}
for (const [name, lines] of Object.entries({ inventory, predictions, labels }))
  await save(name + '.csv', lines.join('\n') + '\n')

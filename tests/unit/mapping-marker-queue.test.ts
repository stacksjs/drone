import { expect, test } from 'bun:test'
import { labelQueue } from '../../resources/functions/drone/mapping/marker-client'

function pair(folder: string, pixels: string) {
  const imageSha256 = Bun.SHA256.hash(pixels, 'hex')
  const manifest = JSON.stringify({ imageSha256 })
  const files = [new File([manifest], 'manifest.json'), new File([pixels], 'image.png')]
  for (const file of files)
    Object.defineProperty(file, 'webkitRelativePath', { value: 'photos/' + folder + '/' + file.name })
  return { files, saved: { imageSha256, manifestSha256: Bun.SHA256.hash(manifest, 'hex'), marks: null } }
}

test('resume checks earlier bytes and queues only missing labels in folder order', async () => {
  const a = pair('field-001', 'a'), b = pair('field-002', 'b')
  const files = [...b.files, ...a.files]
  expect((await labelQueue(files, [])).map(f => f.name)).toEqual(['field-001', 'field-002'])
  expect((await labelQueue(files, [a.saved])).map(f => f.name)).toEqual(['field-002'])
  expect(await labelQueue(files, [a.saved, b.saved])).toEqual([])
  await expect(labelQueue(b.files, [a.saved])).rejects.toThrow()
  const changed = pair('field-001', 'other')
  await expect(labelQueue([a.files[0]!, changed.files[1]!], [a.saved])).rejects.toThrow()
  await expect(labelQueue([...files, ...pair('field-003', 'a').files], [])).rejects.toThrow()
  await expect(labelQueue(files.slice(1), [])).rejects.toThrow()
  await expect(labelQueue([...files, new File(['secret'], 'plan.json')], [])).rejects.toThrow()
})

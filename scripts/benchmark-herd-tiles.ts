// Private replay of published Derval images. No detector files or photos are distributed.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { launch, navigate, waitFor } from '@stacksjs/testing/browser'
import { herdDigest } from '../resources/functions/drone/agriculture/herd'
import { jpegFrame } from '../resources/functions/drone/agriculture/herd-jpeg'
import type { scanHerdPixels } from '../resources/functions/drone/agriculture/herd-tiles'

const [assets, photos] = process.argv.slice(2)
assert(assets && photos && process.argv.length === 4, 'Supply local runtime/model and Derval JPEG directories')
const runtime = {
  'ort.wasm.min.mjs': 'c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234',
  'ort-wasm-simd-threaded.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
  'ort-wasm-simd-threaded.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
  'yolox_s.onnx': 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063',
}
const inputs = [
  ['DJI_20230809145607_0007_V.JPG', '075313d0ad2ddacd594d354cb80d988e19bc10a25de048fcbccc9ef1305f8d1f', '4c1600766fad7faa6e854add4f49d8e99008d5ac8ec300ea1182386ca77d7389'],
  ['DJI_20230809145619_0021_V.JPG', 'f9230090933d6e5b1fef81b7faf68e6de0fbe03d1bdf29f660448d9012be829d', '9d42dc9566642c62d6d2e95b6f29bedeb37e057c72ec7be09347f4a73d7a211f'],
  ['DJI_20230809145641_0047_V.JPG', '744e33c73727d5c3932127ffa857b0e3caa0519b62d17775fd99a9a25ac409b0', 'c71b26779dfac71839db265c7f1bc195c8a17a52c6cc7238dcbe4ecc1681b24d'],
] as const
const routes = new Map<string, Blob>()
for (const [file, expected] of Object.entries(runtime)) {
  const bytes: Uint8Array<ArrayBuffer> = await Bun.file(join(assets, file)).bytes()
  assert.equal(herdDigest(bytes), expected, file)
  routes.set('/' + file, new Blob([bytes], { type: file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript' }))
}
for (const [file, digest] of inputs) {
  const bytes: Uint8Array<ArrayBuffer> = await Bun.file(join(photos, file)).bytes()
  assert.equal(herdDigest(bytes), digest, file)
  assert.deepEqual(jpegFrame(bytes), { width: 4000, height: 3000 })
  routes.set('/' + file, new Blob([bytes], { type: 'image/jpeg' }))
}
const build = await Bun.build({ target: 'browser', entrypoints: ['resources/functions/drone/agriculture/herd-tiles.ts'] })
assert(build.success && build.outputs.length === 1)
const scan = await build.outputs[0]!.text()
routes.set('/scan.js', new Blob([scan], { type: 'text/javascript' }))
const client = `
import * as ort from '/ort.wasm.min.mjs'
import { scanHerdPixels } from '/scan.js'
ort.env.wasm.numThreads = 1
const session = await ort.InferenceSession.create('/yolox_s.onnx', { executionProviders: ['wasm'] })
globalThis.replay = async (path, expected) => {
  const photo = await createImageBitmap(await (await fetch(path)).blob())
  if (photo.width !== 4000 || photo.height !== 3000) throw Error('Wrong dimensions')
  const ctx = new OffscreenCanvas(4000,3000).getContext('2d', { willReadFrequently: true })
  ctx.drawImage(photo,0,0)
  photo.close()
  const pixels = ctx.getImageData(0,0,4000,3000).data
  const hash = await crypto.subtle.digest('SHA-256', pixels)
  if (Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('') !== expected)
    throw Error('Decoded pixels differ')
  return scanHerdPixels(4000, 3000, pixels, async input => {
    const tensor = new ort.Tensor('float32',input,[1,3,640,640])
    try {
      const outputs = await session.run({[session.inputNames[0]]: tensor})
      const out = outputs[session.outputNames[0]]
      try {
        if (out.dims.join() !== '1,8400,85') throw Error('Unexpected output dimensions')
        return out.data.slice()
      } finally { out.dispose() }
    } finally { tensor.dispose() }
  })
}
`
routes.set('/client.js', new Blob([client], { type: 'text/javascript' }))
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.host !== server.url.host) return new Response(null, { status: 403 })
  if (url.pathname === '/') return new Response('<!DOCTYPE html><link rel="icon" href="data:,"><script type="module" src="/client.js"></script>', {
    headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; img-src data:; connect-src 'self'" },
  })
  const body = routes.get(url.pathname)
  return body ? new Response(body) : new Response(null, { status: 404 })
} })
try {
  const { cdp, close } = await launch({ commandTimeoutMs: 180000, shared: false })
  try {
    assert(await navigate(cdp, server.url.href))
    await waitFor(() => cdp.evaluate('typeof replay === "function"'), 30000)
    const preprocessing = herdDigest(JSON.stringify({ runtime, client, scan }))
    const merge = herdDigest(scan)
    const rows = [['cattle-predictions-v1', 'benchmark', inputs.length, runtime['yolox_s.onnx'], preprocessing, merge, 100000].join(',')]
    const frames = []
    for (const [file, photoSha256, pixelSha256] of inputs) {
      const result = await cdp.evaluate<Awaited<ReturnType<typeof scanHerdPixels>>>(`replay('/${file}', '${pixelSha256}')`)
      assert(result && result.thresholdMillionths === 100000)
      frames.push({ photoSha256, pixelSha256, ...result })
      if (!result.proposals) break
      rows.push(['complete', 'derval', 'dji-202308091442-012', photoSha256, result.width, result.height, result.proposals.length].join(','))
      for (const candidate of result.proposals) rows.push(candidate.box.join(','))
    }
    const complete = frames.length === inputs.length && frames.every(frame => frame.unknownPixels === 0)
    assert.deepEqual(cdp.errors, [])
    console.log(JSON.stringify({ runtime, preprocessing, merge, frames, predictionsCsv: complete ? rows.join('\n') + '\n' : null }))
    if (!complete) process.exitCode = 2
  }
  finally { await close() }
}
finally { server.stop(true) }

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { buildFarmPages } from './build-farm-workspace'
import { farmAsset, farmIcon } from '../resources/functions/drone/agriculture/workspace'

// Keep the same stx page and runtime on USB media and on the loopback server.
export function exportFarmDemo() {
  const files = buildFarmPages(['demo'])
  const inline = new HTMLRewriter().on('link[href],script[src]', {
    element(node) {
      const attribute = node.tagName === 'script' ? 'src' : 'href'
      const path = node.getAttribute(attribute)!
      assert(path === farmIcon || farmAsset.test(path))
      const mime = path === farmIcon ? 'image/svg+xml' : path.endsWith('.css') ? 'text/css' : 'text/javascript'
      node.setAttribute(attribute, 'data:' + mime + ';base64,' + Buffer.from(files[path]!).toString('base64'))
    },
  })
  return inline.transform(files['/demo']!)
}

if (import.meta.main) {
  const target = process.argv[2]
  assert(target?.endsWith('.html') && process.argv.length === 3, 'Supply a new .html file')
  writeFileSync(target!, exportFarmDemo(), { flag: 'wx', mode: 0o600 })
}

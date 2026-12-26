import { gunzipSync } from 'node:zlib'
import { parseStrictJson } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'

export const participantPages = ['mapping', 'agriculture', 'moisture', 'harvest', 'irrigation', 'soil', 'ground', 'scouting', 'herd', 'application'] as const
export const farmPages = [...participantPages, 'trial', 'demo'] as const
export const farmIcon = '/images/logos/favicon.svg'
export const farmAsset = /^\/_stx\/(?:css\.[a-f0-9]+\.css|(?:router|runtime)\.[a-f0-9]+\.js)$/

// Serve an immutable snapshot only. Never resolve request paths on the host.
export function serveFarmWorkspace(compressed: string, role: 'participant' | 'observer' | 'demo' | 'participant-only' = 'participant') {
  if (typeof compressed !== 'string' || !compressed.length || compressed.length > 12 * 1024 * 1024)
    throw new Error('Invalid farm workspace bundle')
  const data = gunzipSync(Buffer.from(compressed, 'base64'), { maxOutputLength: 8 * 1024 * 1024 })
  const parsed = parseStrictJson(data.toString('utf8'))
  if (!isPlainRecord(parsed)) throw new Error('Invalid farm workspace bundle')
  const files = new Map<string, string>(Object.entries(parsed) as [string, string][])
  const participantOnly = role === 'participant-only'
  const pages = new Set(['/', ...(participantOnly ? participantPages : farmPages).map(p => '/' + p)])
  for (const path of [...pages, farmIcon]) if (!files.has(path)) throw new Error('Incomplete farm workspace')
  for (const [path, body] of files) {
    if (typeof body !== 'string' || !body || (!pages.has(path) && path !== farmIcon && !farmAsset.test(path)))
      throw new Error('Unexpected farm asset')
  }

  // An observer session has a different origin and never serves participant screens.
  const entry = role === 'demo' ? '/demo' : role === 'observer' ? '/trial' : '/'
  const allowed = new Set(entry !== '/' ? [entry] : ['/', ...participantPages.map(page => '/' + page)])
  const active = new Map<string, string>([[farmIcon, files.get(farmIcon)!]])
  for (const path of allowed) {
    const html = files.get(path)!
    active.set(path, html)
    for (const [, asset] of html.matchAll(/(?:href|src)="(\/_stx\/[^"]+)"/g)) {
      if (!asset || !farmAsset.test(asset) || !files.has(asset)) throw new Error('Missing farm asset')
      active.set(asset, files.get(asset)!)
    }
  }
  if (participantOnly && active.size !== files.size) throw new Error('Unused participant asset')
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, development: false, maxRequestBodySize: 1024,
    fetch(request, instance) {
      const url = new URL(request.url)
      const host = '127.0.0.1:' + instance.port
      const origin = request.headers.get('origin')
      if (request.headers.get('host') !== host || (origin && origin !== 'http://' + host))
        return new Response(null, { status: 403 })
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
      const body = active.get(url.pathname)
      if (!body || url.search) return new Response(null, { status: 404 })
      const mime = pages.has(url.pathname) ? 'text/html' : url.pathname === farmIcon ? 'image/svg+xml'
        : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript'
      return new Response(request.method === 'HEAD' ? null : body, { headers: {
        'Content-Type': mime + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob:",
      } })
    },
  })
  return { url: 'http://127.0.0.1:' + server.port + entry, stop: () => server.stop(true) }
}

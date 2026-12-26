import { parseJsonSafe } from '../shared/browser-files'
import { blindDraw } from './blind-draw'
import { invalid, scoutingByteLimit } from './scouting-input'

// The offline browser and native commands hash these exact strings with
// Web Crypto and node:crypto respectively. Never hash a completed return here.
export function worksheetContent(surveySha256: string, samples: string[], draw?: string) {
  const ids = [...samples].sort()
  const csv = [`checks-v1,${surveySha256}`, 'sample,reference', ...ids.map(id => id + ',unchecked'), ''].join('\n')
  if (csv.length > scoutingByteLimit) invalid()
  const base = { version: 1, kind: 'scouting-worksheet', samples: ids.length, surveySha256 }
  if (draw === undefined) return { csv, base }
  if (typeof draw !== 'string' || !/^[1-9]\d{0,9},[1-9]\d{0,4}$/.test(draw)) invalid()
  const [walkNumber, size] = draw.split(',') as [string, string]
  const order = blindDraw(ids.map(sample => ({ sample })), walkNumber, size) ?? invalid()
  const selection = JSON.stringify([surveySha256, walkNumber, order.map(i => ids[i])])
  return { csv, base, selection, draw: { version: 1, walkNumber, size: order.length } }
}

export function worksheetReceipt(content: ReturnType<typeof worksheetContent>, worksheetSha256: string, planSha256?: string) {
  const receipt = { ...content.base, worksheetSha256 }
  if (!content.draw) return receipt
  if (!planSha256) invalid()
  return { ...receipt, draw: { ...content.draw, planSha256 } }
}

export function savedSelection(surveySha256: string, samples: string[], plan: string) {
  if (typeof plan !== 'string' || plan.length > 1024) invalid()
  const parsed = parseJsonSafe(plan, invalid) as { draw?: { walkNumber?: unknown, size?: unknown } } | null
  const { walkNumber, size } = parsed?.draw ?? invalid()
  if (typeof walkNumber !== 'string' || !Number.isSafeInteger(size)) invalid()
  const content = worksheetContent(surveySha256, samples, walkNumber + ',' + size)
  if (!content.selection) invalid()
  return { ...content, selection: content.selection }
}

export function matchPlan(plan: string, receipt: ReturnType<typeof worksheetReceipt>) {
  if (!('draw' in receipt) || plan.replace(/\r?\n$/, '') !== JSON.stringify(receipt)) invalid()
  return receipt.draw
}

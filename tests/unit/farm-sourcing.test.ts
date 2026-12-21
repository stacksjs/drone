import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { compareFarmListings, farmListing, farmParts } from '../../resources/functions/drone/agriculture/farm-sourcing'

const ledger = readFileSync('examples/farming-x500-costs.csv', 'utf8')
const arf = { id: 41459695583315, sku: '06AF03', barcode: '30125', title: 'Almost-Ready-to-Fly (ARF) Kit', price: 37999, available: true }
const frame = { id: 41459716063315, sku: '06AF02', barcode: '30120', title: 'Frame Kit Only', price: 15399, available: true }
const product = { handle: 'holybro-x500-v2-kits', variants: [frame, arf] }

test('only price the exact propulsion kit in USD, never the cheaper bare frame', () => {
  expect(farmListing('arf', 'USD', product)).toMatchObject({ cents: 37999, available: true })
  for (const change of [{ sku: frame.sku }, { barcode: frame.barcode }, { title: frame.title }, { price: 0 },
    { price: '37999' }, { price: 99.5 }, { available: 'false' }]) {
    expect(() => farmListing('arf', 'USD', { ...product, variants: [frame, { ...arf, ...change }] })).toThrow()
  }
  for (const variants of [[frame], [arf, arf], []])
    expect(() => farmListing('arf', 'USD', { ...product, variants })).toThrow()
  expect(() => farmListing('arf', 'EUR', product)).toThrow()
  expect(() => farmListing('arf', 'USD', { ...product, handle: 'other' })).toThrow()
})

function offers() {
  const cents = {
    kit433: 60900, kit915: 60900, dealer433: 84900, dealer915: 84900, arf: 37999, directArf: 32900,
    aluminum: 22799, mini: 19799, plastic: 24099, pm02: 1999, gps: 4399, localGps: 5899,
    radio433: 5899, radio915: 5899, local433: 6999, local915: 6999,
  }
  return new Map((Object.keys(cents) as (keyof typeof farmParts)[]).map(key => {
    const spec = farmParts[key]
    const available = !['kit433', 'kit915', 'directArf'].includes(key)
    return [key, farmListing(key, 'USD', { handle: spec.handle, variants: [{ ...spec, price: cents[key], available }] })]
  }))
}

test('reproduce the four-farm budget with one power module and independent radio stock', () => {
  const inputs = offers()
  inputs.get('radio915')!.available = false
  const { options, seasonalMaxEachCents } = compareFarmListings(inputs, ledger)
  const pick = (name: string, band = 433) => options.find(o => o.band === band && o.name === name)!
  expect(seasonalMaxEachCents).toBe(147200)
  expect(pick('direct-kit')).toMatchObject({ coreCents: 60900, estimate: null, unavailable: ['kit433'] })
  expect(pick('split-aluminum').estimate).toEqual({ firstCents: 126435, repeatCents: 143435, firstSeasonMarginCents: -106635, marginCents: 3765 })
  expect(pick('split-plastic').estimate?.marginCents).toBe(466)
  expect(pick('split-mini').coreCents).toBe(68096)
  expect(pick('dealer-x500').estimate?.marginCents).toBe(-10039)
  expect(pick('split-aluminum', 915)).toMatchObject({ estimate: null, unavailable: ['radio915'] })
  expect(pick('single-plastic', 915).estimate?.marginCents).toBe(-2134)
})

test('a price rise can erase the advantage, and missing prices must never count as zero', () => {
  const inputs = offers()
  inputs.get('arf')!.cents += 3766
  expect(compareFarmListings(inputs, ledger).options.find(o => o.name === 'split-aluminum')?.estimate?.marginCents).toBe(-1)
  expect(() => compareFarmListings(inputs, ledger.replace('USD', 'EUR'))).toThrow()
  inputs.delete('pm02')
  expect(() => compareFarmListings(inputs, ledger)).toThrow()
})

import { expect, test } from 'bun:test'
import { partnerBrowserBudget, partnerBrowserTimeoutMs } from '../../scripts/partner-browser-budget'

test('the combined walkthrough may cross two minutes while every interaction keeps its own deadline', () => {
  let now = 8000
  const timing = partnerBrowserBudget(() => now)
  expect(timing.remaining(5000)).toBe(5000)
  now += 83000
  expect(timing.remaining(12000)).toBe(7000)
  timing.startMobile()
  now += 45000
  expect(timing.remaining(3000)).toBe(3000)
  expect(() => timing.startMobile()).toThrow('already started')
  now += 44999
  expect(timing.remaining(3000)).toBe(1)
  now++
  expect(() => timing.remaining()).toThrow('mobile budget')
  expect(partnerBrowserTimeoutMs).toBe(190000)
})

test('unused time never transfers between viewports and an expired desktop cannot start mobile', () => {
  let now = 0
  const late = partnerBrowserBudget(() => now)
  const early = partnerBrowserBudget(() => now)
  now = 100
  early.startMobile()
  now = 90000
  expect(() => late.startMobile()).toThrow('desktop budget')
  expect(early.remaining()).toBe(100)
  now += 100
  expect(() => early.remaining()).toThrow('mobile budget')
})

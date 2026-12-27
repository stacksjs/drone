import { describe, expect, it } from 'bun:test'
import { chapters, depthReplay, fenceWalk, harvestReveal, pestVisits, shortWalk, spreadingLoss } from '../../resources/functions/drone/agriculture/demo'
import { invalidCostChapter, resolveDemoChapter, type DemoChapterInput, type DemoChapterView } from '../../resources/functions/drone/agriculture/demo-tour-view'

function baseInput(overrides: Partial<DemoChapterInput> = {}): DemoChapterInput {
  return {
    index: 0,
    costScene: false,
    comparison: undefined,
    onWalk: false,
    walkStep: 0,
    pestScene: false,
    spreading: false,
    later: false,
    showingEdges: false,
    edgeFrame: { legend: 'edge-legend', title: 'Edge Frame' },
    showingMap: false,
    mapFrame: { legend: 'map-legend', title: 'Map Frame' },
    harvestScene: false,
    showingDepths: false,
    fenceScene: false,
    walking: false,
    gapIndex: 0,
    ...overrides,
  }
}

describe('agriculture/demo-tour-view resolveDemoChapter (W9-14.10)', () => {
  it('returns comparison or invalidCostChapter when costScene is active', () => {
    expect(resolveDemoChapter(baseInput({ costScene: true, comparison: undefined }))).toBe(invalidCostChapter)
    const customComparison: DemoChapterView = { ...invalidCostChapter, title: 'Custom comparison' }
    expect(resolveDemoChapter(baseInput({ costScene: true, comparison: customComparison }))).toBe(customComparison)
  })

  it('returns shortWalk step when onWalk is active', () => {
    expect(resolveDemoChapter(baseInput({ onWalk: true, walkStep: 0 }))).toBe(shortWalk[0]!)
    const lastWalk = shortWalk.length - 1
    expect(resolveDemoChapter(baseInput({ onWalk: true, walkStep: lastWalk }))).toBe(shortWalk[lastWalk]!)
  })

  it('returns pestVisits or spreadingLoss earlier/later frames when pestScene is active', () => {
    expect(resolveDemoChapter(baseInput({ pestScene: true, spreading: false, later: false }))).toBe(pestVisits[0]!)
    expect(resolveDemoChapter(baseInput({ pestScene: true, spreading: false, later: true }))).toBe(pestVisits[1]!)
    expect(resolveDemoChapter(baseInput({ pestScene: true, spreading: true, later: false }))).toBe(spreadingLoss[0]!)
    expect(resolveDemoChapter(baseInput({ pestScene: true, spreading: true, later: true }))).toBe(spreadingLoss[1]!)
  })

  it('returns edgeFrame when showingEdges is active and mapFrame when showingMap is active', () => {
    const edge = { legend: 'edges', title: 'Edges' }
    const map = { legend: 'map', title: 'Map' }
    expect(resolveDemoChapter(baseInput({ showingEdges: true, edgeFrame: edge }))).toBe(edge as DemoChapterView)
    expect(resolveDemoChapter(baseInput({ showingMap: true, mapFrame: map }))).toBe(map as DemoChapterView)
    // Priority: showingEdges takes precedence over showingMap
    expect(resolveDemoChapter(baseInput({ showingEdges: true, showingMap: true, edgeFrame: edge, mapFrame: map }))).toBe(edge as DemoChapterView)
  })

  it('returns harvestReveal only when both harvestScene and later are true', () => {
    expect(resolveDemoChapter(baseInput({ harvestScene: true, later: true }))).toBe(harvestReveal)
    expect(resolveDemoChapter(baseInput({ harvestScene: true, later: false, index: 2 }))).toBe(chapters[2]!)
  })

  it('returns depthReplay earlier/later frames when showingDepths is active', () => {
    expect(resolveDemoChapter(baseInput({ showingDepths: true, later: false }))).toBe(depthReplay[0]!)
    expect(resolveDemoChapter(baseInput({ showingDepths: true, later: true }))).toBe(depthReplay[1]!)
  })

  it('returns fenceWalk gap frame when fenceScene and walking are both true', () => {
    expect(resolveDemoChapter(baseInput({ fenceScene: true, walking: true, gapIndex: 0 }))).toBe(fenceWalk[0]!)
    const lastGap = fenceWalk.length - 1
    expect(resolveDemoChapter(baseInput({ fenceScene: true, walking: true, gapIndex: lastGap }))).toBe(fenceWalk[lastGap]!)
    expect(resolveDemoChapter(baseInput({ fenceScene: true, walking: false, index: 1 }))).toBe(chapters[1]!)
  })

  it('falls back to chapters[index] across valid chapter boundaries', () => {
    expect(resolveDemoChapter(baseInput({ index: 0 }))).toBe(chapters[0]!)
    const lastChapter = chapters.length - 1
    expect(resolveDemoChapter(baseInput({ index: lastChapter }))).toBe(chapters[lastChapter]!)
  })
})

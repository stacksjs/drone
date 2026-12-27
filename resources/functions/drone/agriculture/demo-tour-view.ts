import { chapters, depthReplay, fenceWalk, harvestReveal, pestVisits, shortWalk, spreadingLoss } from './demo'

export type DemoChapterView = Omit<typeof chapters[number], 'index'>

export interface DemoChapterInput {
  index: number
  costScene: boolean
  comparison: DemoChapterView | undefined
  onWalk: boolean
  walkStep: number
  pestScene: boolean
  spreading: boolean
  later: boolean
  showingEdges: boolean
  edgeFrame: { legend: string, title?: string, tab?: string, metric?: string, detail?: string, action?: string, tiles?: unknown[] }
  showingMap: boolean
  mapFrame: { legend: string, title?: string, tab?: string, metric?: string, detail?: string, action?: string, tiles?: unknown[] }
  harvestScene: boolean
  showingDepths: boolean
  fenceScene: boolean
  walking: boolean
  gapIndex: number
}

export const invalidCostChapter: DemoChapterView = {
  tab: 'Costs',
  title: 'Does ownership pay off?',
  metric: 'Check your prices',
  tiles: [] as typeof chapters[number]['tiles'],
  detail: 'Enter USD from 0 to 99999.99 with up to two decimals. The aircraft price must be positive.',
  action: 'Enter all three prices to compare the same work.',
  legend: 'Waiting for valid prices',
}

export function resolveDemoChapter(input: DemoChapterInput): DemoChapterView {
  if (input.costScene) return input.comparison ?? invalidCostChapter
  if (input.onWalk) return shortWalk[input.walkStep]!
  if (input.pestScene) return (input.spreading ? spreadingLoss : pestVisits)[input.later ? 1 : 0]!
  if (input.showingEdges) return input.edgeFrame as DemoChapterView
  if (input.showingMap) return input.mapFrame as DemoChapterView
  if (input.harvestScene && input.later) return harvestReveal
  if (input.showingDepths) return depthReplay[input.later ? 1 : 0]!
  if (input.fenceScene && input.walking) return fenceWalk[input.gapIndex]!
  return chapters[input.index]!
}

/** Shared in-tab state bus connecting FarmDemo and its decomposed STX subcomponents. */

export type FarmDemoPanel = 'tour' | 'maize' | 'alignment' | 'flights' | 'water' | 'debrief'

export interface FarmDemoBusState {
  panel: FarmDemoPanel
  lastTrigger: FarmDemoPanel
  costScene: boolean
  detailMm: number
  resetCounter: number
  pauseCounter: number
  debriefAnswers: number[]
  revisitRequest: { index: number, nonce: number } | null
}

type Listener = (state: FarmDemoBusState) => void

interface BusStore {
  state: FarmDemoBusState
  listeners: Set<Listener>
}

const busSymbol = Symbol.for('stacks.drone.farmDemoBus.v1')

function initialBusState(): FarmDemoBusState {
  return {
    panel: 'tour',
    lastTrigger: 'tour',
    costScene: false,
    detailMm: 25,
    resetCounter: 0,
    pauseCounter: 0,
    debriefAnswers: [],
    revisitRequest: null,
  }
}

function getStore(): BusStore {
  const host = globalThis as Record<symbol, BusStore | undefined>
  let store = host[busSymbol]
  if (!store) {
    store = {
      state: initialBusState(),
      listeners: new Set(),
    }
    host[busSymbol] = store
  }
  return store
}

function publish(patch: Partial<FarmDemoBusState>): void {
  const store = getStore()
  store.state = { ...store.state, ...patch }
  for (const listener of store.listeners) listener(store.state)
}

export function getFarmDemoBus(): FarmDemoBusState {
  return getStore().state
}

export function subscribeFarmDemoBus(listener: Listener): () => void {
  const store = getStore()
  store.listeners.add(listener)
  return () => { store.listeners.delete(listener) }
}

export function openFarmDemoPanel(panel: FarmDemoPanel): void {
  const current = getStore().state
  publish({
    panel,
    lastTrigger: panel === 'tour' ? current.lastTrigger : panel,
  })
}

export function closeFarmDemoPanel(): void {
  publish({ panel: 'tour' })
}

export function setFarmDemoCostScene(costScene: boolean): void {
  if (getStore().state.costScene !== costScene) publish({ costScene })
}

export function setFarmDemoDetailMm(detailMm: number): void {
  if (getStore().state.detailMm !== detailMm) publish({ detailMm })
}

export function triggerFarmDemoReset(): void {
  publish({ detailMm: 25, resetCounter: getStore().state.resetCounter + 1 })
}

export function requestFarmDemoPause(): void {
  publish({ pauseCounter: getStore().state.pauseCounter + 1 })
}

export function setFarmDemoDebriefAnswers(debriefAnswers: number[]): void {
  publish({ debriefAnswers })
}

export function requestFarmDemoRevisit(index: number): void {
  const prev = getStore().state.revisitRequest?.nonce ?? 0
  publish({ revisitRequest: { index, nonce: prev + 1 } })
}

export function resetFarmDemoBus(): void {
  const store = getStore()
  store.state = initialBusState()
}

import { openIncidentWorkspace } from './client'

/** Shared in-tab workspace model connecting IncidentWorkspace and its decomposed STX panels. */
export type IncidentWorkspaceModel = ReturnType<typeof openIncidentWorkspace>

const busSymbol = Symbol.for('stacks.drone.incidentWorkspaceBus.v1')

export function getIncidentWorkspaceModel(): IncidentWorkspaceModel {
  const host = globalThis as Record<symbol, IncidentWorkspaceModel | undefined>
  let model = host[busSymbol]
  if (!model) {
    model = openIncidentWorkspace()
    host[busSymbol] = model
  }
  return model
}

export function resetIncidentWorkspaceModel(): void {
  const host = globalThis as Record<symbol, IncidentWorkspaceModel | undefined>
  const model = host[busSymbol]
  if (model) {
    model.close()
    delete host[busSymbol]
  }
}

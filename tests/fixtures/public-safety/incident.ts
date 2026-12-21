import type { IncidentSimulationInput } from '../../../resources/functions/drone/public-safety/incident-simulation'
import type { SearchResource } from '../../../resources/functions/drone/public-safety/search-allocation'
import { simulateIncidentSearch } from '../../../resources/functions/drone/public-safety/incident-simulation'

const square = (n: number, e: number, size: number): [number, number][] => [[n, e], [n + size, e], [n + size, e + size], [n, e + size]]
const drone = (id: string, modality: 'visible' | 'thermal', enduranceS = 900): SearchResource => ({ id, modality, sweepWidthM: 30, speedMps: 8, enduranceS, baseM: [-50, -50] })

/** Two teams, one visible and one thermal quadcopter each side, over four sectors of a lost-person search. */
export function incidentScenario(overrides: Partial<IncidentSimulationInput> = {}): IncidentSimulationInput {
  return {
    incidentId: 'incident-1',
    coordinatorId: 'coordinator',
    sectors: [
      { id: 'river-bank', polygon: square(0, 0, 400), poa: 0.35, condition: { visible: 1, thermal: 1 } },
      { id: 'forest', polygon: square(0, 400, 400), poa: 0.3, condition: { visible: 0.2, thermal: 0.6 } },
      { id: 'meadow', polygon: square(400, 0, 400), poa: 0.15, condition: { visible: 1, thermal: 1 } },
      { id: 'ridge', polygon: square(400, 400, 400), poa: 0.1, condition: { visible: 0.7, thermal: 0.9 } },
    ],
    teams: [
      { id: 'team-north', resources: [drone('north-visible', 'visible'), drone('north-thermal', 'thermal')] },
      { id: 'team-south', resources: [drone('south-visible', 'visible'), drone('south-thermal', 'thermal')] },
    ],
    subjectSectorId: 'forest',
    sortieMs: 1200000,
    contactTimeoutMs: 1500000,
    maxSorties: 10,
    falseAlarmPerReport: 0,
    seed: 1,
    disruptions: [],
    ...overrides,
  }
}

if (import.meta.main) {
  const show = (label: string, input: IncidentSimulationInput) => {
    const r = simulateIncidentSearch(input)
    console.log(`\n${label}: ${r.outcome}${r.foundAtSortie === null ? '' : ` at sortie ${r.foundAtSortie}`}, POS ${r.pos.toFixed(3)}`)
    for (const row of r.rows) {
      const f = row.flights.map(x => `${x.teamId}>${x.sectorId}[${x.modalities.join('+')}] c=${x.coverage.toFixed(2)}${x.reported ? '' : ' unreported'}`).join('; ')
      const h = row.held.map(x => `${x.sectorId}:${x.reason}`).join(',')
      const rf = row.refused.map(x => `${x.eventId}:${x.reason}`).join(',')
      console.log(`  ${row.sortie} pos=${row.pos.toFixed(3)} row=${row.rowPoa.toFixed(3)} | ${f}${h ? ` | held ${h}` : ''}${rf ? ` | refused ${rf}` : ''}${row.displaced.length ? ` | displaced ${row.displaced.join(',')}` : ''}`)
    }
    for (const a of r.annotations) console.log(`  annotation sortie ${a.sortie} ${a.sectorId} ${a.teamId} ${a.modalities.join('+')} ${a.state} (${a.truth})`)
  }
  show('nominal', incidentScenario())
  show('north loses contact at 1, revoked at 3, restored at 4', incidentScenario({ subjectSectorId: null, maxSorties: 6, disruptions: [{ kind: 'contact-loss', teamId: 'team-north', atSortie: 1 }, { kind: 'revoke', sectorId: 'river-bank', atSortie: 3 }, { kind: 'contact-restored', teamId: 'team-north', atSortie: 4 }] }))
  show('north loses contact, never revoked', incidentScenario({ subjectSectorId: null, maxSorties: 5, disruptions: [{ kind: 'contact-loss', teamId: 'team-north', atSortie: 1 }] }))
  show('north thermal endurance halves at 1', incidentScenario({ subjectSectorId: null, maxSorties: 3, disruptions: [{ kind: 'endurance', resourceId: 'north-thermal', enduranceS: 450, atSortie: 1 }] }))
  show('ridge leaves the incident boundary at 1', incidentScenario({ subjectSectorId: null, maxSorties: 3, disruptions: [{ kind: 'boundary', closeSectorIds: ['ridge'], atSortie: 1 }] }))
  show('false alarms', incidentScenario({ subjectSectorId: null, falseAlarmPerReport: 0.3, maxSorties: 4 }))
}

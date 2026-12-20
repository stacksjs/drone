import { runTerrainCampaign, terrainCampaignScenarios } from '../resources/functions/drone/navigation/terrain-campaign'
const evidence = {
  version: 1,
  kind: 'owned-terrain-campaign-simulation',
  terrainContact: 'not-modeled-clearance-evaluated-from-truth',
  physicalFlightEnabled: false,
  runs: terrainCampaignScenarios.map(scenario => {
    const result = runTerrainCampaign({ scenario })
    return { scenario, description: result.description, seconds: result.seconds, completed: result.completed, legs: result.legs, final: result.final, ...result.metrics, transitions: result.transitions }
  }),
}
await Bun.write(new URL('../docs/terrain-campaign-evidence.json', import.meta.url), `${JSON.stringify(evidence, null, 2)}\n`)

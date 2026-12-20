import { followCampaignScenarios, runFollowCampaign } from '../resources/functions/drone/navigation/follow-campaign'
const runs = [...followCampaignScenarios.map(scenario => ({ scenario, identityGuard: true })), { scenario: 'crossing' as const, identityGuard: false }]
const evidence = {
  version: 1,
  kind: 'owned-follow-campaign-simulation',
  trackerModel: 'declared-latency-noise-occlusion-and-identity-swap',
  physicalFlightEnabled: false,
  runs: runs.map(({ scenario, identityGuard }) => {
    const result = runFollowCampaign({ scenario, identityGuard })
    return { scenario, identityGuard, seconds: result.seconds, seed: result.seed, tracker: result.tracker, ...result.metrics, transitions: result.transitions }
  }),
}
await Bun.write(new URL('../docs/follow-campaign-evidence.json', import.meta.url), `${JSON.stringify(evidence, null, 2)}\n`)

import type { BunPressOptions } from '@stacksjs/bunpress'
import { env } from '@stacksjs/env'

/** Documentation for the owned autonomy library, served by native BunPress. */

// APP_URL is often a bare host, which is not a URL on its own.
const appUrl = String(env.APP_URL || '').replace(/\/+$/, '')
const siteUrl = appUrl && !/^https?:\/\//.test(appUrl) ? `https://${appUrl}` : appUrl

const config: BunPressOptions = {
  verbose: false,
  docsDir: './docs',
  basePath: '/docs',
  outDir: './dist/docs',
  head: [['link', { rel: 'icon', href: '/docs/favicon.svg', type: 'image/svg+xml' }]],

  nav: [
    { text: 'Guide', link: '/' },
    { text: 'Runtime', link: '/runtime' },
    { text: 'Workflows', link: '/vehicles' },
    { text: 'Roadmap', link: '/roadmap/README' },
    { text: 'GitHub', link: 'https://github.com/stacksjs/drone' },
  ],

  themeConfig: {
    editLink: { pattern: 'https://github.com/stacksjs/drone/edit/main/docs/:path' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/stacksjs/drone' }],
  },

  markdown: {
    title: `${env.APP_NAME || 'Drone'} Documentation`,
    meta: {
      description: 'Owned vehicle autonomy in TypeScript: setup, runtime, simulation workflows, optional autopilot drivers and explicit validation boundaries.',
      author: env.APP_NAME || 'Drone',
    },
    syntaxHighlightTheme: 'github-dark',
    toc: {
      enabled: true,
      minDepth: 2,
      maxDepth: 3,
    },
    sidebar: {
      '/': [
        {
          text: 'Start here',
          collapsed: true,
          items: [
            { text: 'Introduction', link: '/' },
            { text: 'X500 + Pi 5 Quick Start', link: '/x500-quickstart' },
            { text: 'X500 US & EU Buying Guide', link: '/x500-buying-guide' },
            { text: 'Architecture and failure behavior', link: '/architecture' },
            { text: 'Hardware', link: '/hardware' },
            { text: 'Raspberry Pi setup', link: '/raspberry-pi' },
            { text: 'Library API', link: '/api' },
            { text: 'Validation evidence', link: '/validation' },
            { text: 'Browser qualification evidence', link: '/browser-qualification' },
            { text: 'BVLOS evidence', link: '/bvlos-evidence' },
            { text: 'Flight-development gates', link: '/flight-development' },
            { text: 'Dependency source releases', link: '/dependency-source-releases' },
          ],
        },
        {
          text: 'Owned runtime',
          collapsed: true,
          items: [
            { text: 'Owned runtime bench foundation', link: '/runtime' },
            { text: 'Runtime bench protocol v1', link: '/runtime-protocol' },
            { text: 'Sensor bench, calibration and replay', link: '/sensors' },
            { text: 'Owned estimator', link: '/estimation' },
            { text: 'Simulated owned multirotor controls', link: '/controls' },
            { text: 'Owned authority and failsafe supervisor', link: '/authority' },
            { text: 'Owned mission engine', link: '/missions' },
            { text: 'Owned range-backed navigation', link: '/navigation' },
            { text: 'Owned runtime diagnostics, journals and replay', link: '/diagnostics' },
            { text: 'Runtime trust and image staging', link: '/runtime-updates' },
          ],
        },
        {
          text: 'Vehicles',
          collapsed: true,
          items: [
            { text: 'Owned vehicle runtime', link: '/vehicles' },
            { text: 'Owned fixed-wing profile', link: '/vehicles-air' },
            { text: 'VTOL development', link: '/vehicles-vtol' },
            { text: 'Owned helicopter profile', link: '/vehicles-helicopter' },
            { text: 'Owned airship profile', link: '/vehicles-airship' },
            { text: 'Owned spacecraft profile', link: '/vehicles-spacecraft' },
            { text: 'Owned ground vehicle profile', link: '/vehicles-ground' },
            { text: 'Owned surface vessel profile', link: '/vehicles-surface' },
            { text: 'Owned subsea inspection profile', link: '/vehicles-subsea' },
          ],
        },
        {
          text: 'Camera and optional drivers',
          collapsed: true,
          items: [
            { text: 'Pi AI Camera tracking', link: '/camera-tracking' },
            { text: 'Calibrated selected-target localization', link: '/vision' },
            { text: 'Owned camera and payload adapters', link: '/payloads' },
            { text: 'Replaceable autopilot drivers', link: '/drivers' },
            { text: 'Acknowledged external-driver protocols', link: '/driver-protocols' },
            { text: 'Local ArduCopter SITL integration', link: '/sitl' },
            { text: 'Selected-vehicle antenna tracking', link: '/antenna' },
          ],
        },
        {
          text: 'Survey and domain workflows',
          collapsed: true,
          items: [
            { text: 'Aerial survey collection', link: '/mapping' },
            { text: 'Known-surface stockpile volumes', link: '/volumes' },
            { text: 'LAS point-grid processing', link: '/volumes-las' },
            { text: 'Owned asset inspection', link: '/inspection' },
            { text: 'Owned agriculture sensing', link: '/agriculture' },
            { text: 'Farm companion', link: '/farm-companion' },
            { text: 'Partner walkthrough', link: '/partner-walkthrough' },
            { text: 'X500 supplier request', link: '/x500-supplier-request' },
            { text: 'Open Farming integration', link: '/open-farming' },
            { text: 'Open Farming recordings', link: '/open-farming-recordings' },
            { text: 'Owned prescribed application', link: '/application' },
            { text: 'Synthetic airborne environmental sampling', link: '/environment' },
            { text: 'Simulated carried-load characterization', link: '/cargo-load' },
            { text: 'Modeled cargo delivery and custody', link: '/cargo-delivery' },
            { text: 'Modeled cargo station handling', link: '/cargo-station' },
            { text: 'Two-carrier modeled cargo handover', link: '/cargo-fleet' },
            { text: 'Two carriers on crossing routes', link: '/cargo-crossing' },
            { text: 'Simulated POI camera reframe', link: '/cinema' },
          ],
        },
        {
          text: 'Public safety',
          collapsed: true,
          items: [
            { text: 'Owned public-safety collection', link: '/public-safety' },
            { text: 'Authenticated incident access', link: '/public-safety-access' },
            { text: 'Incident source evidence, observations and review', link: '/public-safety-records' },
            { text: 'Private managed source datasets', link: '/public-safety-managed' },
            { text: 'Managed dataset resource qualification', link: '/public-safety-managed-budget' },
            { text: 'Incident retention enrollment and hold review', link: '/public-safety-retention' },
            { text: 'Accepted local purge', link: '/public-safety-purge' },
            { text: 'Incident coordination handover', link: '/public-safety-handover' },
            { text: 'Incident sector responsibility', link: '/public-safety-sectors' },
            { text: 'Authorized incident workspace', link: '/public-safety-workspace' },
            { text: 'Synthetic incident execution', link: '/public-safety-execution' },
          ],
        },
        {
          text: 'Patrol',
          collapsed: true,
          items: [
            { text: 'Retained patrol contact experiment', link: '/patrol-contact' },
            { text: 'Explicit partial-charge experiment', link: '/patrol-charge' },
            { text: 'Finite patrol recurrence and explicit review', link: '/patrol-recurrence' },
            { text: 'Finite patrol simulation command', link: '/patrol-cli' },
            { text: 'Patrol weather, dock and link faults', link: '/patrol-weather' },
            { text: 'Finite patrol recording and replay', link: '/patrol-recording' },
            { text: 'Authenticated patrol review ledger', link: '/patrol-review' },
          ],
        },
        {
          text: 'Roadmap and coverage',
          collapsed: true,
          items: [
            { text: 'Dependency roadmap', link: '/roadmap/README' },
            { text: 'Feature coverage', link: '/roadmap/feature-coverage' },
            { text: 'Behavior parity audit', link: '/parity' },
          ],
        },
        {
          text: 'Architecture decisions',
          collapsed: true,
          items: [
            { text: 'ADR 0001: Owned autonomy stack', link: '/adr/0001-owned-autonomy' },
            { text: 'ADR 0002: Native bench runtime', link: '/adr/0002-bench-runtime' },
            { text: 'ADR 0003: Typed sensor acquisition', link: '/adr/0003-sensor-bench' },
            { text: 'ADR 0004: Replayable owned estimator', link: '/adr/0004-owned-estimator' },
            { text: 'ADR 0005: Simulated multirotor controls', link: '/adr/0005-simulated-multirotor-controls' },
            { text: 'ADR 0006: Simulated authority and expiry', link: '/adr/0006-simulated-authority' },
            { text: 'ADR 0007: Shared driver transactions', link: '/adr/0007-driver-transactions' },
            { text: 'ADR 0008: Camera and payload adapters', link: '/adr/0008-camera-payload-adapters' },
            { text: 'ADR 0009: Runtime diagnostics and replay', link: '/adr/0009-runtime-diagnostics' },
            { text: 'ADR 0010: Owned missions and recovery', link: '/adr/0010-owned-missions' },
            { text: 'ADR 0011: Owned navigation', link: '/adr/0011-owned-navigation' },
            { text: 'ADR 0012: Shared vehicle runtime', link: '/adr/0012-shared-vehicle-runtime' },
            { text: 'ADR 0013: Differential ground profile', link: '/adr/0013-ground-profile' },
            { text: 'ADR 0014: Surface vessel profile', link: '/adr/0014-surface-profile' },
            { text: 'ADR 0015: Subsea ROV profile', link: '/adr/0015-subsea-profile' },
            { text: 'ADR 0016: Bounded antenna tracking', link: '/adr/0016-antenna-tracking' },
            { text: 'ADR 0017: Calibrated vision pairing', link: '/adr/0017-calibrated-vision' },
            { text: 'ADR 0018: Survey collection boundary', link: '/adr/0018-survey-collection' },
            { text: 'ADR 0019: Known-surface volumes', link: '/adr/0019-known-surface-volumes' },
            { text: 'ADR 0020: Asset inspection evidence', link: '/adr/0020-asset-inspection' },
            { text: 'ADR 0021: Agriculture sensing', link: '/adr/0021-agriculture-sensing' },
            { text: 'ADR 0022: Prescribed application', link: '/adr/0022-prescribed-application' },
            { text: 'ADR 0023: Public-safety collection', link: '/adr/0023-public-safety-collection' },
            { text: 'ADR 0024: Incident handover', link: '/adr/0024-incident-coordination-handover' },
            { text: 'ADR 0025: Authorized incident workspace', link: '/adr/0025-authorized-incident-workspace' },
            { text: 'ADR 0026: Owner-bound execution', link: '/adr/0026-owner-bound-incident-execution' },
            { text: 'ADR 0027: Retained patrol runtime', link: '/adr/0027-retained-patrol-runtime' },
            { text: 'ADR 0028: Runtime trust store', link: '/adr/0028-runtime-trust-store' },
            { text: 'ADR 0029: Host slot health', link: '/adr/0029-host-slot-health' },
            { text: 'ADR 0030: Host storage fault fixtures', link: '/adr/0030-host-storage-fault-fixtures' },
            { text: 'ADR 0031: Full host filesystem fixture', link: '/adr/0031-full-host-filesystem-fixture' },
            { text: 'ADR 0032: Runtime maintenance continuations', link: '/adr/0032-runtime-maintenance-continuations' },
            { text: 'ADR 0033: Inertial capture planning', link: '/adr/0033-fixture-inertial-capture-planning' },
            { text: 'ADR 0034: Modeled cargo custody', link: '/adr/0034-modeled-cargo-custody' },
            { text: 'ADR 0035: Shared-clock vehicle sessions', link: '/adr/0035-shared-clock-vehicle-sessions' },
            { text: 'ADR 0036: Point-load intake', link: '/adr/0036-point-load-intake' },
            { text: 'ADR 0037: Replacement update stores', link: '/adr/0037-replacement-update-stores' },
            { text: 'ADR 0038: Moved update stores', link: '/adr/0038-moved-update-stores' },
            { text: 'ADR 0039: Signed update time', link: '/adr/0039-signed-update-time' },
          ],
        },
      ],
    },
  },

  sitemap: {
    enabled: Boolean(siteUrl),
    baseUrl: siteUrl ? `${siteUrl}/docs` : '',
  },

  robots: {
    enabled: true,
  },
}

export default config

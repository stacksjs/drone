#!/usr/bin/env bun
import { cli } from '@stacksjs/cli'
import { printErrorAsyncSafe } from '@stacksjs/cli/output'
import pkg from '../package.json'

type DroneCli = ReturnType<typeof cli>
type CommandLoader = () => Promise<{ default: (app: DroneCli) => void }>

const commandLoaders: Record<string, CommandLoader> = {
  'drone:simulate': () => import('../app/Commands/Simulate'),
  'runtime:build': () => import('../app/Commands/RuntimeBuild'),
  'runtime:bench': () => import('../app/Commands/RuntimeBench'),
  'runtime:inspect': () => import('../app/Commands/RuntimeInspect'),
  'sensors:replay': () => import('../app/Commands/SensorsReplay'),
  'sensors:inspect': () => import('../app/Commands/SensorsInspect'),
  'estimator:replay': () => import('../app/Commands/EstimatorReplay'),
  'drivers:bench': () => import('../app/Commands/DriversBench'),
  'drivers:signing': () => import('../app/Commands/DriversSigning'),
  'openfarming:connect': () => import('../app/Commands/OpenFarmingConnect'),
  'openfarming:record': () => import('../app/Commands/OpenFarmingRecord'),
  'openfarming:send': () => import('../app/Commands/OpenFarmingSend'),
  'telemetry:receive': () => import('../app/Commands/TelemetryReceive'),
  'telemetry:inspect-current': () => import('../app/Commands/TelemetryInspectCurrent'),
  'telemetry:inspect-compass': () => import('../app/Commands/TelemetryInspectCompass'),
  'telemetry:inspect-imu': () => import('../app/Commands/TelemetryInspectImu'),
  'telemetry:inspect-position': () => import('../app/Commands/TelemetryInspectPosition'),
  'telemetry:inspect-px4': () => import('../app/Commands/TelemetryInspectPx4'),
  'x500:setup': () => import('../app/Commands/X500Setup'),
  'x500:doctor': () => import('../app/Commands/X500Doctor'),
  'x500:watch': () => import('../app/Commands/X500Watch'),
  'x500:check': () => import('../app/Commands/X500Check'),
  'x500:budget': () => import('../app/Commands/X500Budget'),
  'x500:bench': () => import('../app/Commands/X500Bench'),
  'x500:camera-test': () => import('../app/Commands/X500CameraTest'),
  'authority:simulate': () => import('../app/Commands/AuthoritySimulate'),
  'controls:simulate': () => import('../app/Commands/ControlsSimulate'),
  'controls:sweep': () => import('../app/Commands/ControlsSweep'),
  'controls:tune': () => import('../app/Commands/ControlsTune'),
  'cargo:load-bench': () => import('../app/Commands/CargoLoadBench'),
  'cargo:deliver': () => import('../app/Commands/CargoDeliver'),
  'cargo:mission': () => import('../app/Commands/CargoMission'),
  'cargo:fleet': () => import('../app/Commands/CargoFleet'),
  'cargo:fleet-checkpoint': () => import('../app/Commands/CargoFleetCheckpoint'),
  'cargo:fleet-control': () => import('../app/Commands/CargoFleetControl'),
  'cargo:fleet-restore': () => import('../app/Commands/CargoFleetRestore'),
  'cargo:crossing': () => import('../app/Commands/CargoCrossing'),
  'payloads:inspect-mass': () => import('../app/Commands/PayloadsInspectMass'),
  'payloads:bench': () => import('../app/Commands/PayloadsBench'),
  'payloads:capture': () => import('../app/Commands/PayloadsCapture'),
  'diagnostics:record': () => import('../app/Commands/DiagnosticsRecord'),
  'diagnostics:replay': () => import('../app/Commands/DiagnosticsReplay'),
  'diagnostics:inspect': () => import('../app/Commands/DiagnosticsInspect'),
  'diagnostics:export': () => import('../app/Commands/DiagnosticsExport'),
  'commissioning:plan': () => import('../app/Commands/CommissioningPlan'),
  'commissioning:review': () => import('../app/Commands/CommissioningReview'),
  'updates:stage': () => import('../app/Commands/UpdatesStage'),
  'updates:inspect': () => import('../app/Commands/UpdatesInspect'),
  'updates:enroll': () => import('../app/Commands/UpdatesEnroll'),
  'updates:trust': () => import('../app/Commands/UpdatesTrust'),
  'updates:store-init': () => import('../app/Commands/UpdatesStoreInit'),
  'updates:store': () => import('../app/Commands/UpdatesStore'),
  'updates:refresh': () => import('../app/Commands/UpdatesRefresh'),
  'updates:recover': () => import('../app/Commands/UpdatesRecover'),
  'updates:maintain': () => import('../app/Commands/UpdatesMaintain'),
  'updates:move': () => import('../app/Commands/UpdatesMove'),
  'updates:replace': () => import('../app/Commands/UpdatesReplace'),
  'updates:time-key': () => import('../app/Commands/UpdatesTimeKey'),
  'updates:time-sign': () => import('../app/Commands/UpdatesTimeSign'),
  'updates:prepare': () => import('../app/Commands/UpdatesPrepare'),
  'updates:reserve': () => import('../app/Commands/UpdatesReserve'),
  'updates:candidates': () => import('../app/Commands/UpdatesCandidates'),
  'updates:retire': () => import('../app/Commands/UpdatesRetire'),
  'updates:trial': () => import('../app/Commands/UpdatesTrial'),
  'updates:rollback': () => import('../app/Commands/UpdatesRollback'),
  'updates:slots': () => import('../app/Commands/UpdatesSlots'),
  'updates:abandon': () => import('../app/Commands/UpdatesAbandon'),
  'missions:simulate': () => import('../app/Commands/MissionsSimulate'),
  'missions:validate': () => import('../app/Commands/MissionsValidate'),
  'missions:replay': () => import('../app/Commands/MissionsReplay'),
  'missions:checkpoint': () => import('../app/Commands/MissionsCheckpoint'),
  'missions:recover': () => import('../app/Commands/MissionsRecover'),
  'missions:resume': () => import('../app/Commands/MissionsResume'),
  'navigation:simulate': () => import('../app/Commands/NavigationSimulate'),
  'patrol:simulate': () => import('../app/Commands/PatrolSimulate'),
  'patrol:replay': () => import('../app/Commands/PatrolReplay'),
  'antenna:bench': () => import('../app/Commands/AntennaBench'),
  'air:simulate': () => import('../app/Commands/AirSimulate'),
  'vtol:hover': () => import('../app/Commands/VtolHover'),
  'vtol:simulate': () => import('../app/Commands/VtolSimulate'),
  'ground:simulate': () => import('../app/Commands/GroundSimulate'),
  'surface:simulate': () => import('../app/Commands/SurfaceSimulate'),
  'subsea:simulate': () => import('../app/Commands/SubseaSimulate'),
  'vision:validate': () => import('../app/Commands/VisionValidate'),
  'vision:simulate': () => import('../app/Commands/VisionSimulate'),
  'mapping:bench-survey': () => import('../app/Commands/MappingBenchSurvey'),
  'mapping:verify-bench': () => import('../app/Commands/MappingVerifyBench'),
  'mapping:prepare-survey': () => import('../app/Commands/MappingPrepareSurvey'),
  'mapping:prepare-captures': () => import('../app/Commands/MappingPrepareCaptures'),
  'mapping:capture-slot': () => import('../app/Commands/MappingCaptureSlot'),
  'mapping:check-captures': () => import('../app/Commands/MappingCheckCaptures'),
  'mapping:archive-visit': () => import('../app/Commands/MappingArchiveVisit'),
  'mapping:verify-visit': () => import('../app/Commands/MappingVerifyVisit'),
  'mapping:marker-visit': () => import('../app/Commands/MappingMarkerVisit'),
  'mapping:markers': () => import('../app/Commands/MappingMarkers'),
  'mapping:check-terrain': () => import('../app/Commands/MappingCheckTerrain'),
  'mapping:checkpoints': () => import('../app/Commands/MappingCheckpoints'),
  'mapping:photo-checks': () => import('../app/Commands/MappingPhotoChecks'),
  'mapping:series': () => import('../app/Commands/MappingSeries'),
  'mapping:register': () => import('../app/Commands/MappingRegister'),
  'mapping:trace-cell': () => import('../app/Commands/MappingTraceCell'),
  'mapping:trace': () => import('../app/Commands/MappingTrace'),
  'mapping:joins': () => import('../app/Commands/MappingJoins'),
  'mapping:verify': () => import('../app/Commands/MappingVerify'),
  'mapping:depressions': () => import('../app/Commands/MappingDepressions'),
  'mapping:plan': () => import('../app/Commands/MappingPlan'),
  'mapping:simulate': () => import('../app/Commands/MappingSimulate'),
  'volumes:demo': () => import('../app/Commands/VolumesDemo'),
  'volumes:process': () => import('../app/Commands/VolumesProcess'),
  'volumes:import': () => import('../app/Commands/VolumesImport'),
  'inspection:plan': () => import('../app/Commands/InspectionPlan'),
  'inspection:simulate': () => import('../app/Commands/InspectionSimulate'),
  'inspection:review': () => import('../app/Commands/InspectionReview'),
  'inspection:compare': () => import('../app/Commands/InspectionCompare'),
  'inspection:line': () => import('../app/Commands/InspectionLine'),
  'inspection:line-compare': () => import('../app/Commands/InspectionLineCompare'),
  'inspection:line-review': () => import('../app/Commands/InspectionLineReview'),
  'agriculture:plan': () => import('../app/Commands/AgriculturePlan'),
  'agriculture:index': () => import('../app/Commands/AgricultureIndex'),
  'agriculture:simulate': () => import('../app/Commands/AgricultureSimulate'),
  'agriculture:process': () => import('../app/Commands/AgricultureProcess'),
  'agriculture:observe': () => import('../app/Commands/AgricultureObserve'),
  'farming:costs': () => import('../app/Commands/FarmingCosts'),
  'farming:canopy': () => import('../app/Commands/FarmingCanopy'),
  'farming:bench': () => import('../app/Commands/FarmingBench'),
  'farming:harvest': () => import('../app/Commands/FarmingHarvest'),
  'farming:fence': () => import('../app/Commands/FarmingFence'),
  'farming:fence-photos': () => import('../app/Commands/FarmingFencePhotos'),
  'farming:herd': () => import('../app/Commands/FarmingHerd'),
  'farming:herd-boxes': () => import('../app/Commands/FarmingHerdBoxes'),
  'farming:herd-split': () => import('../app/Commands/FarmingHerdSplit'),
  'farming:pests': () => import('../app/Commands/FarmingPests'),
  'farming:practice': () => import('../app/Commands/FarmingPractice'),
  'farming:roots': () => import('../app/Commands/FarmingRoots'),
  'farming:scout': () => import('../app/Commands/FarmingScout'),
  'farming:plan': () => import('../app/Commands/FarmingPlan'),
  'farming:collect': () => import('../app/Commands/FarmingCollect'),
  'farming:trial': () => import('../app/Commands/FarmingTrial'),
  'farming:verify': () => import('../app/Commands/FarmingVerify'),
  'farming:compare': () => import('../app/Commands/FarmingCompare'),
  'farming:workspace': () => import('../app/Commands/FarmingWorkspace'),
  'farming:worksheet': () => import('../app/Commands/FarmingWorksheet'),
  'farming:partner-summary': () => import('../app/Commands/FarmingPartnerSummary'),
  'application:plan': () => import('../app/Commands/ApplicationPlan'),
  'application:simulate': () => import('../app/Commands/ApplicationSimulate'),
  'application:process': () => import('../app/Commands/ApplicationProcess'),
  'application:replay': () => import('../app/Commands/ApplicationReplay'),
  'public-safety:plan': () => import('../app/Commands/PublicSafetyPlan'),
  'public-safety:simulate': () => import('../app/Commands/PublicSafetySimulate'),
  'public-safety:replay': () => import('../app/Commands/PublicSafetyReplay'),
  'environment:simulate': () => import('../app/Commands/EnvironmentSimulate'),
  'cinema:simulate': () => import('../app/Commands/CinemaSimulate'),
  'cinema:translate': () => import('../app/Commands/CinemaTranslate'),
}

const commandAliases: Record<string, string> = {
  'antenna:simulate': 'antenna:bench',
}

const buddyOnlyCommands = new Set([
  'farming:visit-kit',
  'public-safety:access',
])

const app = cli('drone')
app.help()
app.version(pkg.version)

const args = process.argv.slice(2)
const first = args[0]

if (!first || first === '-h' || first === '--help') {
  const modules = await Promise.all(Object.values(commandLoaders).map(load => load()))
  for (const mod of modules) mod.default(app)
  app.outputHelp()
  process.exit(0)
}

if (first.startsWith('-')) {
  if (first !== '-v' && first !== '--version') {
    await printErrorAsyncSafe(`Unknown option: ${first}. Run \`drone --help\` to list available commands.`)
    process.exit(1)
  }
}
else {
  const canonical = commandAliases[first] ?? first
  if (buddyOnlyCommands.has(canonical)) {
    await printErrorAsyncSafe(`Command \`${first}\` requires the full Stacks runtime. Run \`./buddy ${first}\` instead.`)
    process.exit(1)
  }
  if (!Object.hasOwn(commandLoaders, canonical)) {
    await printErrorAsyncSafe(`Unknown command: ${first}. Run \`drone --help\` to list available commands.`)
    process.exit(1)
  }
  const mod = await commandLoaders[canonical]!()
  mod.default(app)
}

try {
  await app.parse(process.argv)
}
catch (error) {
  await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

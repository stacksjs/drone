#!/usr/bin/env bun
import { cli } from '@stacksjs/cli'
import { printErrorAsyncSafe } from '@stacksjs/cli/output'
import pkg from '../package.json'
import Simulate from '../app/Commands/Simulate'
import RuntimeBuild from '../app/Commands/RuntimeBuild'
import RuntimeBench from '../app/Commands/RuntimeBench'
import RuntimeInspect from '../app/Commands/RuntimeInspect'
import SensorsReplay from '../app/Commands/SensorsReplay'
import SensorsInspect from '../app/Commands/SensorsInspect'
import EstimatorReplay from '../app/Commands/EstimatorReplay'
import DriversBench from '../app/Commands/DriversBench'
import DriversSigning from '../app/Commands/DriversSigning'
import OpenFarmingConnect from '../app/Commands/OpenFarmingConnect'
import OpenFarmingRecord from '../app/Commands/OpenFarmingRecord'
import OpenFarmingSend from '../app/Commands/OpenFarmingSend'
import TelemetryReceive from '../app/Commands/TelemetryReceive'
import TelemetryInspectCurrent from '../app/Commands/TelemetryInspectCurrent'
import TelemetryInspectCompass from '../app/Commands/TelemetryInspectCompass'
import TelemetryInspectImu from '../app/Commands/TelemetryInspectImu'
import TelemetryInspectPosition from '../app/Commands/TelemetryInspectPosition'
import TelemetryInspectPx4 from '../app/Commands/TelemetryInspectPx4'
import X500Setup from '../app/Commands/X500Setup'
import X500Doctor from '../app/Commands/X500Doctor'
import X500Watch from '../app/Commands/X500Watch'
import X500Check from '../app/Commands/X500Check'
import X500Budget from '../app/Commands/X500Budget'
import X500Bench from '../app/Commands/X500Bench'
import X500CameraTest from '../app/Commands/X500CameraTest'
import AuthoritySimulate from '../app/Commands/AuthoritySimulate'
import ControlsSimulate from '../app/Commands/ControlsSimulate'
import ControlsSweep from '../app/Commands/ControlsSweep'
import ControlsTune from '../app/Commands/ControlsTune'
import CargoLoadBench from '../app/Commands/CargoLoadBench'
import CargoDeliver from '../app/Commands/CargoDeliver'
import CargoMission from '../app/Commands/CargoMission'
import CargoFleet from '../app/Commands/CargoFleet'
import CargoFleetCheckpoint from '../app/Commands/CargoFleetCheckpoint'
import CargoFleetControl from '../app/Commands/CargoFleetControl'
import CargoFleetRestore from '../app/Commands/CargoFleetRestore'
import CargoCrossing from '../app/Commands/CargoCrossing'

import PayloadsInspectMass from '../app/Commands/PayloadsInspectMass'
import PayloadsBench from '../app/Commands/PayloadsBench'
import PayloadsCapture from '../app/Commands/PayloadsCapture'

import DiagnosticsRecord from '../app/Commands/DiagnosticsRecord'
import DiagnosticsReplay from '../app/Commands/DiagnosticsReplay'
import DiagnosticsInspect from '../app/Commands/DiagnosticsInspect'
import DiagnosticsExport from '../app/Commands/DiagnosticsExport'
import CommissioningPlan from '../app/Commands/CommissioningPlan'
import CommissioningReview from '../app/Commands/CommissioningReview'
import UpdatesStage from '../app/Commands/UpdatesStage'
import UpdatesInspect from '../app/Commands/UpdatesInspect'
import UpdatesEnroll from '../app/Commands/UpdatesEnroll'
import UpdatesTrust from '../app/Commands/UpdatesTrust'
import UpdatesStoreInit from '../app/Commands/UpdatesStoreInit'
import UpdatesStore from '../app/Commands/UpdatesStore'
import UpdatesRefresh from '../app/Commands/UpdatesRefresh'
import UpdatesRecover from '../app/Commands/UpdatesRecover'
import UpdatesMaintain from '../app/Commands/UpdatesMaintain'
import UpdatesMove from '../app/Commands/UpdatesMove'
import UpdatesReplace from '../app/Commands/UpdatesReplace'
import UpdatesTimeKey from '../app/Commands/UpdatesTimeKey'
import UpdatesTimeSign from '../app/Commands/UpdatesTimeSign'
import UpdatesPrepare from '../app/Commands/UpdatesPrepare'
import UpdatesReserve from '../app/Commands/UpdatesReserve'
import UpdatesCandidates from '../app/Commands/UpdatesCandidates'
import UpdatesRetire from '../app/Commands/UpdatesRetire'
import UpdatesTrial from '../app/Commands/UpdatesTrial'
import UpdatesRollback from '../app/Commands/UpdatesRollback'
import UpdatesSlots from '../app/Commands/UpdatesSlots'
import UpdatesAbandon from '../app/Commands/UpdatesAbandon'

import MissionsSimulate from '../app/Commands/MissionsSimulate'
import MissionsValidate from '../app/Commands/MissionsValidate'
import MissionsReplay from '../app/Commands/MissionsReplay'
import MissionsCheckpoint from '../app/Commands/MissionsCheckpoint'
import MissionsRecover from '../app/Commands/MissionsRecover'
import MissionsResume from '../app/Commands/MissionsResume'

import NavigationSimulate from '../app/Commands/NavigationSimulate'
import PatrolSimulate from '../app/Commands/PatrolSimulate'
import PatrolReplay from '../app/Commands/PatrolReplay'

import AntennaBench from '../app/Commands/AntennaBench'
import AirSimulate from '../app/Commands/AirSimulate'
import VtolHover from '../app/Commands/VtolHover'
import VtolSimulate from '../app/Commands/VtolSimulate'
import GroundSimulate from '../app/Commands/GroundSimulate'
import SurfaceSimulate from '../app/Commands/SurfaceSimulate'
import SubseaSimulate from '../app/Commands/SubseaSimulate'
import VisionValidate from '../app/Commands/VisionValidate'
import VisionSimulate from '../app/Commands/VisionSimulate'
import MappingBenchSurvey from '../app/Commands/MappingBenchSurvey'
import MappingVerifyBench from '../app/Commands/MappingVerifyBench'
import MappingPrepareSurvey from '../app/Commands/MappingPrepareSurvey'
import MappingPrepareCaptures from '../app/Commands/MappingPrepareCaptures'
import MappingCaptureSlot from '../app/Commands/MappingCaptureSlot'
import MappingCheckCaptures from '../app/Commands/MappingCheckCaptures'
import MappingArchiveVisit from '../app/Commands/MappingArchiveVisit'
import MappingVerifyVisit from '../app/Commands/MappingVerifyVisit'
import MappingMarkerVisit from '../app/Commands/MappingMarkerVisit'
import MappingMarkers from '../app/Commands/MappingMarkers'
import MappingCheckTerrain from '../app/Commands/MappingCheckTerrain'
import MappingCheckpoints from '../app/Commands/MappingCheckpoints'
import MappingPhotoChecks from '../app/Commands/MappingPhotoChecks'
import MappingSeries from '../app/Commands/MappingSeries'
import MappingRegister from '../app/Commands/MappingRegister'
import MappingTraceCell from '../app/Commands/MappingTraceCell'
import MappingTrace from '../app/Commands/MappingTrace'
import MappingJoins from '../app/Commands/MappingJoins'
import MappingVerify from '../app/Commands/MappingVerify'
import MappingDepressions from '../app/Commands/MappingDepressions'
import MappingPlan from '../app/Commands/MappingPlan'
import MappingSimulate from '../app/Commands/MappingSimulate'
import VolumesDemo from '../app/Commands/VolumesDemo'
import VolumesProcess from '../app/Commands/VolumesProcess'
import VolumesImport from '../app/Commands/VolumesImport'
import InspectionPlan from '../app/Commands/InspectionPlan'
import InspectionSimulate from '../app/Commands/InspectionSimulate'
import InspectionReview from '../app/Commands/InspectionReview'
import InspectionCompare from '../app/Commands/InspectionCompare'
import InspectionLine from '../app/Commands/InspectionLine'
import InspectionLineCompare from '../app/Commands/InspectionLineCompare'
import InspectionLineReview from '../app/Commands/InspectionLineReview'
import AgriculturePlan from '../app/Commands/AgriculturePlan'
import AgricultureIndex from '../app/Commands/AgricultureIndex'
import AgricultureSimulate from '../app/Commands/AgricultureSimulate'
import AgricultureProcess from '../app/Commands/AgricultureProcess'
import AgricultureObserve from '../app/Commands/AgricultureObserve'
import FarmingCosts from '../app/Commands/FarmingCosts'
import FarmingCanopy from '../app/Commands/FarmingCanopy'
import FarmingBench from '../app/Commands/FarmingBench'
import FarmingHarvest from '../app/Commands/FarmingHarvest'
import FarmingFence from '../app/Commands/FarmingFence'
import FarmingFencePhotos from '../app/Commands/FarmingFencePhotos'
import FarmingHerd from '../app/Commands/FarmingHerd'
import FarmingHerdBoxes from '../app/Commands/FarmingHerdBoxes'
import FarmingHerdSplit from '../app/Commands/FarmingHerdSplit'
import FarmingPests from '../app/Commands/FarmingPests'
import FarmingPractice from '../app/Commands/FarmingPractice'
import FarmingRoots from '../app/Commands/FarmingRoots'
import FarmingScout from '../app/Commands/FarmingScout'
import FarmingPlan from '../app/Commands/FarmingPlan'
import FarmingCollect from '../app/Commands/FarmingCollect'
import FarmingTrial from '../app/Commands/FarmingTrial'
import FarmingVerify from '../app/Commands/FarmingVerify'
import FarmingCompare from '../app/Commands/FarmingCompare'
import FarmingWorkspace from '../app/Commands/FarmingWorkspace'
import FarmingWorksheet from '../app/Commands/FarmingWorksheet'
import FarmingPartnerSummary from '../app/Commands/FarmingPartnerSummary'
import ApplicationPlan from '../app/Commands/ApplicationPlan'
import ApplicationSimulate from '../app/Commands/ApplicationSimulate'
import ApplicationProcess from '../app/Commands/ApplicationProcess'
import ApplicationReplay from '../app/Commands/ApplicationReplay'
import PublicSafetyPlan from '../app/Commands/PublicSafetyPlan'
import PublicSafetySimulate from '../app/Commands/PublicSafetySimulate'
import PublicSafetyReplay from '../app/Commands/PublicSafetyReplay'
import EnvironmentSimulate from '../app/Commands/EnvironmentSimulate'
import CinemaSimulate from '../app/Commands/CinemaSimulate'
import CinemaTranslate from '../app/Commands/CinemaTranslate'

const app = cli('drone')
RuntimeBuild(app)
RuntimeBench(app)
RuntimeInspect(app)
SensorsReplay(app)
SensorsInspect(app)
EstimatorReplay(app)
ControlsSimulate(app)
ControlsSweep(app)
CargoLoadBench(app)
CargoDeliver(app)
CargoMission(app)
CargoFleet(app)
CargoFleetControl(app)
CargoFleetCheckpoint(app)
CargoFleetRestore(app)
CargoCrossing(app)
AuthoritySimulate(app)
DriversBench(app)
DriversSigning(app)
OpenFarmingConnect(app)
OpenFarmingRecord(app)
OpenFarmingSend(app)
TelemetryReceive(app)
TelemetryInspectCurrent(app)
TelemetryInspectCompass(app)
TelemetryInspectImu(app)
TelemetryInspectPosition(app)
TelemetryInspectPx4(app)
X500Setup(app)
X500Doctor(app)
X500Watch(app)
X500Check(app)
X500Budget(app)
X500Bench(app)
X500CameraTest(app)
PayloadsInspectMass(app)
PayloadsBench(app)
PayloadsCapture(app)
DiagnosticsRecord(app)
DiagnosticsReplay(app)
DiagnosticsInspect(app)
DiagnosticsExport(app)
CommissioningPlan(app)
CommissioningReview(app)
UpdatesStage(app)
UpdatesInspect(app)
UpdatesEnroll(app)
UpdatesTrust(app)
UpdatesStoreInit(app)
UpdatesStore(app)
UpdatesRefresh(app)
UpdatesRecover(app)
UpdatesMaintain(app)
UpdatesReplace(app)
UpdatesMove(app)
UpdatesTimeKey(app)
UpdatesTimeSign(app)
UpdatesPrepare(app)
UpdatesReserve(app)
UpdatesCandidates(app)
UpdatesRetire(app)
UpdatesTrial(app)
UpdatesRollback(app)
UpdatesSlots(app)
UpdatesAbandon(app)
MissionsSimulate(app)
MissionsValidate(app)
MissionsReplay(app)
MissionsCheckpoint(app)
MissionsRecover(app)
MissionsResume(app)
NavigationSimulate(app)
PatrolSimulate(app)
PatrolReplay(app)
AntennaBench(app)
AirSimulate(app)
VtolHover(app)
VtolSimulate(app)
GroundSimulate(app)
SurfaceSimulate(app)
SubseaSimulate(app)
VisionValidate(app)
VisionSimulate(app)
MappingCheckTerrain(app)
MappingCheckpoints(app)
MappingMarkers(app)
MappingMarkerVisit(app)
MappingBenchSurvey(app)
MappingVerifyBench(app)
MappingPrepareSurvey(app)
MappingPrepareCaptures(app)
MappingCaptureSlot(app)
MappingCheckCaptures(app)
MappingArchiveVisit(app)
MappingVerifyVisit(app)
MappingPhotoChecks(app)
MappingSeries(app)
MappingRegister(app)
MappingTrace(app)
MappingTraceCell(app)
MappingJoins(app)
MappingVerify(app)
MappingDepressions(app)
MappingPlan(app)
MappingSimulate(app)
VolumesDemo(app)
VolumesProcess(app)
VolumesImport(app)
InspectionPlan(app)
InspectionSimulate(app)
InspectionReview(app)
InspectionCompare(app)
InspectionLine(app)
InspectionLineCompare(app)
InspectionLineReview(app)
AgriculturePlan(app)
AgricultureIndex(app)
AgricultureSimulate(app)
AgricultureProcess(app)
AgricultureObserve(app)
FarmingCosts(app)
FarmingCanopy(app)
FarmingBench(app)
FarmingHarvest(app)
FarmingFence(app)
FarmingFencePhotos(app)
FarmingHerd(app)
FarmingHerdBoxes(app)
FarmingHerdSplit(app)
FarmingPests(app)
FarmingPractice(app)
FarmingRoots(app)
FarmingScout(app)
FarmingPlan(app)
FarmingCollect(app)
FarmingTrial(app)
FarmingVerify(app)
FarmingCompare(app)
FarmingWorksheet(app)
FarmingWorkspace(app)
FarmingPartnerSummary(app)
ControlsTune(app)
Simulate(app)
ApplicationPlan(app)
ApplicationSimulate(app)
ApplicationProcess(app)
ApplicationReplay(app)
PublicSafetyPlan(app)
PublicSafetySimulate(app)
PublicSafetyReplay(app)
EnvironmentSimulate(app)
CinemaSimulate(app)
CinemaTranslate(app)
app.help()
app.version(pkg.version)
try { await app.parse(process.argv) }
catch (error) {
  await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

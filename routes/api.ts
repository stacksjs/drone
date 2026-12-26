import PatrolReviewConsume from '../app/Actions/PatrolReviewConsume'
import PatrolReviewDecide from '../app/Actions/PatrolReviewDecide'
import PatrolReviewCreate from '../app/Actions/PatrolReviewCreate'
import PatrolReviewRead from '../app/Actions/PatrolReviewRead'
import { patrolHttpBoundary } from '../resources/functions/drone/navigation/review/http'
import { createTypedRouter, route } from '@stacksjs/router'
import DroneStatus from '../app/Actions/DroneStatus'
import CameraState from '../app/Actions/CameraState'
import CameraCommand from '../app/Actions/CameraCommand'
import X500Readiness from '../app/Actions/X500Readiness'

import PublicSafetyIncidentCreate from '../app/Actions/PublicSafetyIncidentCreate'
import PublicSafetyIncidentRead from '../app/Actions/PublicSafetyIncidentRead'
import PublicSafetyIncidentMembership from '../app/Actions/PublicSafetyIncidentMembership'
import PublicSafetyIncidentClose from '../app/Actions/PublicSafetyIncidentClose'
import PublicSafetyIncidentAudit from '../app/Actions/PublicSafetyIncidentAudit'
import PublicSafetyHandoverDesk from '../app/Actions/PublicSafetyHandoverDesk'
import PublicSafetyHandoverOffer from '../app/Actions/PublicSafetyHandoverOffer'
import PublicSafetyHandoverDecision from '../app/Actions/PublicSafetyHandoverDecision'
import PublicSafetySectorRead from '../app/Actions/PublicSafetySectorRead'
import PublicSafetySectorOpen from '../app/Actions/PublicSafetySectorOpen'
import PublicSafetySectorChange from '../app/Actions/PublicSafetySectorChange'
import PublicSafetyWorkspace from '../app/Actions/PublicSafetyWorkspace'
import PublicSafetyWorkspaceEvents from '../app/Actions/PublicSafetyWorkspaceEvents'
import PublicSafetyExecutionStart from '../app/Actions/PublicSafetyExecutionStart'
import PublicSafetyExecutionRead from '../app/Actions/PublicSafetyExecutionRead'
import PublicSafetyExecutionClose from '../app/Actions/PublicSafetyExecutionClose'
import PublicSafetyExecutionAdmission from '../app/Actions/PublicSafetyExecutionAdmission'
import PublicSafetyExecutionEvents from '../app/Actions/PublicSafetyExecutionEvents'
import PublicSafetySourceRegister from '../app/Actions/PublicSafetySourceRegister'
import PublicSafetySourceRead from '../app/Actions/PublicSafetySourceRead'
import PublicSafetySourceList from '../app/Actions/PublicSafetySourceList'
import PublicSafetyObservationCreate from '../app/Actions/PublicSafetyObservationCreate'
import PublicSafetyObservationRead from '../app/Actions/PublicSafetyObservationRead'
import PublicSafetyObservationList from '../app/Actions/PublicSafetyObservationList'
import PublicSafetyReviewAppend from '../app/Actions/PublicSafetyReviewAppend'
import PublicSafetyReviewList from '../app/Actions/PublicSafetyReviewList'
import PublicSafetyRetentionPreview from '../app/Actions/PublicSafetyRetentionPreview'
import PublicSafetyRetentionEnroll from '../app/Actions/PublicSafetyRetentionEnroll'
import PublicSafetyRetentionRead from '../app/Actions/PublicSafetyRetentionRead'
import PublicSafetyRetentionHoldReview from '../app/Actions/PublicSafetyRetentionHoldReview'
import PublicSafetyRetentionEvents from '../app/Actions/PublicSafetyRetentionEvents'
import PublicSafetyCustodyMemberRevoke from '../app/Actions/PublicSafetyCustodyMemberRevoke'
import PublicSafetyManagedCreate from '../app/Actions/PublicSafetyManagedCreate'
import PublicSafetyManagedList from '../app/Actions/PublicSafetyManagedList'
import PublicSafetyManagedRead from '../app/Actions/PublicSafetyManagedRead'
import PublicSafetyManagedFile from '../app/Actions/PublicSafetyManagedFile'
import PublicSafetyManagedEvents from '../app/Actions/PublicSafetyManagedEvents'
import PublicSafetyManagedReconcile from '../app/Actions/PublicSafetyManagedReconcile'
import PublicSafetyPurgePreview from '../app/Actions/PublicSafetyPurgePreview'
import PublicSafetyPurgeAccept from '../app/Actions/PublicSafetyPurgeAccept'
import PublicSafetyPurgeRead from '../app/Actions/PublicSafetyPurgeRead'
import PublicSafetyPurgeEvents from '../app/Actions/PublicSafetyPurgeEvents'
import PublicSafetyPurgeRetry from '../app/Actions/PublicSafetyPurgeRetry'
import { incidentHttpBoundary } from '../resources/functions/drone/public-safety/access/http'
import { incidentDataExposureBoundary } from '../resources/functions/drone/public-safety/access/exposure'

route.use(incidentDataExposureBoundary)
route.use(incidentHttpBoundary)
route.use(patrolHttpBoundary)

function registerCapabilitiesApi() {
  return createTypedRouter().get('/drone/capabilities', DroneStatus)
}
let capabilitiesApi!: ReturnType<typeof registerCapabilitiesApi>
route.group({ middleware: 'throttle:180,1' }, () => {
  capabilitiesApi = registerCapabilitiesApi()
  route.get('/x500/readiness', X500Readiness)
  route.get('/camera/state', CameraState)
})
export const api = capabilitiesApi
// Authenticate before reading the bounded wire body. The typed builder has no parseBody option.
route.post('/camera/command', CameraCommand).parseBody(false).middleware('throttle:120,1')
export type AppRoutes = typeof api

route.group({ middleware: ['auth', 'throttle:300,1'], parseBody: false }, () => {
  route.post('/public-safety/incidents', PublicSafetyIncidentCreate)
  route.get('/public-safety/incidents/{incident}', PublicSafetyIncidentRead)
  route.put('/public-safety/incidents/{incident}/members', PublicSafetyIncidentMembership)
  route.post('/public-safety/incidents/{incident}/close', PublicSafetyIncidentClose)
  route.get('/public-safety/incidents/{incident}/audit', PublicSafetyIncidentAudit)
  route.match(['GET', 'HEAD'], '/public-safety/incidents/{incident}/workspace', PublicSafetyWorkspace)
  route.match(['GET', 'HEAD'], '/public-safety/incidents/{incident}/workspace/events', PublicSafetyWorkspaceEvents)
  route.post('/public-safety/incidents/{incident}/workspace/execution', PublicSafetyExecutionStart)
  route.match(['GET', 'HEAD'], '/public-safety/incidents/{incident}/workspace/execution', PublicSafetyExecutionRead)
  route.match(['GET', 'HEAD'], '/public-safety/incidents/{incident}/workspace/execution/{execution}/events', PublicSafetyExecutionEvents)
  route.post('/public-safety/incidents/{incident}/workspace/execution/close', PublicSafetyExecutionClose)
  route.post('/public-safety/incidents/{incident}/workspace/execution/admission', PublicSafetyExecutionAdmission)
  route.get('/public-safety/incidents/{incident}/handover', PublicSafetyHandoverDesk)
  route.post('/public-safety/incidents/{incident}/handover/offer', PublicSafetyHandoverOffer)
  route.post('/public-safety/incidents/{incident}/handover/decision', PublicSafetyHandoverDecision)
  route.get('/public-safety/incidents/{incident}/sectors', PublicSafetySectorRead)
  route.post('/public-safety/incidents/{incident}/sectors/open', PublicSafetySectorOpen)
  route.post('/public-safety/incidents/{incident}/sectors/change', PublicSafetySectorChange)
  route.post('/public-safety/incidents/{incident}/sources', PublicSafetySourceRegister)
  route.get('/public-safety/incidents/{incident}/sources/{digest}', PublicSafetySourceRead)
  route.get('/public-safety/incidents/{incident}/sources', PublicSafetySourceList)
  route.post('/public-safety/incidents/{incident}/observations', PublicSafetyObservationCreate)
  route.get('/public-safety/incidents/{incident}/observations/{observation}', PublicSafetyObservationRead)
  route.get('/public-safety/incidents/{incident}/observations', PublicSafetyObservationList)
  route.post('/public-safety/incidents/{incident}/observations/{observation}/reviews', PublicSafetyReviewAppend)
  route.get('/public-safety/incidents/{incident}/observations/{observation}/reviews', PublicSafetyReviewList)
  route.get('/public-safety/incidents/{incident}/retention/preview', PublicSafetyRetentionPreview)
  route.post('/public-safety/incidents/{incident}/retention/enrollment', PublicSafetyRetentionEnroll)
  route.get('/public-safety/incidents/{incident}/retention', PublicSafetyRetentionRead)
  route.post('/public-safety/incidents/{incident}/retention/hold', PublicSafetyRetentionHoldReview)
  route.get('/public-safety/incidents/{incident}/retention/events', PublicSafetyRetentionEvents)
  route.post('/public-safety/incidents/{incident}/retention/revoke-member', PublicSafetyCustodyMemberRevoke)

  route.post('/public-safety/incidents/{incident}/managed-artifacts', PublicSafetyManagedCreate)
  route.get('/public-safety/incidents/{incident}/managed-artifacts', PublicSafetyManagedList)
  route.get('/public-safety/incidents/{incident}/managed-artifacts/{artifact}', PublicSafetyManagedRead)
  route.match(['GET', 'HEAD'], '/public-safety/incidents/{incident}/managed-artifacts/{artifact}/files/{file}', PublicSafetyManagedFile)
  route.get('/public-safety/incidents/{incident}/managed-artifacts/{artifact}/events', PublicSafetyManagedEvents)
  route.post('/public-safety/incidents/{incident}/managed-artifacts/{artifact}/reconcile', PublicSafetyManagedReconcile)

  route.get('/public-safety/incidents/{incident}/retention/purge/preview', PublicSafetyPurgePreview)
  route.post('/public-safety/incidents/{incident}/retention/purge', PublicSafetyPurgeAccept)
  route.get('/public-safety/incidents/{incident}/retention/purge/{purge}', PublicSafetyPurgeRead)
  route.get('/public-safety/incidents/{incident}/retention/purge/{purge}/events', PublicSafetyPurgeEvents)
  route.post('/public-safety/incidents/{incident}/retention/purge/{purge}/retry', PublicSafetyPurgeRetry)
})

route.group({ middleware: ['PatrolAuth', 'throttle:180,1'], parseBody: false }, () => {
  route.post('/patrol/reviews', PatrolReviewCreate)
  route.get('/patrol/reviews/{schedule}', PatrolReviewRead)
  route.post('/patrol/reviews/{schedule}/occurrences/{due}/decision', PatrolReviewDecide)
  route.post('/patrol/reviews/{schedule}/occurrences/{due}/consume', PatrolReviewConsume)
})

import { route } from '@stacksjs/router'

/**
 * This file is the entry point for your application's Buddy routes.
 * The routes defined here are automatically registered. Last but
 * not least, beware when deleting these pre-configured routes.
 *
 * @see https://stacksjs.com/docs/routing
 */

// Admin-dashboard backends. In this drone application, global
// `incidentDataExposureBoundary` intentionally disables `/api/buddy/*` so
// generic dashboard/job endpoints cannot bypass incident access policies.
// Keep the route declarations behind explicit `auth` + `role:admin` middleware
// for framework compatibility if a separate admin surface ever mounts them.
route.group({ middleware: ['auth', 'role:admin'] }, () => {
  route.get('/versions', 'Actions/Buddy/VersionsAction') // your-domain.com/api/buddy/versions
  route.post('/jobs/{id}/retry', 'Actions/Buddy/JobRetryAction')
  route.post('/jobs/{id}/cancel', 'Actions/Buddy/JobCancelAction')
  route.get('/schedule', 'Actions/Buddy/ScheduleListAction')
})

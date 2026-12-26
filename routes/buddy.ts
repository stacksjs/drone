import { route } from '@stacksjs/router'

/**
 * This file is the entry point for your application's Buddy routes.
 * The routes defined here are automatically registered. Last but
 * not least, beware when deleting these pre-configured routes.
 *
 * @see https://stacksjs.com/docs/routing
 */

// Admin-dashboard backends. The existing dashboard/jobs/*.stx views
// expect these to exist; without them the dashboard renders empty
// states. Require authenticated admin access explicitly on these routes.
route.group({ middleware: ['auth', 'role:admin'] }, () => {
  route.get('/versions', 'Actions/Buddy/VersionsAction') // your-domain.com/api/buddy/versions
  route.post('/jobs/{id}/retry', 'Actions/Buddy/JobRetryAction')
  route.post('/jobs/{id}/cancel', 'Actions/Buddy/JobCancelAction')
  route.get('/schedule', 'Actions/Buddy/ScheduleListAction')
})

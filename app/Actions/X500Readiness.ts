import { Action } from '@stacksjs/actions'
import { x500ReadinessAsyncResponse } from '../../resources/functions/drone/x500/http'

export default new Action({
  name: 'Read X500 and Pi 5 readiness',
  method: 'GET',
  handle: (request?: Request) => x500ReadinessAsyncResponse(request),
})

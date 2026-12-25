import { Action } from '@stacksjs/actions'
import { x500ReadinessResponse } from '../../resources/functions/drone/x500/http'

export default new Action({
  name: 'Read X500 and Pi 5 readiness',
  method: 'GET',
  handle: () => x500ReadinessResponse(),
})

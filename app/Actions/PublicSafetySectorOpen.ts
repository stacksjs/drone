import { Action } from '@stacksjs/actions'
import { openSectorBoardHttp } from '../../resources/functions/drone/public-safety/access/sector-http'

export default new Action({
  name: 'PublicSafetySectorOpen', method: 'POST',
  handle: request => openSectorBoardHttp(request),
})

import { Action } from '@stacksjs/actions'
import { readSectorBoardHttp } from '../../resources/functions/drone/public-safety/access/sector-http'

export default new Action({
  name: 'PublicSafetySectorRead', method: 'GET',
  handle: request => readSectorBoardHttp(request),
})

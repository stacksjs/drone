import { Action } from '@stacksjs/actions'
import { changeSectorBoardHttp } from '../../resources/functions/drone/public-safety/access/sector-http'

export default new Action({
  name: 'PublicSafetySectorChange', method: 'POST',
  handle: request => changeSectorBoardHttp(request),
})

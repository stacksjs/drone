import type { SaasConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Payment Configuration**
 *
 * Drone does not ship starter SaaS billing plans by default. Supply webhook
 * credentials through `SAAS_WEBHOOK_ENDPOINT` and `SAAS_WEBHOOK_SECRET` in
 * your local `.env` if you enable payment webhooks.
 */
export default {
  plans: [],
  webhook: {
    endpoint: env.SAAS_WEBHOOK_ENDPOINT || '',
    secret: env.SAAS_WEBHOOK_SECRET || '',
  },
  currencies: ['usd'],
  coupons: [],
  products: [],
} satisfies SaasConfig

import type { EmailConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

export default {
  from: {
    name: env.MAIL_FROM_NAME || 'Drone',
    address: env.MAIL_FROM_ADDRESS || 'noreply@drone.localhost',
  },

  domain: env.MAIL_DOMAIN || env.APP_DOMAIN || 'drone.localhost',
  mailboxes: [],
  forwards: {},
  url: env.APP_URL || 'drone.localhost',
  charset: 'UTF-8',

  server: {
    // Explicit opt-in: a generated application must never reconcile the
    // framework repository's shared mail server or mailboxes.
    enabled: false,
    scan: true,
    subdomain: 'mail',
    // Gmail Postmaster Tools shows how Gmail receives your mail. Add your
    // domain at https://postmaster.google.com, paste the TXT value it shows,
    // and every deploy keeps it published.
    // postmaster: { google: 'google-site-verification=...' },
  },
} satisfies EmailConfig

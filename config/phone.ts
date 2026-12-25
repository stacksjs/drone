import type { PhoneConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Phone Configuration**
 *
 * This configuration defines your phone/voice service options.
 * Powered by Amazon Connect for enterprise-grade telephony.
 */
export default {
  enabled: false,

  provider: 'connect',

  instance: {
    alias: env.CONNECT_INSTANCE_ALIAS || `${env.APP_NAME?.toLowerCase() || 'drone'}-phone`,
    inboundCallsEnabled: false,
    outboundCallsEnabled: false,
  },

  phoneNumbers: [],

  notifications: {
    incomingCall: {
      enabled: false,
      channels: ['email'],
    },
    missedCall: {
      enabled: false,
      channels: ['email'],
    },
    voicemail: {
      enabled: false,
      channels: ['email'],
    },
  },

  voicemail: {
    enabled: false,
    transcription: false,
    maxDurationSeconds: 120,
    greeting: '',
  },

  forwarding: {
    enabled: false,
    rules: [],
  },

  businessHours: {
    timezone: 'UTC',
    schedule: [],
  },
} satisfies PhoneConfig

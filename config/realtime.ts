import type { RealtimeConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Realtime Configuration**
 *
 * This configuration defines all of your realtime options. Because Stacks is fully-typed,
 * you may hover any of the options below and the definitions will be provided. In case
 * you have any questions, feel free to reach out via Discord or GitHub Discussions.
 *
 * Stacks supports two deployment modes:
 * - 'server': Uses ts-broadcasting (high-performance Bun WebSocket server)
 * - 'serverless': Uses API Gateway WebSocket + Lambda + DynamoDB
 */

function parseEnvBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  const normalized = String(value).trim().toLowerCase()
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false
  return fallback
}

function parseEnvInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === '') return fallback
  const trimmed = String(value).trim()
  if (!/^-?\d+$/.test(trimmed)) return fallback
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return fallback
  return parsed
}

function parseEnvEnum<const T extends readonly string[]>(value: unknown, allowed: T, fallback: T[number]): T[number] {
  const normalized = String(value ?? '').trim()
  return (allowed as readonly string[]).includes(normalized) ? normalized as T[number] : fallback
}

// Helper variables for union literal types
const realtimeMode = parseEnvEnum(env.REALTIME_MODE, ['server', 'serverless'] as const, 'server')
const broadcastDriver = parseEnvEnum(env.BROADCAST_DRIVER, ['socket', 'pusher', 'bun', 'reverb', 'ably'] as const, 'bun')
const broadcastScheme = parseEnvEnum(env.BROADCAST_SCHEME, ['ws', 'wss'] as const, 'ws')

export default {
  enabled: false,

  // Deployment mode: 'server' (ts-broadcasting) or 'serverless' (API Gateway)
  mode: realtimeMode,

  // Legacy driver option (for backward compatibility)
  driver: broadcastDriver,

  // Server mode configuration (ts-broadcasting)
  server: {
    host: String(env.BROADCAST_HOST || '127.0.0.1'),
    port: parseEnvInt(env.BROADCAST_PORT, 6001, 1, 65535),
    scheme: broadcastScheme,
    driver: 'bun',

    // Redis adapter for horizontal scaling
    redis: {
      enabled: parseEnvBool(env.BROADCAST_REDIS_ENABLED, false),
      host: String(env.REDIS_HOST || 'localhost'),
      port: parseEnvInt(env.REDIS_PORT, 6379, 1, 65535),
      password: String(env.REDIS_PASSWORD || ''),
      prefix: String(env.BROADCAST_REDIS_PREFIX || 'stacks:realtime:'),
    },

    // Rate limiting
    rateLimit: {
      enabled: parseEnvBool(env.BROADCAST_RATE_LIMIT_ENABLED, true),
      maxConnectionsPerIp: 100,
      maxMessagesPerSecond: 50,
      maxPayloadSize: 65536,
      banDuration: 300,
    },

    // Load management
    loadManagement: {
      maxConnections: 10000,
      backpressureThreshold: 1000,
      messageQueueSize: 10000,
      gracefulShutdownTimeout: 30000,
    },

    // Auto-scaling (for cloud deployment)
    autoScaling: {
      min: 1,
      max: 10,
      targetCPU: 70,
    },

    // Health check endpoint
    healthCheck: {
      enabled: true,
      path: '/health',
      interval: 30,
    },

    // Metrics endpoint
    metrics: {
      enabled: parseEnvBool(env.BROADCAST_METRICS_ENABLED, false),
      port: 9090,
      path: '/metrics',
    },
  },

  // Serverless mode configuration (API Gateway WebSocket)
  serverless: {
    connectionTimeout: 3600,
    idleTimeout: 600,
    stageName: String(env.APP_ENV || 'production'),
    memorySize: 256,
    timeout: 30,
  },

  // Channel configuration
  channels: {
    public: true,
    private: true,
    presence: {
      enabled: true,
      maxMembersPerChannel: 100,
      memberInfoTtl: 60,
    },
  },

  // Application credentials (for Pusher-compatible servers)
  app: {
    id: String(env.BROADCAST_APP_ID || 'stacks'),
    key: String(env.BROADCAST_APP_KEY || ''),
    secret: String(env.BROADCAST_APP_SECRET || ''),
  },

  // Legacy socket configuration
  socket: {
    port: parseEnvInt(env.BROADCAST_PORT, 6001, 1, 65535),
    host: String(env.BROADCAST_HOST || 'localhost'),
    cors: {
      origin: String(env.BROADCAST_CORS_ORIGIN || env.APP_URL || 'http://localhost:3000'),
      methods: ['GET', 'POST'],
    },
  },

  // Legacy Pusher configuration
  pusher: {
    appId: String(env.PUSHER_APP_ID || ''),
    key: String(env.PUSHER_APP_KEY || ''),
    secret: String(env.PUSHER_APP_SECRET || ''),
    cluster: String(env.PUSHER_APP_CLUSTER || 'mt1'),
    useTLS: parseEnvBool(env.PUSHER_APP_USE_TLS, true),
  },

  // Debug mode
  debug: parseEnvBool(env.BROADCAST_DEBUG, false),
} satisfies RealtimeConfig

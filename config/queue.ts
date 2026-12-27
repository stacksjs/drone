import type { QueueConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Queue Configuration**
 *
 * This configuration defines all of your queue options. Stacks supports multiple
 * queue drivers including sync (immediate execution), database, Redis (via bun-queue),
 * and SQS.
 *
 * The Redis driver (powered by bun-queue) offers advanced features like:
 * - Distributed locks for job processing
 * - Horizontal scaling with leader election
 * - Rate limiting
 * - Dead letter queues
 * - Job priorities
 * - Cron scheduling
 * - Metrics collection
 *
 * Because Stacks is fully-typed, you may hover any of the options below and the
 * definitions will be provided.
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

// Helper to extract the queue driver with correct union type
const queueDriver = parseEnvEnum(env.QUEUE_DRIVER, ['sync', 'database', 'redis', 'sqs', 'memory'] as const, 'sync')
const failedDriver = parseEnvEnum(env.QUEUE_FAILED_DRIVER, ['database', 'redis'] as const, 'database')
const queueLogLevel = parseEnvEnum(env.QUEUE_LOG_LEVEL, ['debug', 'info', 'warn', 'error', 'silent'] as const, 'info')

export default {
  enabled: false,

  // Default queue driver: 'sync' | 'database' | 'redis' | 'sqs' | 'memory'
  default: queueDriver,

  connections: {
    // Sync driver - executes jobs immediately (good for development)
    sync: {
      driver: 'sync',
    },

    // Database driver - stores jobs in the database
    database: {
      driver: 'database',
      table: 'jobs',
      queue: 'default',
      retryAfter: 90,
    },

    // Redis driver (powered by bun-queue) - high-performance Redis-backed queue
    redis: {
      driver: 'redis',
      // Redis connection settings
      redis: {
        url: String(env.REDIS_URL || ''),
        host: String(env.REDIS_HOST || 'localhost'),
        port: parseEnvInt(env.REDIS_PORT, 6379, 1, 65535),
        password: String(env.REDIS_PASSWORD || ''),
        db: parseEnvInt(env.REDIS_DB, 0, 0, 15),
      },
      // Key prefix for all queue keys
      prefix: String(env.QUEUE_PREFIX || 'stacks:queue'),
      // Worker concurrency (number of jobs processed simultaneously)
      concurrency: parseEnvInt(env.QUEUE_CONCURRENCY, 5, 1, 1024),
      // Log level for queue operations
      logLevel: queueLogLevel,
      // Enable distributed locking for job processing
      distributedLock: true,
      // Stalled job check interval (ms)
      stalledJobCheckInterval: 30000,
      // Maximum retries for stalled jobs
      maxStalledJobRetries: 3,
      // Rate limiting configuration
      limiter: parseEnvBool(env.QUEUE_RATE_LIMIT_ENABLED, false) ? {
        max: parseEnvInt(env.QUEUE_RATE_LIMIT_MAX, 100, 1, 1_000_000),
        duration: parseEnvInt(env.QUEUE_RATE_LIMIT_DURATION, 1000, 1, 86_400_000),
      } : undefined,
      // Metrics collection
      metrics: {
        enabled: parseEnvBool(env.QUEUE_METRICS_ENABLED, false),
        collectInterval: 10000,
      },
      // Dead letter queue for failed jobs
      defaultDeadLetterOptions: {
        enabled: parseEnvBool(env.QUEUE_DLQ_ENABLED, true),
        maxRetries: parseEnvInt(env.QUEUE_DLQ_MAX_RETRIES, 3, 0, 100),
        queueSuffix: '-dead-letter',
      },
      // Horizontal scaling (for multi-instance deployments)
      horizontalScaling: parseEnvBool(env.QUEUE_HORIZONTAL_SCALING_ENABLED, false) ? {
        enabled: true,
        maxWorkersPerInstance: parseEnvInt(env.QUEUE_MAX_WORKERS, 10, 1, 1024),
        jobsPerWorker: parseEnvInt(env.QUEUE_JOBS_PER_WORKER, 10, 1, 1024),
        leaderElection: {
          heartbeatInterval: 5000,
          leaderTimeout: 15000,
        },
      } : undefined,
      // Default job options
      defaultJobOptions: {
        attempts: 3,
        removeOnComplete: true,
        removeOnFail: false,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    },

    // SQS driver - AWS Simple Queue Service
    sqs: {
      driver: 'sqs',
      key: String(env.AWS_ACCESS_KEY_ID || ''),
      secret: String(env.AWS_SECRET_ACCESS_KEY || ''),
      prefix: String(env.SQS_PREFIX || ''),
      suffix: String(env.SQS_SUFFIX || ''),
      queue: 'default',
      region: String(env.AWS_REGION || 'us-east-1'),
    },

    // Memory driver - in-memory queue (for testing)
    memory: {
      driver: 'memory',
      maxSize: 10000,
    },
  },

  // Failed jobs configuration
  failed: {
    driver: failedDriver,
    table: 'failed_jobs',
    prefix: 'stacks:failed',
  },

  // Batching configuration
  batching: {
    driver: 'redis',
    prefix: 'stacks:batches',
  },

  // Worker configuration
  worker: {
    concurrency: parseEnvInt(env.QUEUE_WORKER_CONCURRENCY, 5, 1, 1024),
    shutdownTimeout: 30000,
  },
} satisfies QueueConfig

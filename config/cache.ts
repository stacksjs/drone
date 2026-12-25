import type { CacheConfig } from '@stacksjs/types'
import { env } from '@stacksjs/env'

/**
 * **Cache Configuration**
 *
 * This configuration defines all of your cache options. Stacks cache is
 * powered by ts-cache, providing high-performance caching with support
 * for memory and Redis drivers.
 */
export default {
  /**
   * The cache driver to use ('memory' or 'redis')
   */
  driver: env.CACHE_DRIVER === 'redis' ? 'redis' : 'memory',

  /**
   * Key prefix for cache namespacing
   */
  prefix: 'stacks',

  /**
   * Default TTL in seconds (0 = no expiration)
   */
  ttl: 3600,

  /**
   * Maximum number of keys (-1 = unlimited)
   */
  maxKeys: -1,

  /**
   * Clone values on get/set (disable for better performance with immutable data)
   */
  useClones: true,

  drivers: {
    /**
     * Memory driver configuration
     */
    memory: {
      maxKeys: -1,
      checkPeriod: 600,
      deleteOnExpire: true,
    },

    /**
     * Redis driver configuration
     */
    redis: {
      host: env.REDIS_HOST || '127.0.0.1',
      port: env.REDIS_PORT ?? 6379,
      username: env.REDIS_USERNAME || '',
      password: env.REDIS_PASSWORD || '',
      database: env.REDIS_DATABASE ?? 0,
      tls: false,
    },

    /**
     * SingleStore driver configuration
     *
     * Persists cache entries in a SingleStore rowstore table (MySQL wire
     * protocol, port 3306). Set `ssl: true` for managed SingleStore (Helios).
     */
    singlestore: {
      host: env.SINGLESTORE_HOST || '127.0.0.1',
      port: env.SINGLESTORE_PORT ?? 3306,
      username: env.SINGLESTORE_USERNAME || 'root',
      password: env.SINGLESTORE_PASSWORD || '',
      database: env.SINGLESTORE_DATABASE || 'stacks',
      table: 'stacks_cache',
      ssl: false,
    },
  },
} satisfies CacheConfig

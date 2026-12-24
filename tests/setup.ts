/**
 * Test Setup
 *
 * Runs before every test file. Sets environment variables that must
 * be present before any @stacksjs/* packages are evaluated, then
 * boots the isolated test environment.
 */

// Env vars that config reads at module-evaluation time
if (!Bun.env.STRIPE_SECRET_KEY)
  Bun.env.STRIPE_SECRET_KEY = 'sk_test_fake_key_for_testing'

import { applyRuntimeDirectoryEnv } from '@stacksjs/path'
import { bootTestEnvironment } from '@stacksjs/testing'

await bootTestEnvironment()

// Point stx and ts-cloud at `storage/` so template renders and cloud helpers
// never write to `.stx` / `.ts-cloud` in the project root.
applyRuntimeDirectoryEnv()

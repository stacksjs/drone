/**
 * Test Setup
 *
 * Runs before every test file and boots the isolated test environment.
 */

import { applyRuntimeDirectoryEnv } from '@stacksjs/path'
import { bootTestEnvironment } from '@stacksjs/testing'

await bootTestEnvironment()

// Point stx and ts-cloud at `storage/` so template renders and cloud helpers
// never write to `.stx` / `.ts-cloud` in the project root.
applyRuntimeDirectoryEnv()

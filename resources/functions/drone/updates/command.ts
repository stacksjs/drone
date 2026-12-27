import type { RuntimeFirmwarePolicy } from './staging'
import { printErrorAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseStrictPositiveInt } from '../shared/cli-options'
import { directoryTimeExchange } from './time'

export const firmwarePolicyFlags = {
  '--target <path>': 'Explicit signed target path inside the offline repository',
  '--platform <name>': 'Expected pico2-neutral-bench-v1 or host-neutral-bench-v1 platform',
  '--root-sha256 <hex>': 'Independently trusted SHA-256 of the initial root metadata',
  '--minimum-release-sequence <n>': 'Explicit externally trusted positive release floor',
} as const

export function firmwareCommandPolicy(options: { target?: unknown, platform?: unknown, rootSha256?: unknown, minimumReleaseSequence?: unknown }): RuntimeFirmwarePolicy {
  if (typeof options.target !== 'string' || typeof options.rootSha256 !== 'string') throw new Error('Explicit target, root pin and trusted release floor are required')
  const minimumReleaseSequence = parseStrictPositiveInt(options.minimumReleaseSequence, 'Explicit target, root pin and trusted release floor are required')
  if (options.platform !== 'pico2-neutral-bench-v1' && options.platform !== 'host-neutral-bench-v1') throw new Error('Explicit implemented bench platform required')
  return { target: options.target, platform: options.platform, trustedRootSha256: options.rootSha256, minimumReleaseSequence }
}

export const storeEnrollmentFlags = {
  '--enrollment <path>': 'Immutable independently authenticated initial trust enrollment',
  '--enrollment-sha256 <hex>': 'Independently retained enrollment record SHA-256',
} as const
export const storeReferenceFlags = { ...storeEnrollmentFlags, '--store-sha256 <hex>': 'Independently retained update-store identity SHA-256' } as const
export const storeClockFlags = {
  '--trusted-system-clock-source <name>': 'Audit label for the independently managed trusted system clock, not an attestation',
  '--time-exchange <directory>': 'Private directory for a signed time request and statement. Required by a store with a time authority',
} as const
export const timeAuthorityFlag = { '--time-authority <hex>': 'Ed25519 public key whose signed time every later refresh must use' } as const
export const hostTrialFlags = {
  ...storeReferenceFlags,
  '--repository <path>': 'Bounded offline signed-image repository',
  ...storeClockFlags,
  '--project <path>': 'Explicit trusted clean local firmware source checkout matching the signed revision',
} as const

export function storeCommandEnrollment(options: { enrollment?: unknown, enrollmentSha256?: unknown }) {
  if (typeof options.enrollment !== 'string' || typeof options.enrollmentSha256 !== 'string') throw new Error('Explicit enrollment and independent enrollment pin required')
  return { enrollmentDirectory: options.enrollment, enrollmentSha256: options.enrollmentSha256 }
}
export function storeCommandReference(options: { enrollment?: unknown, enrollmentSha256?: unknown, storeSha256?: unknown }, directory: string) {
  if (typeof options.storeSha256 !== 'string') throw new Error('Explicit independent store pin required')
  return { ...storeCommandEnrollment(options), directory, storeSha256: options.storeSha256 }
}
/** Waits for the statement and names both files on stderr, so the operator can carry them. */
export function commandTimeExchange(path: string) {
  return {
    async exchange(request: Uint8Array) {
      const controller = new AbortController()
      const cancel = () => controller.abort()
      process.once('SIGINT', cancel)
      process.once('SIGTERM', cancel)
      try {
        return await directoryTimeExchange(path, {
          signal: controller.signal,
          onRequest: paths => printErrorAsync(`Waiting for a signed time statement\n  request:   ${paths.request}\n  statement: ${paths.statement}`),
        }).exchange(request)
      }
      finally {
        process.off('SIGINT', cancel)
        process.off('SIGTERM', cancel)
      }
    },
  }
}
export function storeCommandClock(options: { trustedSystemClockSource?: unknown, timeExchange?: unknown }) {
  if (typeof options.timeExchange === 'string' && options.trustedSystemClockSource === undefined) return commandTimeExchange(options.timeExchange)
  if (typeof options.trustedSystemClockSource !== 'string' || options.timeExchange !== undefined) throw new Error('Exactly one of a trusted system clock source and a signed time exchange required')
  return { source: options.trustedSystemClockSource, read: () => new Date() }
}
export function timeAuthorityOption(value: unknown) {
  if (value !== undefined && typeof value !== 'string') throw new Error('Invalid time authority')
  return value
}
export function hostTrialCommandOptions(options: { enrollment?: unknown, enrollmentSha256?: unknown, storeSha256?: unknown, repository?: unknown, trustedSystemClockSource?: unknown, timeExchange?: unknown, project?: unknown }, directory: string) {
  if (typeof options.repository !== 'string' || typeof options.project !== 'string') throw new Error('Explicit repository and trusted project required')
  return { ...storeCommandReference(options, directory), repository: options.repository, project: options.project, clock: storeCommandClock(options) }
}
export async function storeCommandFailure() {
  process.exitCode = 1
  await printErrorAsyncSafe('Runtime update store unavailable: invalid trust, clock, state or storage failure')
}
export async function timeAuthorityCommandFailure() {
  process.exitCode = 1
  await printErrorAsyncSafe('Time authority command failed: invalid key, request, uncertainty or output path')
}

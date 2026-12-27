import { runIsolatedBun } from './spawn-isolated'

/** Real metadata qualification, reusable by a controlled Linux namespace entrypoint. */
export async function qualifyPurgeMetadata(options: { requirePositive?: boolean } = {}) {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-purge-metadata-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/purge-metadata.ts`,
    args: options.requirePositive ? ['--require-positive'] : [],
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  return { code: code ?? 1, stdout, stderr, timedOut, positiveQualified: !timedOut && stdout.includes('PASS actual awaited native metadata retirement removed receipt scope grants and tombstone') }
}

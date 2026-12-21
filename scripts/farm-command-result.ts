interface CommandResult {
  status: number | null
  signal: string | null
  stdout: string | null
  stderr: string | null
  error?: NodeJS.ErrnoException
}

type Entry = 'buddy' | 'drone'

// Keep argv, child output and OS messages out of qualification logs. Reports
// and input paths can identify participants even when the command fails.
export function checkFarmExit(entry: Entry | 'browser', command: string, expected: number, result: CommandResult, elapsedMs: number) {
  const fail = (reason: string): never => {
    const code = result.error?.code
    const context = [
      entry, /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(command) ? command : 'unknown-command',
      Math.round(elapsedMs) + ' ms', 'expected=' + expected, 'status=' + result.status,
      'signal=' + (result.signal ?? 'none'), 'error=' + (code && /^[A-Z0-9_]+$/.test(code) ? code : result.error ? 'unknown' : 'none'),
      ...(entry === 'browser' ? ['stdio=inherited'] : [
        'stdoutBytes=' + Buffer.byteLength(result.stdout ?? ''), 'stderrBytes=' + Buffer.byteLength(result.stderr ?? ''),
      ]),
    ]
    throw new Error(context.join(' ') + ' (' + reason + ')')
  }
  if (result.error || result.signal || result.status !== expected) fail('command failed')
  return fail
}

export function farmCommandResult(entry: Entry, command: string, expected: 0 | 2, result: CommandResult, elapsedMs: number) {
  const fail = checkFarmExit(entry, command, expected, result, elapsedMs)
  if (result.stderr !== '') fail('unexpected stderr')
  const text = result.stdout ?? ''
  let report
  try { report = JSON.parse(text) }
  catch { return fail('invalid JSON') }
  if (command === 'mapping:simulate' || command === 'mapping:plan') {
    if (text !== JSON.stringify(report, null, 2) + '\n') fail('invalid mapping framing')
  }
  else if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) fail('invalid report framing')
  return report
}

import { readBoundedBytes } from '../shared/browser-files'
import { diagnosticLimits } from './types'
import { decodeDiagnosticsBytes, parseDiagnosticsJournal } from './journal'
/** The selected file stays in this tab. No upload, telemetry transport or persistent browser storage. */
export async function loadDiagnosticFile(file: Pick<File, 'size' | 'text'> & Partial<Pick<File, 'arrayBuffer'>>) {
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > diagnosticLimits.fileBytes) throw new RangeError('Choose a diagnostic journal up to 4 MiB')
  const text = typeof file.arrayBuffer === 'function'
    ? decodeDiagnosticsBytes(new Uint8Array(await readBoundedBytes(file as File, diagnosticLimits.fileBytes, () => { throw new RangeError('Choose a diagnostic journal up to 4 MiB') })))
    : await file.text()
  return parseDiagnosticsJournal(text)
}

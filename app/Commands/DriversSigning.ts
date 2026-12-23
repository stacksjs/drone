import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { createSigningStore, openSigningStore, readSigningKey } from '../../resources/functions/drone/drivers/signing-store'

const actions = ['create', 'status', 'rotate', 'retire', 'export'] as const

export default defineCommand({
  name: 'drivers:signing <action> <store>',
  description: 'Create, inspect, rotate, retire or export a MAVLink signing key without contacting a vehicle',
  options: {
    '--key <path>': 'Import an existing private key file when creating or rotating. A random key is generated otherwise',
    '--output <path>': 'New private file for an exported key',
  },
  async handle(options, action, store) {
    try {
      if (!actions.some(name => name === action)) throw new TypeError(`Choose ${actions.join(', ')}`)
      if (options.key !== undefined && action !== 'create' && action !== 'rotate') throw new TypeError('Import a key only when creating or rotating')
      if ((action === 'export') !== (typeof options.output === 'string')) throw new TypeError('Export requires one new output file, and no other action accepts it')
      const key = options.key === undefined ? undefined : readSigningKey(String(options.key))
      if (action === 'create') createSigningStore(store, key)
      const opened = openSigningStore(store)
      try {
        if (action === 'rotate') opened.rotate(key)
        if (action === 'retire') opened.retire()
        if (action === 'export') opened.exportKey(String(options.output))
        await printAsync(JSON.stringify(opened.status(), null, 2))
      }
      finally { opened.close() }
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(error instanceof Error ? error.message : String(error)) }
      catch { /* Preserve exit 1 when the diagnostic pipe also fails. */ }
    }
  },
})

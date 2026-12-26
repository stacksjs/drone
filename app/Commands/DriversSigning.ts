import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { createSigningStore, openSigningStore, readSigningKey } from '../../resources/functions/drone/drivers/signing-store'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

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
      const keyPath = optionalStringOption(options.key, 'Supply a single --key file path')
      const outputPath = optionalStringOption(options.output, 'Export requires one new output file, and no other action accepts it')
      if (keyPath !== undefined && action !== 'create' && action !== 'rotate') throw new TypeError('Import a key only when creating or rotating')
      if ((action === 'export') !== (outputPath !== undefined && outputPath.length > 0)) throw new TypeError('Export requires one new output file, and no other action accepts it')
      const key = keyPath === undefined ? undefined : readSigningKey(keyPath)
      if (action === 'create') createSigningStore(store, key)
      const opened = openSigningStore(store)
      try {
        if (action === 'rotate') opened.rotate(key)
        if (action === 'retire') opened.retire()
        if (action === 'export') opened.exportKey(outputPath!)
        await printAsync(JSON.stringify(opened.status(), null, 2))
      }
      finally { opened.close() }
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})

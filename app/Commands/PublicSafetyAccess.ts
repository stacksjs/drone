import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseStrictPositiveInt, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'public-safety:access <user-id>',
  description: 'Grant local native incident access and save a short-lived token privately for an existing account',
  options: {
    '--mode <name>': { description: 'read or coordinate; incident membership still governs every request', default: 'read' },
    '--create-incidents': { description: 'Explicit platform permission to create incidents, requires coordinate mode', default: false },
    '--minutes <n>': { description: 'Token lifetime in whole minutes, 1..60', default: '30' },
    '--output <directory>': 'Required new private directory for token.json',
  },
  async handle(options, userId) {
    try {
      const parsedUserId = parseStrictPositiveInt(userId, 'Provide a numeric user ID, whole token minutes and --output')
      const parsedMinutes = parseStrictPositiveInt(options.minutes ?? '30', 'Provide a numeric user ID, whole token minutes and --output')
      const mode = requireStringOption(options.mode ?? 'read', 'Provide a numeric user ID, whole token minutes and --output')
      const output = requireStringOption(options.output, 'Provide a numeric user ID, whole token minutes and --output')
      // Buddy has already selected this application and its database. Keep native ORM/auth
      // discovery out of the standalone simulator binary and browser entrypoints.
      const { provisionIncidentAccess } = await import('../../resources/functions/drone/public-safety/access/provision')
      const report = await provisionIncidentAccess({ userId: parsedUserId, mode: mode as 'read' | 'coordinate', createIncidents: options.createIncidents, minutes: parsedMinutes, output })
      await printAsync(JSON.stringify(report, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof TypeError ? error.message : 'Incident access provisioning failed'); process.exitCode = 1 }
  },
})

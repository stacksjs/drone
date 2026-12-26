import process from 'node:process'
import { schedule } from '@stacksjs/scheduler'

let shutdownRegistered = false
let shutdownStarted = false

/**
 * **Scheduler**
 *
 * Define your scheduled tasks here. Jobs, actions, and shell commands
 * can all be scheduled with a fluent, expressive API.
 *
 * @see https://docs.stacksjs.com/scheduling
 */
export default function (): void {
  if (!shutdownRegistered) {
    shutdownRegistered = true
    const shutdown = () => {
      if (shutdownStarted) return
      shutdownStarted = true
      schedule.gracefulShutdown()
        .then(() => { process.exitCode = 0 })
        .catch(() => { process.exitCode = 1 })
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  }
  // Run the Inspire job every hour. An example, so it ships commented out
  // like the others: live, it put an always-on scheduler daemon on every
  // deploy of every new app, and `buddy new --minimal` (which removes
  // app/Jobs) left it naming a job that no longer exists.
  // schedule.job('Inspire').hourly().setTimeZone('America/Los_Angeles')

  // Run a custom action every five minutes
  // schedule.action('CleanupTempFiles').everyFiveMinutes()

  // Run a shell command daily at midnight
  // schedule.command('echo "Daily maintenance complete"').daily()
}

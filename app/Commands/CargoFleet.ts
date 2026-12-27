import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { cargoCarrierFailureKinds, cargoFleetScenarios, cargoFleetSummary, simulateCargoFleet, simulateCargoFleetFailure } from '../../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

/** Reads `source:kill:12500`: which carrier fails, how, and when in milliseconds. */
function parseFailure(value: string) {
  const [, carrier, kind, atMs] = /^(source|receiver):([a-z-]+):(\d{1,6})$/.exec(value) ?? []
  return { carrier, kind, atMs: atMs === undefined ? Number.NaN : Number(atMs) }
}

export default defineCommand({
  name: 'cargo:fleet',
  description: 'Run two owned modeled carriers through one finite station and captured intake, without physical dispatch',
  options: {
    '--scenario <name>': { description: cargoFleetScenarios.join(', '), default: 'nominal' },
    '--fail <carrier:kind:ms>': { description: `Fail one carrier during the nominal handover, for example source:kill:12500. Kinds: ${cargoCarrierFailureKinds.join(', ')}` },
    '--inspect': { description: 'Weigh every place afterwards and report where the parcel is', default: false },
  },
  async handle(options) {
    try {
      if (options.fail !== undefined && options.scenario !== 'nominal') throw new TypeError('cargo-fleet-failure')
      const run = options.fail === undefined ? simulateCargoFleet({ scenario: options.scenario }) : simulateCargoFleetFailure(parseFailure(String(options.fail)))
      const summary = { ...cargoFleetSummary(run), ...(options.inspect ? { reconciliation: reconcileCargoCustody(run, inspectCargoFleet(run)) } : {}) }
      if (summary.status !== 'completed') process.exitCode = 2
      const wire = JSON.stringify(summary)
      if (Buffer.byteLength(wire) + 1 > 16384) throw new RangeError('cargo-fleet-output-limit')
      await printAsync(wire)
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cargo fleet simulation unavailable: invalid scenario, execution or output failure')
    }
  },
})

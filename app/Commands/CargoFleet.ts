import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { cargoCarrierFailureKinds, cargoFleetScenarios, cargoFleetSummary, cargoReceiptFaultKinds, simulateCargoFleet, simulateCargoFleetFaults } from '../../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

/** Reads `source:kill:12500`: which carrier fails, how, and when in milliseconds. */
function parseFailure(value: string) {
  const [, carrier, kind, atMs] = /^(source|receiver):([a-z-]+):(\d{1,6})$/.exec(value) ?? []
  return { carrier, kind, atMs: atMs === undefined ? Number.NaN : Number(atMs) }
}
/** Reads `intake:foreign` or `delivery:late:400`: which receipt goes wrong, how, and how late in milliseconds. */
function parseReceipt(value: string) {
  const [, transfer, kind, delayMs] = /^(station|intake|delivery):([a-z]+)(?::(\d{1,5}))?$/.exec(value) ?? []
  return { transfer, kind, delayMs: Number(delayMs ?? 0) }
}

export default defineCommand({
  name: 'cargo:fleet',
  description: 'Run two owned modeled carriers through one finite station and captured intake, without physical dispatch',
  options: {
    '--scenario <name>': { description: cargoFleetScenarios.join(', '), default: 'nominal' },
    '--fail <carrier:kind:ms>': { description: `Fail a carrier during the nominal handover, for example source:kill:12500, or two separated by a comma. Kinds: ${cargoCarrierFailureKinds.join(', ')}` },
    '--receipt <transfer:kind[:ms]>': { description: `Spoil one receipt of the nominal handover, for example delivery:late:400. Transfers: station, intake, delivery. Kinds: ${cargoReceiptFaultKinds.join(', ')}` },
    '--inspect': { description: 'Weigh every place afterwards and report where the parcel is', default: false },
  },
  async handle(options) {
    try {
      const { scenario, fail, receipt } = options
      const spoiled = fail !== undefined || receipt !== undefined
      if (spoiled && scenario !== 'nominal') throw new TypeError('cargo-fleet-arguments')
      const run = spoiled
        ? simulateCargoFleetFaults({ failures: fail === undefined ? [] : String(fail).split(',').map(parseFailure), receipt: receipt === undefined ? null : parseReceipt(String(receipt)) })
        : simulateCargoFleet({ scenario })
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

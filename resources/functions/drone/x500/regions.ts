export type X500RegionId = 'us' | 'eu-de'

export interface X500RegionProfile {
  readonly id: X500RegionId
  readonly label: string
  readonly sikRadioBand: string
  readonly elrsDomain: string
  readonly powerMains: string
  readonly complianceItems: readonly string[]
  readonly keyWarning: string
}

export const x500RegionProfiles: Readonly<Record<X500RegionId, X500RegionProfile>> = Object.freeze({
  us: Object.freeze({
    id: 'us',
    label: 'United States (FCC / FAA)',
    sikRadioBand: '915 MHz SiK V3 100 mW telemetry radio (Holybro SKU 17013)',
    elrsDomain: '2.4 GHz ExpressLRS FCC firmware (RadioMaster Pocket M2 + ER6 SBUS)',
    powerMains: '120 V US plug for Pi 27 W USB-C bench supply and ISDT 608AC charger',
    complianceItems: [
      'FAA aircraft registration required (X500 all-up weight ~1.7 kg is above 250 g).',
      'FAA TRUST certificate for recreational flight (or Part 107 for commercial/non-recreational use).',
      'FAA-accepted Broadcast Remote ID module verified on uasdoc.faa.gov (unless flying at a FRIA).',
      'Maintain visual line of sight (VLOS), airspace authorization (LAANC), and altitude limits.',
    ],
    keyWarning: 'Do not use a 915 MHz SiK radio in Germany/EU without authorization; keep US (915 MHz) and EU (433 MHz) radios separate.',
  }),
  'eu-de': Object.freeze({
    id: 'eu-de',
    label: 'Germany / EU (CE / LBA / EASA)',
    sikRadioBand: '433 MHz SiK V3 telemetry radio (Holybro SKU 17012, EU ISM band)',
    elrsDomain: '2.4 GHz ExpressLRS EU LBT (Listen-Before-Talk) firmware on Pocket + ER6',
    powerMains: '230 V Type F Schuko / Europlug for Pi 27 W USB-C bench supply and ISDT 608AC charger',
    complianceItems: [
      'LBA (Luftfahrt-Bundesamt) operator registration (e-ID) plus fireproof e-ID plate on the X500 frame.',
      'Mandatory German drone liability insurance (Drohnen-Haftpflichtversicherung) before any outdoor flight.',
      'EU Kompetenznachweis A1/A3 (homebuilt ~1.7 kg aircraft flies in Open Category A3: >= 150 m from residential, commercial and recreational areas).',
      'Check DIPUL (digital-plattform-unbemannte-luftfahrt.de) for German geographic flight zones before takeoff.',
    ],
    keyWarning: 'Order the 433 MHz X500/SiK variant and EU LBT ELRS firmware for Germany; 915 MHz ISM radios are not permitted in the EU.',
  }),
})

export function formatX500RegionGuide(region: X500RegionId): string {
  if (!Object.hasOwn(x500RegionProfiles, region)) {
    throw new RangeError(`Unsupported region: expected ${Object.keys(x500RegionProfiles).join(' or ')}`)
  }
  const profile = x500RegionProfiles[region]
  return [
    `Holybro X500 v2 Regional Hardware & Compliance Checklist: ${profile.label}`,
    '',
    'Hardware variants:',
    `  Telemetry radio: ${profile.sikRadioBand}`,
    `  RC link:         ${profile.elrsDomain}`,
    `  Mains power:     ${profile.powerMains}`,
    '',
    'Before outdoor flights:',
    ...profile.complianceItems.map((item, i) => `  ${i + 1}. ${item}`),
    '',
    `Important: ${profile.keyWarning}`,
  ].join('\n')
}

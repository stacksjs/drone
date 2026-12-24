/** Who is responsible for searching each sector. Never vehicle control, and no location of a person. */
export const sectorProfile = 'incident-sector-responsibility-v1' as const
export const sectorCommands = ['offer', 'withdraw', 'revoke', 'resume-search', 'accept', 'decline', 'release', 'report', 'find', 'contact'] as const
export type SectorCommandKind = typeof sectorCommands[number]
export interface SectorOpenInput {
  requestId: string
  /** Chance that the subject is in each configured sector. The rest is outside them. */
  chances: { sectorId: string, chance: number }[]
  contactTimeoutSeconds: number
  offerSeconds: number
  maxSectorsPerMember: number
}
/** `basis` is the last change the person saw, so a decision never lands on a newer owner or offer. */
export type SectorCommandInput = { requestId: string } & (
  | { kind: 'offer', sectorId: string, basis: number, recipientUserId: number, recipientMembershipVersion: number }
  | { kind: 'withdraw' | 'revoke' | 'accept' | 'decline' | 'release' | 'find', sectorId: string, basis: number }
  | { kind: 'report', sectorId: string, basis: number, coverage: number }
  | { kind: 'resume-search', basis: number }
  | { kind: 'contact' }
)
export interface SectorHolder {
  mine: boolean
  /** Null for members who are neither this person, the coordinator nor the evidence custodian. */
  userId: number | null
}
export interface SectorRow {
  id: string
  basis: number
  status: 'unassigned' | 'offered' | 'assigned' | 'out-of-contact' | 'membership-ended' | 'find-reported'
  owner: SectorHolder | null
  offer: SectorHolder & { expiresAt: string } | null
  chance: number
  coverage: number
  detected: number
  remainingChance: number
  actions: Exclude<SectorCommandKind, 'resume-search' | 'contact'>[]
}
export interface SectorBoard {
  profile: typeof sectorProfile
  opened: boolean
  actions: { canOpen: boolean, canResumeSearch: boolean, canCheckIn: boolean }
  settings: { contactTimeoutSeconds: number, offerSeconds: number, maxSectorsPerMember: number } | null
  findUnderReview: boolean
  findBasis: number | null
  successChance: number
  outsideChance: number
  sectors: SectorRow[]
  events: number
  coverageMeasured: false
  vehicleControl: false
}
export interface SectorReceipt { sequence: number, replayed: boolean, board: SectorBoard }

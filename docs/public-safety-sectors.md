# Sector responsibility for signed-in members

The incident coordinator can open a board that records who is responsible for searching each
configured sector. Members accept, report and give up sectors under their own account. The board
records responsibility only. It does not control a vehicle, and it is not coordination of the
incident itself, which moves through the [coordination handover](public-safety-handover.md).

The rules are those of the [sector ledger](public-safety.md#sector-responsibility). This page covers
what signing in adds.

## Who can do what

| Person | Actions |
| --- | --- |
| Current coordinator | Open the board, offer, withdraw, revoke, resume the search after a find |
| Member named in an offer | Accept or decline it |
| Member responsible for a sector | Report coverage, report a find, give up the sector |
| Any member who has been offered a sector | Check in |
| Every active member | Read the board |

- **Actor:** the account comes from the credential. No request can name another actor.
- **Recipient:** an offer names an active member and their membership version. The recipient must be
  eligible for the platform and cannot be the coordinator.
- **Membership:** responsibility belongs to one membership version. When a member is removed or
  changes role, their sectors show `membership-ended` until the coordinator decides. Joining again
  restores nothing.
- **Privacy:** the coordinator, the evidence custodian and the person concerned see account IDs.
  Other members see that a sector is held, not by whom.

## Opening the board

The coordinator gives the chance that the subject is in each configured sector. The chances may add
up to less than 1; the rest is outside every sector. The contact timeout (60 to 3600 s), offer
lifetime (30 to 1800 s) and most sectors per member (1 to 8) are set at the same time. A board opens
once and its settings cannot be changed.

## Decisions on current information

Each sector has a `basis`, the audit sequence of its last change. Every sector command sends the
`basis` the person saw, and the server answers 409 if the sector has changed since. A coordinator
therefore cannot revoke a member who accepted a moment ago without seeing that first. Resuming the
search names the exact find in the same way. A check-in changes no sector and needs no `basis`.

Nothing is reassigned automatically. Lost contact is shown, and the coordinator decides.

## Effect on synthetic execution

Without a board, [synthetic execution](public-safety-execution.md) works as before. Once a board is
open, only the member responsible for the incident's selected sector can start a run. They must also
be in contact, with no find under review. Losing the sector during a run stops it with
`authority-unavailable`. A finished run can still be saved to the source catalog, because the
recording was made while the member was responsible.

## HTTP

All paths start with `/api/public-safety/incidents/{incident}`.

| Method | Path | Body |
| --- | --- | --- |
| GET | `/sectors` | None |
| POST | `/sectors/open` | `requestId`, `chances`, `contactTimeoutSeconds`, `offerSeconds`, `maxSectorsPerMember` |
| POST | `/sectors/change` | `requestId`, `kind` and the fields of that kind |

| `kind` | Other fields |
| --- | --- |
| `offer` | `sectorId`, `basis`, `recipientUserId`, `recipientMembershipVersion` |
| `withdraw`, `revoke`, `accept`, `decline`, `release`, `find` | `sectorId`, `basis` |
| `report` | `sectorId`, `basis`, `coverage` (above 0, at most 10) |
| `resume-search` | `basis`, the board's `findBasis` |
| `contact` | None |

A new command returns 201. Repeating the same request ID with the same content from the same account
returns 200 and applies nothing. Any other use of that ID is a 409. Commands need the
`public-safety:coordinate` token ability and an active incident.

## Storage

Each event is one row in the incident audit, `sector-board-opened` or `sector-board-changed`. There
is no second copy of the state: every read replays the rows, and a row that no longer applies refuses
the board instead of guessing. The rows follow the incident's retention and are removed by
[accepted local purge](public-safety-purge.md) with the rest of its audit.

An incident holds at most 1000 sector events and 32 membership versions. Check-ins, reports and
answers to offers stop at 900 so the coordinator can still withdraw, revoke or resume, and members
can still give up a sector.

## Limits

- Coverage is what a member reports. Nothing here measures it or derives it from imagery.
- The board covers sectors in one incident configuration. It does not plan sorties.
- Tests use synthetic accounts and incidents. No field search, team or legal authority is qualified.
  That work stays in [issue #23](https://github.com/stacksjs/drone/issues/23).

# Runtime trust and signed image staging

Issue [#9](https://github.com/stacksjs/drone/issues/9) now has offline signed-image
staging, independent candidate verification, protected initial trust enrollment
and a persistent host metadata protocol with protected image preparation. The host
coordinator also retains image slots and observes owned neutral runtime health for
confirmation and fresh-policy rollback. Board installation/boot recovery remains part of the full coordinator. Physical
deployment is disabled.

## Explicit trust and policy

Enroll an initial TUF `root.json` and its SHA-256 through an independent trusted
channel. Do not calculate a pin from an untrusted bundle and call it trusted.
The release floor must likewise come from externally trusted release policy.
Every staging or candidate-inspection invocation requires the root pin, exact
target, expected bench platform and positive minimum release sequence. There are
no permissive defaults.

```sh
./buddy updates:stage /path/to/offline-repository \
  --trusted-root /path/to/enrolled/root.json \
  --root-sha256 "$ENROLLED_ROOT_SHA256" \
  --target runtime/pico2-bench.bin --platform pico2-neutral-bench-v1 \
  --minimum-release-sequence 7 --output /path/to/new-candidate

./buddy updates:inspect /path/to/new-candidate \
  --root-sha256 "$ENROLLED_ROOT_SHA256" \
  --target runtime/pico2-bench.bin --platform pico2-neutral-bench-v1 \
  --minimum-release-sequence 7
```

The same commands are registered in the [compiled standalone CLI](runtime.md).
Run them as offline maintenance work, separately from a control-loop process.
The implementation requires a POSIX filesystem and bounded regular files.
Parent directories must already exist. An output directory must be new and
separate from the source repository; existing candidates are never overwritten.
Repository/candidate directories must belong to the invoking user and must not
be group/world writable. Their parent paths must also be protected against
replacement by other users. Same-user privileged filesystem mutation is outside
the protection model; this is not an adversarial-filesystem sandbox.

## Protected initial trust enrollment

Store the independently authenticated root and explicit policy in a new private
directory with native Buddy or the compiled CLI:

```sh
./buddy updates:enroll --trusted-root /path/to/enrolled/root.json \
  --root-sha256 "$ENROLLED_ROOT_SHA256" \
  --target runtime/pico2-bench.bin --platform pico2-neutral-bench-v1 \
  --minimum-release-sequence 7 --output /path/to/new-trust

./buddy updates:trust /path/to/new-trust \
  --enrollment-sha256 "$INDEPENDENTLY_RETAINED_ENROLLMENT_SHA256"
```

Retain the returned `enrollmentSha256` through your trusted configuration or
backup channel. Readback requires that independent expected hash; a hash taken
from the same untrusted directory does not establish trust. The record binds a
random enrollment identity, exact root hash/version and copied release policy.
Readback checks the actual root bytes, schema, policy and root self-signatures.

Enrollment creates `root.json` and a final `enrollment.json` record, using an
exclusive 0700 directory and 0600 files. The directory and immediate parent must
be owned and protected from other principals' writes; higher parent paths must
also be protected against replacement. Existing, partial or corrupt enrollments
are preserved and rejected. Files/directories are synced, but the record is a
logical completion marker, not proof of physical power-loss durability. A command
can fail after creating the record, including if output fails. Preserve those
files and independently verify the record before relying on them.

The result reports `metadataState: "initial-root-only"`,
`metadataRefreshPerformed: false`, `firmwareSelectionPerformed: false` and
`physicalDeploymentAllowed: false`. An authenticated expired initial root may be
enrolled for later sequential rotation; this does not make an expired final root
valid for a repository refresh. No refresh or network operation runs here.

Keep this immutable anchor separate from an SDK working cache. The current SDK
writes cache files in place; a host write-limit probe truncated its cached root.
Never refresh against the enrollment directory. Staging/inspection still require
their explicit policy and do not load or advance this enrollment automatically.
The metadata-store functions below retain verified metadata/release floors.
A lost root key has [its own procedure](#replace-a-store-after-losing-its-root-key).
Board image/install/boot qualification remains in [issue #42](https://github.com/stacksjs/drone/issues/42).
The host coordinator below adds protected image preparation and observed known-good slots.
Do not discard or re-enroll over failed state to reset a security floor.

## Persistent host metadata protocol

Initialize a separate new private directory and retain its returned `storeSha256`
independently, alongside the enrollment pin:

```sh
./buddy updates:store-init --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --output /path/to/new-store

./buddy updates:store /path/to/new-store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256"

./buddy updates:refresh /path/to/new-store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256" \
  --repository /path/to/offline-repository \
  --trusted-system-clock-source operator-managed-utc-clock

./buddy updates:recover /path/to/new-store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256"
```

Native Buddy and the copied standalone CLI use the same functions under
`resources/functions/drone/updates/store.ts`. The independent store pin binds an
immutable identity to the authenticated enrollment. It is not a hash of the
mutable database or a candidate receipt. Wrong pins, existing initialization
outputs, missing/corrupt files, foreign schemas, unexpected entries, symlinks,
extra hard links and unsafe ownership/permissions fail closed. Existing files
are never recreated as a way to recover a floor. See the
[protocol decision](adr/0028-runtime-trust-store.md).

`writer.sqlite` holds a transaction across awaited work. `state.sqlite` commits
each input and accepted metadata prefix independently while that writer is
excluded. The exact schema, application ID and version are checked before
configuration that could rewrite a foreign database's format. Both connections
require DELETE journals, FULL synchronous commits and configuration readback.
SQLite and directory sync evidence concerns this host, not electrical power loss.

An attempt records its base generation, clock source and fixed start time. Before
the SDK receives an input, its bounded bytes or missing-file response are committed
and read back. The awaited SDK observer commits accepted metadata before its
private cache write. Later verification, compatibility or output failure does not
discard that prefix. Working caches are separate disposable temporary directories.
Progress-callback rejection aborts refresh and preserves its original cause. A
callback's HTTP error cannot stand in for an absent repository file.
`generation` and `retainedMetadataRecords` describe the append-only metadata history;
status lists the active roles and the latest attempt.

The global `releaseFloor` starts with enrolled policy and advances from the selected
compatible target's verified signed declaration. Refresh verifies metadata and
declared compatibility; it does not download or authenticate the actual image
bytes. An attempt marked `verified` means this metadata operation completed. It
does not mean an image is staged, installed, booted or confirmed healthy. Existing
`updates:stage` and `updates:inspect` remain standalone and still report
`trustStatePersisted: false`. The protected `updates:prepare` path below shares
that candidate file format and actual-image readback verification.

Timestamp or snapshot authority rotation, authenticated through sequential root
metadata, creates a new active epoch and invalidates both working-cache entries.
Historical epochs remain in the database. A test changes only the snapshot key,
keeps the timestamp key, accepts metadata counters dropping from 100 to 1 under
the new authority, and still rejects a release below the global release floor.
Changing only the root signing key does not reset active role floors.

### Clock and interrupted attempts

The function interface requires a `RuntimeUpdateClock` with a source label and
`read(): Date`. The adapter must obtain independently trusted current wall time;
there is no repository-supplied time or default adapter. Read once, copy that
instant, and reject a decrease from the persisted clock floor. The native command
uses the system UTC clock only with the explicit source option above. That name
is an audit label, not an attestation that the system clock is synchronized or
protected. Configure and verify that trust externally before invoking it, or use
[signed time](#signed-time) instead. Hardware clock/storage rollback protection remains a
separate requirement. Control-loop freshness keeps its own monotonic clock.

A pending or maintenance attempt blocks another refresh. Recovery reconstructs
its exact base cache, replays only durable inputs at the recorded historical time,
and compares every earlier accepted observation with its committed bytes. It can
finish at an owned pre-delivery end-of-recorded-input marker, or after complete
verification followed by a known rejection from our explicit manifest policy.
The latter retains all metadata and the release floor without crediting a rejected
release. Signature, crypto, input-integrity, persistence and unknown SDK errors do
not become permission to discard a journal: they remain maintenance conditions.
No automatic repair for those conditions or corrupt state is supplied yet.
Preserve the directory for investigation.

Recovery can advance floors from a previously journaled valid input that never
reached the SDK before interruption. Its `recovered` status never authorizes an
image; a new trusted-current-time verification is required. Host tests perform
actual SIGKILL cuts after input and metadata commits, observe SQLITE_BUSY from a
competing process, restart and retain the timestamp before a fresh refresh. These
cuts do not cover every write/sync boundary or actual physical power loss.

The metadata format is bounded to 256 attempts, 10,000 metadata advances and a 128 MiB
state database. Each attempt allows 64 inputs, 32 MiB of metadata and 512 KiB per
file. Exhaustion fails closed; history is not automatically deleted or compacted.
[Move a full store](#move-a-full-store) to continue. [Owned host slots](#owned-host-slots-and-observed-health)
below add durable host roles and observed boot/session health. Physical board
selection, boot health and recovery still require their separate qualification.

### Signed time

A store can pin a time authority, an independent machine whose clock you trust. It then accepts no other
clock. Create the key on that machine and keep it there:

```sh
./buddy updates:time-key --output /path/to/authority.pem
```

Give the printed `publicKey` to `updates:store-init`, `updates:move` or `updates:replace` as
`--time-authority`. From then on, use `--time-exchange` instead of `--trusted-system-clock-source`:

```sh
./buddy updates:refresh /path/to/store \
  --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" \
  --repository /path/to/repository \
  --time-exchange /path/to/private-directory
```

The command writes a request there, prints both file names and waits up to ten minutes. Bring the request
to the authority, sign it and bring the statement back:

```sh
./buddy updates:time-sign /path/to/request.json \
  --key /path/to/authority.pem \
  --uncertainty-ms 500 \
  --output /path/to/statement.json
```

If you copy the statement yourself, copy it under another name first and then rename it. The uncertainty is
the largest error of the authority's clock. A library caller passes `{ exchange }` as its clock and can use
any transport.

Each request is answered once. The time it took counts as possible age, so carry it quickly. A host that
sleeps or changes its clock during the exchange has to ask again.

**Repair a clock floor that is ahead.** A wrong clock can leave a floor in the future, and every correct
time is then refused. Move the store with signed proof:

```sh
./buddy updates:move /path/to/store \
  --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" \
  --output /path/to/next-store \
  --acknowledge-closed-store \
  --time-authority "$TIME_AUTHORITY" \
  --repair-clock-floor \
  --time-exchange /path/to/private-directory
```

This fails unless the signed time is before the floor. `clockRepair` in the status of the new store shows
the old floor and its proof. `tests/unit/updates-time.test.ts` covers replayed, altered and foreign
statements, a changed host clock, the repair and all commands. See the
[decision](adr/0039-signed-update-time.md).

### Explicit maintenance continuation

A corrected repository does not make an earlier rejected input valid. If ordinary
`updates:recover` cannot finish, explicitly retain that unresolved attempt and
require a new full signed metadata verification:

```sh
./buddy updates:maintain /path/to/store \
  --enrollment /path/to/trust \
  --enrollment-sha256 "$INDEPENDENTLY_RETAINED_ENROLLMENT_SHA256" \
  --store-sha256 "$INDEPENDENTLY_RETAINED_STORE_SHA256" \
  --attempt "$EXACT_UNRESOLVED_ATTEMPT_ID" \
  --acknowledge-unresolved-inputs \
  --repository /path/to/corrected-offline-repository \
  --trusted-system-clock-source operator-managed-utc-clock
```

The same command is in the standalone CLI. It requires the exact active attempt
and explicit acknowledgement, and retains the original phase, inputs, accepted
metadata and security floors. It does not mark the earlier failure recovered or
invalid. Public store status exposes `maintenanceHandoffs`; each entry includes
the predecessor's bounded input digest/counts, unchanged outcome, successor ID
and committed starting generation. The latest `attempt` also exposes its input
digest/counts and accepted metadata count.

Format 4 adds the handoff and new pending attempt atomically. Existing formats
1/2/3 migrate without resetting their independent store identity or security
history. The writer database remains format 1. Older readers reject format 4
before rewriting either database. A pending or rejected successor blocks normal
updates. Historical recovery acts on the active successor only; another explicit
continuation can retain it and start a further successor within the same bounded
history. No handoff deletes, reclassifies or silently drops earlier evidence.

Fresh verification starts at the latest committed root, role epochs and floors.
Unverified predecessor input stays retained and is not automatically replayed by
this operation. New root continuity and every current-policy check still apply.
The command does not download an image, change slot roles or confirm health.
An active candidate or interrupted host slot still needs its ordinary explicit
retirement or exact-slot abandonment before a replacement can proceed.
Subsequent selection and rollback still require their own current verification
and observed runtime session. Existing known-good files remain retained.

This supports corrected metadata and authenticated key rotation through existing
root continuity. It cannot [replace a lost root](#replace-a-store-after-losing-its-root-key), [reduce an erroneous clock floor](#signed-time),
repair corrupt history or authorize expired/revoked images. Those maintenance and
physical acceptance gates remain open. See the
[continuation decision](adr/0032-runtime-maintenance-continuations.md).

## Replace a store after losing its root key

A store cannot approve a new root on its own. Create a new root with new keys for every role, check it
through a channel you trust and enroll it with `updates:enroll`. Then close the old store:

```sh
./buddy updates:replace /path/to/old-store \
  --enrollment /path/to/old-trust \
  --enrollment-sha256 "$OLD_ENROLLMENT_SHA256" \
  --store-sha256 "$OLD_STORE_SHA256" \
  --new-enrollment /path/to/new-trust \
  --new-enrollment-sha256 "$NEW_ENROLLMENT_SHA256" \
  --output /path/to/new-store \
  --acknowledge-replaced-trust
```

Keep the `storeSha256` it prints as the pin of the new store. The library function is
`replaceRuntimeTrustStore`.

- The new store starts at the higher of the two release floors and at the old clock floor.
- The new root must not list any key the old store ever accepted, including revoked ones. Metadata
  versions start again, so an old key could otherwise replay what it signed before.
- Run `updates:recover` first if an attempt is pending. If recovery cannot finish, name that attempt
  with `--unresolved-attempt`.
- The old store keeps its history and can still be inspected. It can never change again.
- No image or known-good slot carries over. The new store needs its own verified image and trial.

If the command is interrupted, run `updates:store` on the old store. A `successor` there is the finished
replacement with its pin. Without one, the output is unfinished, so run the command again with a new
output path.

`tests/unit/updates-replacement.test.ts` covers this, including killed processes at both commit points.
Power loss is not covered. See the [decision](adr/0037-replacement-update-stores.md).

## Move a full store

A store never deletes history, so it eventually reaches a limit. `updates:store` prints a `capacity`
with the used and allowed attempts, metadata records, candidates, host slots and database pages. Move the
store when one of them runs out:

```sh
./buddy updates:move /path/to/full-store \
  --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" \
  --output /path/to/next-store \
  --acknowledge-closed-store
```

Keep the `storeSha256` it prints as the pin of the new store. The enrollment stays the same. The library
function is `moveRuntimeTrustStore`.

- Every accepted root, the current metadata, both floors and every key accepted so far carry over.
- The installed, known-good and prepared images carry over with their records. Every copied byte is
  checked. Rolling back still needs fresh verification and a new health session.
- The old store closes with its complete history. It can be inspected, but never changed again.
- Run `updates:recover` first if an attempt is unfinished. If recovery cannot finish, name that attempt
  with `--unresolved-attempt`.
- Abandon an interrupted trial and retire an incomplete candidate first.
- A missing or damaged image stops the move. Restore it if you can. With `--acknowledge-lost-images`, its
  record moves without its bytes and the new store reports it as unavailable.

An interrupted move is handled like an interrupted replacement: look for a `successor` in the old store.

`tests/unit/updates-move.test.ts` covers a full attempt history, a database at its page limit, a real host
image that is rolled back to after the move, and killed processes at both commit points. The rows that
fill those stores are written directly. Power loss is not covered. See the
[decision](adr/0038-moved-update-stores.md).

## Protected signed-image preparation

Use the pinned store and independently trusted current clock to authenticate an
actual image into a new candidate directory:

```sh
./buddy updates:prepare /path/to/store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256" \
  --repository /path/to/offline-repository --output /path/to/new-candidate \
  --trusted-system-clock-source operator-managed-utc-clock
```

The library function is `prepareRuntimeFirmwareUpdate`. Native Buddy and the
compiled CLI use the same function. One writer lease covers metadata verification,
release-floor commit, image verification and candidate output. It uses one SDK
metadata pass with the protected cache and journal. It does not perform a second
unjournaled refresh through the standalone stager.

The signed release floor is committed before reading the image. A bad hash,
missing image or later output failure cannot reopen a release downgrade. The SDK
checks actual payload length and SHA-256 before writing, then checks the actual
written `image.bin` again. The shared candidate file writer emits the same
`stage.json` format as standalone staging only after repository files and image
readback complete. Its file helpers do not grant firmware-selection authority.

The candidate's `trust-root.json` is the currently authenticated protected root,
which can differ from the immutable enrollment root after rotation. Its metadata
archive includes protected active roles, including cached roles that this attempt
did not need to fetch again. Both consistent-snapshot filename modes are supported.
For independent standalone inspection, obtain the current root hash and release
floor from independently pinned store readback, never from a candidate receipt.
The candidate does not need to replay the entire initial root chain: the protected
store has already authenticated that chain and retains its history.

The result schema is `drone-runtime-prepared-image-v1`, with `store` status,
`candidate` declaration, `trustStatePersisted: true` and
`physicalDeploymentAllowed: false`. The nested standalone candidate declaration
still has `trustStatePersisted: false`: that portable receipt is not the protected
store or current authorization. A successful preparation authenticates these
candidate bytes at this operation's trusted time. It does not install, select,
boot or confirm them, and does not promise future trust/expiry policy will allow
selection. The owned-candidate operation below adds durable reservation records;
installed/known-good slots and current-policy revalidation before selection remain
coordinator work in #42.

Image or candidate-output failure during an attempt leaves accepted metadata and
release floors intact and marks the attempt for maintenance. `updates:recover` replays metadata only; it never
reconstructs image success or confirms an existing candidate. Preserve partial
outputs and use a new output directory for a fresh preparation after recovery.
A complete candidate marker can exist when a later callback or process failure
prevents the operation returning. Marker existence alone is not authorization.
Repository, enrollment and protocol-store directories cannot contain the candidate
output or be contained by it. Existing output directories are not overwritten.

Host tests kill actual competing-writer-excluded processes at `image-written`
and `candidate-completed` progress points. The first follows image-file sync;
the second follows the shared file writer's final marker and directory syncs.
After restart, metadata recovery retains release floor 9 and returns only a store
summary; a fresh preparation uses another new directory. These measured process
cuts do not establish every write/sync boundary, electrical power-loss behavior
or hardware anti-rollback.

## Owned candidate reservations and retirement

Use `updates:reserve` when the pinned store should own the candidate, rather than
writing a standalone output directory. Repository and enrollment directories must
remain separate from the store and cannot contain it or be contained by it.

```sh
./buddy updates:reserve /path/to/store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256" \
  --repository /path/to/offline-repository \
  --trusted-system-clock-source operator-managed-utc-clock

./buddy updates:candidates /path/to/store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256"

./buddy updates:retire /path/to/store --enrollment /path/to/trust \
  --enrollment-sha256 "$ENROLLMENT_SHA256" --store-sha256 "$STORE_SHA256" \
  --candidate "$EXACT_ACTIVE_CANDIDATE_ID"
```

The library functions are `reserveRuntimeFirmwareCandidate`,
`inspectRuntimeFirmwareCandidates` and `retireRuntimeFirmwareCandidate`. The
native Buddy commands and copied standalone commands share them. A writer lease
covers metadata verification, reservation, image output and completion. Only one
candidate can remain active; another reservation fails before starting a metadata
attempt. A fresh trusted clock and the existing protected SDK operation verify
the signed selection, then commit its release floor before image acquisition.

Reservation upgrades an exact format1 `state.sqlite` to format2 in one SQLite
transaction, adding `candidates` and a partial unique index for one active
reservation. It retains every metadata/attempt record, clock/release floor and
store identity. `writer.sqlite` stays format1, and the independently retained
`store.json` hash is unchanged. New code still reads format1 stores without
migrating them during inspection. Older binaries fail closed on format2; a
retained older executable was tested before and after upgrade, including unchanged
state and writer database hashes after its rejection. Do not downgrade or reset a
store to make an older binary operate on it. Unknown schemas remain rejected
before configuration that could rewrite their format.

Each candidate record binds a random ID, exact metadata attempt/generation and
the generated signed-stage description/hash. The record is committed as
`reserved` before image IO. Files are exclusively created under
`store/candidates/<id>` with the same actual-image verification and archive writer
as protected preparation. Only complete file, image and archive readback permits
the `prepared` record commit. A receipt cannot introduce an owned record.

`updates:candidates` returns `drone-runtime-candidates-v1`, `stateFormat`, protected
`store` status, the active `candidate`, and bounded declaration `history`. History
includes retired identities and paths; retired file integrity is not inspected.
There are at most 128 retained candidate records. Exhaustion fails closed rather
than deleting history or images. Active candidate `integrity` is:

| Value | Meaning |
| --- | --- |
| `incomplete` | The record is still reserved, even if a stage marker exists |
| `recorded-bytes-match` | Prepared image, receipt, root and archive match the owned record and its historical metadata bytes |
| `mismatch` | Available file content or layout differs from the owned candidate |
| `unavailable` | Files cannot be completely read or their protected file/directory requirements fail |

This status is a local byte check. It does not establish fresh TUF expiration,
revocation or current-policy authorization. `currentTrustValidated` and
`physicalDeploymentAllowed` remain false. No installed, booted or healthy result
is invented from a prepared record or matching files.

After an interrupted or failed operation, preserve the whole store and its
candidate files. Resolve the pending/maintenance metadata attempt with
`updates:recover` first. Recovery never promotes `reserved` to `prepared`, even
when a completed stage marker exists. A process can also stop after the prepared
record commit but before attempt completion; the record survives, while metadata
recovery still supplies no current selection authority. Missing/corrupt files
remain actionable integrity failures. Explicit retirement requires the exact
active ID and a resolved metadata attempt. It changes the record to `retired`,
retains all files/history/floors, and allows a new ID with a new directory. It does
not erase or repair the earlier artifact.

Host qualification kills actual processes after reservation, image write, stage
marker completion, prepared-record commit and retirement commit. Each cut observes
an actual competing process rejected with SQLITE_BUSY, then restarts, checks
unchanged candidate phase/floors and prepares a distinct fresh ID after explicit
recovery/retirement. It does not cover electrical power loss or actual board boot
behavior. The host slot operation below adds actual image/session confirmation.
Physical board acceptance remains required by #42.

`tests/unit/updates-storage-faults.test.ts` fails a reservation at every storage step:

- **Files.** Each directory creation, write and sync of a complete reservation fails
  in turn: ENOSPC and EIO everywhere, and EDQUOT plus a write that makes no progress
  on every write. These errors are injected. Each write must also continue after a
  short write.
- **Database.** An operating-system file size limit stops the update database at
  every page it needs to grow. SQLite sees a genuine write failure.

Every failure keeps its original error code. The release floor and metadata generation
never go down, no attempt is recorded as verified, and any reservation left behind says
`incomplete`. Explicit recovery and retirement then allow a complete fresh reservation.
A damaged maintenance handoff closes the store for reading, recovery and refresh. A lost
host slot directory is reported as `unavailable`, and rollback refuses to start from it.

The same file fails a complete host trial, from the selected slot to the verified attempt:

- **Every kind of write.** Each directory, image write, sync, database statement and commit
  fails in turn. The runtime stores 214 messages the same way, so the first, a middle and
  the last one stand for all of them.
- **One failure or lasting failure.** One run fails a single write. The other also fails every
  write after it, so the trial cannot record that it failed and stays open for
  `updates:recover` and an explicit abandon.
- **A lost reply.** Each commit is also reported as failed after it succeeded. A confirmation
  that really committed stays confirmed with its health evidence.

The known-good image changes only with a committed confirmation, and its bytes never change.
A later confirmation always needs another real run of the runtime. These errors are injected.
The [host storage cases](adr/0030-host-storage-fault-fixtures.md) cover a real short write and
a real full volume.

It also fails every directory, file write, sync, database statement and commit of a move, a
replacement, a recovery and an explicit continuation, including commits whose reply is lost. After a
failed move or replacement, either the old store is unchanged and the operation can be repeated, or the
old store names a successor that is complete. After a failed recovery or continuation, no floor is
lower and another try succeeds. These errors are injected too.

## Owned host slots and observed health

Host trials support `host-neutral-bench-v1`. Supply a trusted local source checkout
whose HEAD is the signed `sourceRevision` and whose `firmware/runtime` tree is clean.
The coordinator builds that source and runs CTest. Candidate bytes must exactly
match the resulting neutral host executable before it can run. A signed text
payload or a profile label cannot substitute for this equality check. The checkout,
compiler and host OS remain trusted inputs.

```sh
./buddy updates:trial /private/runtime-store \
  --enrollment /private/runtime-enrollment --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" --candidate "$CANDIDATE_ID" \
  --repository /private/runtime-repository --project /trusted/drone-source \
  --trusted-system-clock-source operator-managed-clock

./buddy updates:slots /private/runtime-store \
  --enrollment /private/runtime-enrollment --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256"

./buddy updates:rollback /private/runtime-store \
  --enrollment /private/runtime-enrollment --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" --repository /private/runtime-repository \
  --project /trusted/drone-source --trusted-system-clock-source operator-managed-clock
```

The same native commands are registered in the standalone CLI. Clock-source names
are audit labels for independently managed clocks, not clock attestations. The
trusted clock is sampled before selection and again before confirmation. The final
observation is committed to the retained clock floor before expiration checks, even
if confirmation is later rejected. `clockCheckedMs` and `confirmedClockMs` distinguish
an accepted time observation from a completed confirmation. Release floors cannot decrease.

Format3 adds `host_slots`, `host_roles` and `host_inputs` in one transaction over
the exact authenticated format2 schema. Existing identity, metadata, attempts,
epochs and release/clock floors remain. Readers inspect format1/2 without upgrading
them. Host trials upgrade only an owned format2 store. Older binaries reject the
new format; retain state and use a supported reader instead of downgrading or
reinitializing it. The writer database remains format1.

Selection records an immutable slot ID before image IO. Each slot retains its own
private image copy; the observed process executes the byte-identical local build.
The `installed` host role records the copied image selected for that trial. It
does not describe board installation. A failed trial can leave this role `failed`
while the previous `knownGood` role and image remain intact.

The supervisor owns fresh boot/session challenges and records 214 ordered inputs
for its fixed 100-tick virtual-clock trial. Each input is committed before health
interpretation. The final stop response must match the owned command, and success
requires actual clean process exit, allowed stdout completion and empty stderr.
Executable and copied-image bytes are rechecked before confirmation. A second
trusted-clock sample must remain valid, and all active metadata must still be
unexpired after accounting for local elapsed time. The interval after that sample
has a one-second freshness guard. Confirmation, the known-good role, the completion clock floor and release
of that candidate reservation commit atomically.

Candidate retirement releases its reservation and retains its files/history.
Separately confirmed slots retain their own images and transcripts. Thus a new
candidate can be prepared without overwriting the prior known-good image. Slot
inspection verifies retained image integrity and the full boot/session-bound
transcript. Its `currentTrustValidated: false` means historical health does not
authorize use under current policy. A corrupt or missing retained rollback image
is actionable even when another archive contains matching bytes.

Rollback performs fresh signed verification under current roots, metadata and
security floors, then observes another actual host process with new challenges.
The fixed target must currently authorize those exact bytes. A newer signed target
or targets-key revocation can make the retained known-good image unavailable for
rollback. Metadata/release advancement survives that rejection. Missing, corrupt,
expired or below-floor images cannot silently repair themselves or reuse old health.

After an interrupted trial, run `updates:recover` to resolve metadata first. Inspect
the retained trial with `updates:slots`. A `selected` or `running` trial then needs
deliberate abandonment by its exact ID:

```sh
./buddy updates:abandon /private/runtime-store \
  --enrollment /private/runtime-enrollment --enrollment-sha256 "$ENROLLMENT_SHA256" \
  --store-sha256 "$STORE_SHA256" --trial "$TRIAL_ID"
```

Abandonment retains files, inputs and known-good state. Metadata replay cannot
promote an unfinished trial. A confirmation transaction that actually completed
before interruption survives replay, including when its enclosing attempt had
not yet returned. History is bounded to 128 slots, 256 inputs per trial and the
existing global database/attempt limits. [Move the store](#move-a-full-store) before
one of them is used up. Never delete trust history or reset a security floor.

Host tests cut actual processes after selection, image readback, running-state
commit, mid-session input commit, final trusted-clock commit and health confirmation. Each cut checks a real
competing writer, restart behavior and fresh rollback. These are process-crash and
host-file observations. Board boot, electrical power-loss durability, syscall/storage
fault campaigns, secure boot and hardware anti-rollback require separate evidence.
See the [host slot decision](adr/0029-host-slot-health.md).

## Repository and signed image contract

Use a standard TUF repository with `metadata/` and `targets/` directories,
including consistent-snapshot names when enabled. Verification uses the pinned
[maintained `@stacksjs/tuf-js` 6.0.1 client](https://github.com/stacksjs/tuf-js/releases/tag/sdk-v6.0.1) for root
rotation, signature thresholds, expiration, inter-role versions/hashes and
target length/hashes. Standalone staging/inspection use a private, randomly
addressed loopback server supplying bounded local files to the public HTTP
interface, then stop it. Protected refresh/preparation use the public Fetcher
interface with bounded local files and the durable input journal. Neither path
provides an external network fetch or arbitrary URL option.
The host additionally verifies that root and delegation key IDs equal SHA-256
of their canonical key objects, using the upstream canonical JSON library.
This rejects arbitrary key-ID aliases before role verification.
Metadata versions must be positive safe integers. Expiration dates must be real
UTC calendar dates in the TUF `YYYY-MM-DDTHH:MM:SSZ` format before the SDK makes
expiry comparisons; malformed or automatically normalized dates are rejected.

### Maintained SDK persistence seam

This repository consumes the immutable maintained source release through the
`tuf-js` dependency key, with no distribution patches. These are maintained fork
options, not options supplied by unmodified upstream 6.0.0. The source client
retains upstream signature, role and target verification. See the
[source release policy](dependency-source-releases.md) for source identity,
original MIT attribution, release integrity and upgrade qualification.

`onVerifiedMetadata(role, bytes)` receives an owned byte copy after the SDK
accepts remote metadata. The SDK awaits it before writing that cache file or
advancing to the next role. A rejected observer aborts refresh, including when
its exception is an HTTP 404. Cache-preferred refresh also propagates persistence
errors instead of retrying past the rejected observer. Initial root loading and
cached metadata do not
emit new observations. An authenticated intermediate root may be observed
before a later final-root expiry check rejects the refresh. Discard an updater
after any refresh failure: its upstream in-memory trust set may already have
advanced. Reusing that instance is not a recovery or persistence retry protocol.

`referenceTime` optionally supplies a finite, copied fixed start time for future
recovery replay. It does not establish a trusted clock. Historical replay must
never authorize firmware use: a coordinator must perform fresh verification at
a trusted current wall time before using a candidate. Existing staging and
inspection pass neither extension and continue to use the current wall clock.

The maintained public exports `MetadataVerificationError`, `PersistError`,
`DownloadError` and `DownloadHTTPError` identify operational failure phases.
Snapshot, targets and persistence wrappers retain the original `Error.cause`.
A caught value is never coerced to build a wrapper message, including a `Symbol`
or an object whose string conversion throws. Persistence rejection must still
abort a cache-preferred refresh in those cases.
A remote metadata verification error includes the role being admitted and its
original cause. Equal timestamp versions keep the normal unchanged-metadata
path. Initial-root and cached-metadata errors retain upstream behavior.

Classify a `PersistError` before examining its cause: an observer can itself
throw a verification error, which is still failed persistence. A verification
phase error alone does not prove that input was invalid, that a prefix is safe
to discard, or that recovery may continue. Unknown crypto, resource or other
causes must fail closed pending investigation. Error objects and type names do
not establish authenticated trust or permit firmware use. The recovery
coordinator's broader failure classification remains to be implemented. The metadata protocol above only recognizes its own
pre-delivery replay marker and completed domain-policy rejection.

The seam alone does not persist a protected prefix or make SDK cache writes
transactional. Its implementation and tests are a prerequisite for the protected
store and recovery coordinator in issue #42. The bounded metadata protocol above
uses that seam. Flashing, physical boot selection and deployment remain disabled
pending the full coordinator.

The selected target must have SHA-256, a nonzero length of at most 16 MiB and
exactly these fields in its signed `custom.drone` object:

```json
{
  "schema": "drone-runtime-image-v1",
  "platform": "pico2-neutral-bench-v1",
  "protocolVersion": 1,
  "releaseSequence": 7,
  "sourceRevision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "profile": "neutral-bench"
}
```

The other supported platform label is `host-neutral-bench-v1`. Target and metadata
paths use bounded ASCII names without traversal, escapes or symlinks. Metadata
is limited to 512 KiB per file, 16 root rotations, 16 delegations, 64 requests and
32 MiB of distinct fetched bytes. FIFO, device, symlink and oversized inputs fail.
The neutral profile is a **signer's declaration**, not an inspection of machine
code or proof of neutral outputs. Standalone staging and inspection authenticate
bytes and declared compatibility without parsing UF2/ELF or executing an image.
The host trial above additionally requires equality with the actual trusted local
neutral build and observes its process before confirming a known-good host slot.

## Candidate integrity and interruption

The private candidate contains the original `trust-root.json`, verified
`image.bin`, fetched repository files, SDK metadata cache and final `stage.json`.
The image is verified again after copying. Files/directories are synced and the
completion marker is written last. Failures propagate and leave evidence in the
new directory. A partial directory without a valid marker fails inspection.
Do not reuse or automatically resume that directory.

Inspection starts a fresh verifier with the independently supplied root pin and
policy. It verifies the saved repository's signed metadata and actual image
again, then compares the receipt with authenticated values. It does not trust
the receipt's claimed hash, platform, release or authority. A raised release
floor can reject a previously accepted candidate. Inspection does not modify
the candidate.

The marker means logical completeness. It cannot prove that a final sync or
subsequent power loss preserved bytes. A process can fail after the marker was
written. Inspection must always re-authenticate the candidate; no consumer may
treat marker existence alone as permission to install or boot it.

## Threat model

The attacker may control the offline repository, the medium that carries it and
every byte in it. They may replay old files, withhold new ones or stop the
process at any point. They do not hold a current signing key.

| Attack | What stops it |
| --- | --- |
| Replay an older signed repository | Timestamp, snapshot and targets versions in the store cannot fall within an epoch |
| Withhold updates forever | Expired metadata authorizes nothing, judged by the trusted clock |
| Skip a root to hide a revocation | Roots are accepted one version at a time |
| Sign with a revoked key | The accepted root no longer lists that key |
| Offer an older signed release | The release floor never falls, including after recovery |
| Replay old metadata after a root replacement | The new root may not list any key of the replaced store, and both floors carry over |
| Replay a signed time, or change the host clock | Each statement answers one random request, and a changed clock ends the exchange. Needs a pinned time authority |
| Offer an image for another board | Platform and protocol must match enrolled policy, and a mismatch raises no floor |
| Stop between metadata and the release floor | Refresh stays blocked, and recovery credits the authenticated release |
| Damage or substitute a store file | The store stops and leaves the file for investigation |

`tests/unit/updates-attacks.test.ts` performs each attack and checks the reason
for the refusal. Withholding is only noticed at expiry, so choose short timestamp
lifetimes. These protections do not cover:

- someone who holds a current signing key. A threshold above one on the root and
  targets roles limits this
- the user account that runs the updater, or an administrator. They can restore
  an older copy of the entire store
- a trusted clock that is wrong, including the one of a time authority. A clock set
  too far ahead can be [repaired with signed proof](#signed-time), but metadata may have
  been refused in the meantime
- power loss, board boot and physical flash, which have no evidence yet

## Signing key lifecycle

Keep the root key offline and separate from the keys that sign releases.

**Planned rotation or revocation of a targets, snapshot or timestamp key**

1. Create the next root version with the new key and without the old one.
2. Sign it with the current root key. Publish it as `metadata/N.root.json`,
   where N is exactly one more than the current version. Keep every earlier root.
3. Sign new metadata for the affected role with the new key.
4. Run `updates:refresh`. Check that `updates:store` lists the new root version.

The old key can sign nothing further for that store. A store that has not yet
refreshed still trusts it, so a revocation is complete only when every store
reports the new root. After a compromise also raise the release sequence, so
anything the old key signed falls below the floor.

**Rotation of the root key.** The new root needs signatures from both the old
and the new root key. Role versions carry on unchanged.

**A rejected or interrupted refresh.** Run `updates:recover` first. It credits a
release that was already authenticated. Use `updates:maintain` only if recovery
cannot finish, because it verifies fresh metadata and does not credit the
earlier attempt.

**Lost or compromised root key.** A store cannot authenticate a replacement, by
design. A new enrollment is a new trust decision that needs an independently
authenticated root. `updates:replace` then
[carries the floors over and closes the old store](#replace-a-store-after-losing-its-root-key).

## Store state reference

`store.json` binds the store ID to the enrollment and is never rewritten. In a
replacement store it also names the closed store and the floors kept from it.
`writer.sqlite` holds one row and exists for the exclusive lock. `state.sqlite`
holds the rest. `PRAGMA user_version` gives its format. A moved store also has a digest
of everything it copied in `store.json`. The time authority and a clock floor repair are
there too.

| Table | From format | Contents |
| --- | ---: | --- |
| `store_state` | 1 | One row: metadata generation, release floor and clock floor |
| `attempts` | 1 | Each refresh: start time, clock source, phase and credited release |
| `inputs` | 1 | Every repository response, in order, including absent files |
| `metadata` | 1 | Append-only accepted metadata by generation, role, version and epoch |
| `candidates` | 2 | Prepared images. At most one is reserved or prepared |
| `host_slots` | 3 | Host trials and their health. At most one is selected or running |
| `host_roles` | 3 | One row: the installed and known-good slots |
| `host_inputs` | 3 | Frames exchanged with each trial |
| `maintenance_handoffs` | 4 | Which unresolved attempt each continuation follows |
| `successor` | 5 | One row: the store that replaced this closed one |
| `carried_attempts` | 6 | Attempts settled in the store this one was moved from |

| Record | Phases |
| --- | --- |
| Attempt | `pending`, then `verified`, `recovered` or `maintenance` |
| Candidate | `reserved`, then `prepared`. Either can become `retired` |
| Host slot | `selected`, then `running`, then `confirmed`, `failed` or `abandoned` |

Do not edit these files. A changed schema, format or identity stops the store.

## Remaining update and operations acceptance

The separate image-stage/inspection path still starts from its supplied root.
Its `trustStatePersisted: false` result means it does not use the metadata store's
cross-invocation floors. The caller must supply its trusted release floor each
time. The host coordinator enforces its own retained floors. Protection against
privileged clock/storage rollback remains open.
Control-loop freshness still uses its separate monotonic clock.

Initial enrollment, the bounded persistent metadata protocol, protected
signed-image preparation, owned candidates and observed host slot health are
available above. Add the board image/build attestation,
bootloader/install protocol and measured power-loss, full-medium,
storage-latency and recovery campaigns. Local privileged filesystem tampering
is outside this host module's protection; it is not secure boot or hardware
anti-rollback. See [TUF's workflow and threat model](https://theupdateframework.github.io/specification/latest/).

Tests use generated throwaway Ed25519 keys. Staging cases use clearly synthetic
payload bytes; host trials use actual built neutral kernels and a deliberately
compiled wrong-session stop variant. Cases cover real role signatures/rotation,
expiration, compatibility, supplied
release floors, tampering, bounded inputs, incomplete candidates, enrollment
readback, competing enrollment processes, an actual host write-limit failure and
native/portable CLI behavior. They establish host behavior, not actual firmware
installation, board boot recovery or commissioning. The diagnostic supervisor's
update/rollback check remains blocked and `commissioningReady` stays false.

The copied host-slot CLI campaign uses actual signed kernel bytes and retains
17 maintenance operations, an interrupted trial and six additional process-cut
states. Exact-ID abandonment follows metadata recovery; fresh rollback uses a
different owned boot/session. A missing retained image is rejected without
reconstructing it from the candidate archive. An older format-2 binary rejects
format 3 before changing either database. Separate source-policy cases reject a
wrong signed revision and dirty firmware before runtime input, retaining the
accepted release floor through recovery. Process cuts and host filesystem tests
do not establish electrical power-loss behavior.

An actual CMake output-overflow case also stops before runtime start, retains
release floor 9 through recovery, then observes a fresh healthy trial after the
private build fault is removed. Build tools use native bounded process capture
with the existing 120-second command deadline and 2 MB per-stream limits.

The [host storage fixture](adr/0030-host-storage-fault-fixtures.md) also runs an
actual signed large host image under a read-back 1 MiB POSIX file-size limit.
The slot copy retains exactly 1 MiB of the authenticated prefix before `EFBIG`,
with no trial runtime launch or health confirmation. New root/target metadata and
release floor 9 survive, and the prior known-good image remains intact. Recovery
and the later unrestricted trial run in separate fresh Bun processes. Only the
new slot can become known-good through actual fresh runtime health; the failed
partial file stays retained. CI keeps the synthetic campaign artifacts for seven
days. This file-size limit alone says nothing about zero-return writes, quotas, EIO or sync
errors, which [injected failures](#owned-candidate-reservations-and-retirement) cover. Physical
power loss remains open.

The opt-in [full-filesystem qualification](adr/0031-full-host-filesystem-fixture.md)
uses a separate private Linux mount namespace and a new bounded tmpfs for the
actual store, candidates and slots. Separate cases leave either 1 MiB or zero
free bytes after actual ENOSPC filling. They require exactly a 1 MiB authenticated
prefix or an existing empty image file, with no runtime launch or health claim.
Both target real ENOSPC during the image copy and SQLite failure-state
persistence, then exercise explicit metadata recovery,
exact-slot abandonment and a fresh host trial in new processes. Retained file
archives are copied and hashed before unmount. CI executes both cases; a local
skip is not positive ENOSPC evidence. Failure before any image bytes are written
does not establish behavior for a write syscall that returns zero without an
error. Injected EDQUOT, EIO, sync and zero-return failures are covered
[above](#owned-candidate-reservations-and-retirement). Physical media and power loss remain separate.

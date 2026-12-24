# ADR 0038: Move a full update store into a new one

Status: accepted for host update stores. Physical deployment remains disabled.

## Context

An update store keeps its complete history and never deletes any of it. It is also bounded: 256
attempts, 10,000 metadata generations, 128 candidates, 128 host slots and a 128 MiB database. A store
that reached one of these limits could not continue. The only way forward was a new store without the
accepted metadata versions, the clock floor or the known-good image.

Raising the limits would only postpone this. Every open checks the whole store, so its cost grows with
the history.

## Decision

`moveRuntimeTrustStore` creates a new store under the same enrollment and copies what still decides
something:

- every accepted root, in order
- the exact metadata seen now, and when each carried image was selected
- the first record of every other key the store ever accepted, so
  [a later replacement](0037-replacement-update-stores.md) still refuses it
- the release and clock floors
- the installed and known-good host slots with their health transcripts, and a prepared candidate
- the images of those slots and candidates

The old store closes and names the new one, as in ADR 0037. It keeps the complete history.

Generations are renumbered without gaps. The metadata view at each carried generation stays the same,
so the existing integrity and rollback checks run on carried images without exceptions.

`store.json` contains a digest over every copied record, and the independent store pin covers
`store.json`. Every open recomputes the digest from the stored bytes. The phase of a carried candidate
is left out, because retiring it later is normal use.

State format 6 lists the carried attempts. They were settled in the old store, so they cannot become
the current attempt of the new one.

## Consequences

- An unfinished attempt must be recovered or named exactly. An interrupted trial must be abandoned and
  an incomplete candidate retired first. Moving decides none of these for the operator.
- A missing or damaged retained image stops the move. An operator who accepts the loss can move the
  record without its bytes. The new store then reports that image as unavailable and refuses to roll
  back to it.
- Closing uses up to 64 database pages that no other operation may use. A database at its limit can
  therefore still close.
- Request bytes of old attempts stay in the closed store. Keep it for as long as that evidence matters.
- An administrator who restores an older copy of the whole old store can still undo the closing.

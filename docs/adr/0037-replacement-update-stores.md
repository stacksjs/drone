# ADR 0037: Replace an update store whose root key was lost

Status: accepted for host update stores. Physical deployment remains disabled.

## Context

A store accepts a new root only when the current root key signs it. A lost root key therefore
ends the store, and an exposed one makes it unsafe. The documented way out was a new enrollment,
which started with empty floors. An operator had to copy the old release floor by hand, and the
old store stayed usable beside the new one.

## Decision

The new enrollment remains the trust decision. Its root is authenticated outside this software,
exactly like the first one. The old store cannot approve it, and nothing in the old store is
treated as approval.

`replaceRuntimeTrustStore` takes the old store with its pins, the new enrollment with its pin and
an explicit acknowledgement. Under the old store's writer lock it:

1. refuses a pending attempt, and asks for the exact ID of one that recovery could not finish
2. refuses a different platform
3. refuses a new root that lists any key the old store ever accepted, in any role or encoding
4. creates a new store with the higher of both release floors and the old clock floor
5. closes the old store in one transaction that names the new store

Metadata versions start again under a new root. Reusing an old key would let someone replay what
that key signed earlier, which is why rule 3 covers revoked keys and online roles too.

The carried floors live in `store.json`, so the independent store pin covers them. Every open
checks that the database has not fallen below them.

An interruption before step 5 leaves the old store usable. The new directory was never reported,
so the command can be repeated with another output. After step 5 the closed store still shows the
pin of its replacement.

## Consequences

- A closed store can be inspected. It cannot refresh, recover, reserve, try, roll back or be replaced again.
- Candidates, host slots and the known-good image stay in the old store as history. The new store
  needs its own verified image and health session before it has a known-good slot.
- Older versions of this software reject the closed store, because its state is format 5.
- An administrator who restores an older copy of the whole old store can still undo the closing.
- A clock floor that was set too far ahead carries over. Repairing it needs an independently
  trusted time and its own decision.
- Checking who may approve a new enrollment stays a process outside this software.

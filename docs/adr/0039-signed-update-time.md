# ADR 0039: Signed time for update stores

Status: accepted for host update stores. Physical deployment remains disabled.

## Context

Expiry is what limits how long someone can withhold updates, and it depends on the time. The store took
that time from its caller, with a label for the history. A wrong system clock was accepted. One reading
far in the future also raised the clock floor for good, because no floor may go down.

## Decision

An update store can pin a time authority: the Ed25519 public key of an independent machine whose clock
the operator trusts. The key is part of `store.json`, so the store pin covers it. Such a store takes no
other clock. A move or replacement keeps the authority or names a new one, and neither can drop it.

Each refresh asks for the time again:

1. The updater creates a request with its store ID and a random nonce.
2. The authority signs the hash of that request, its time and its largest clock error.
3. The updater checks the signature and measures how long the exchange took.

The statement was made after its request, so an old one cannot be replayed. The updater judges expiry by
the latest possible time: signed time, plus clock error, plus the measured exchange. A slow exchange can
make metadata expire sooner, never later. It may take ten minutes at most. The updater refuses an
exchange when its monotonic clock and wall clock moved by different amounts, because then the host slept
or its clock was changed.

**A clock floor that is ahead** is repaired by [moving the store](0038-moved-update-stores.md). The move
needs a fresh statement whose latest possible time is before the floor. The new store starts at the
earliest time that statement allows, and keeps the request and statement in `store.json`. Every open
verifies them again. The old store closes with its old floor, so no floor ever goes down inside a store.

## Alternatives

- **NTP.** Its usual form is not authenticated, and it would need a network on the updater.
- **Roughtime or NTS.** Both authenticate time, but they need a network and servers that others run. The
  exchange here also works over a cable or a drive. A bridge could sign time it obtained from either.
- **An in-place floor reset.** This would be the one operation that weakens a store without changing its
  pin. Anyone who relies on the pin could not notice it.

## Consequences

- The authority is only as good as its clock and the care for its key. Someone who holds that key can hide
  that metadata expired. They cannot sign metadata or an image, or lower a version or release floor.
- After a slow exchange the floor can be ahead by at most the exchange time plus the clock error. The next
  refresh may have to wait that long.
- The store lock is held during an exchange. Other commands on that store fail until it ends.
- A store without an authority still trusts its caller's clock. Move it with `--time-authority` to change
  that.
- The host that runs the updater can still be controlled by its administrator. A hardware clock or secure
  element on a board needs its own design and evidence.

# Two carriers on crossing routes

`simulateCarrierCrossing()` in `resources/functions/drone/cargo/crossing.ts` flies two
owned carriers whose routes meet at the same place and time. Carrier A has the right of
way and never yields. Carrier B waits when A's path comes too close to its own.

This is a simulation with physical outputs inhibited. It is not a detect-and-avoid
system. B only knows about an aircraft that reports itself, which other air traffic,
birds and wires do not. See the [BVLOS evidence gates](bvlos-evidence.md).

```sh
./buddy cargo:crossing
./buddy cargo:crossing --scenario reports-lost
```

Exit 0 means both crossed with enough room between them. Exit 2 is any other outcome,
including one that ended safely at the alternate landing. Exit 1 is invalid input or a failed run.

## What B knows

A sends a report every 100 ms, which arrives 40 ms later. It holds A's own estimate of
its position and speed, the position uncertainty and the end of the leg A is flying. B
never sees A's true position. A report that is malformed, out of order, from the future
or from another carrier is refused.

## The rule

`createCarrierTraffic()` in `cargo/traffic.ts` compares the leg B is about to fly with
the leg A reports. It does not guess speeds or arrival times, so it holds early.

The two legs must stay 1.5 m apart, plus three standard deviations of both position
estimates and how far A may have moved since its report. Height is ignored: passing
above or below does not count as clear.

| What B sees | What B does |
| --- | --- |
| Legs far enough apart | Flies on |
| Legs too close | Holds where it is |
| No report for 500 ms | Holds, because it cannot tell |
| B is flying and already in A's path, or cannot stop before it | Flies on, because stopping there is worse |
| B is still on the ground | Waits there with its motors off, however close A's path is |
| Clear for 1 s | Continues, if this rule started the hold |
| Held for 25 s without a clear path | Leaves for its declared alternate landing, also after a new route was accepted |

In this simulation the rule only acts between takeoff and landing. The
[two-carrier handover](cargo-fleet.md#keeping-the-two-carriers-apart) also uses it before takeoff. It never resumes a pause an operator made.

## Results

The distance is horizontal and comes from the physics, not from the reports.

| Scenario | Closest | Outcome |
| --- | --- | --- |
| `unmanaged` | 0.01 m | The rule is off. Both arrive in the middle together |
| `nominal` | 5.0 m | B waits 4 s, then crosses |
| `report-gap` | 5.0 m | Reports stop for 10 s while B waits. It crosses only after they return |
| `reports-lost` | 5.0 m | Reports never return. B lands at its alternate |
| `crossing-blocked` | 5.0 m | A stops in the middle for 30 s. B lands at its alternate, and A finishes later |
| `crossing-rerouted` | 3.6 m | A stops in the middle for 30 s. B [plans a way round](#going-round) and lands about 10 s before A moves on |
| `priority-carrier-lost` | 5.0 m | A loses its motors in the middle and falls. B lands at its alternate |

## Going round

`wayRound()` on the same rule plans a route past a carrier that stands in the way. It needs all of these:

- B is holding because of this rule, and the last report still shows a conflict.
- A has reported standing still for 3 s, without a gap in its reports. A parked carrier counts too.
- There is enough room around A, at B's own position and at every stop. In the air, B may have stopped inside the
  extra margin. It can still leave, on a first leg that never gets closer to A than it already is.

The search is the one from [range-backed navigation](navigation.md), with A's reported place as the only obstacle.
B stops at every waypoint, so a wider turn with fewer of them wins over a tight one. The new legs replace the
[rest of the mission](missions.md#changing-the-route-of-a-held-mission), and the rule keeps checking each of them.
Without a way round B keeps waiting, and leaves for its alternate at the limit.

A carrier does not fly a perfectly straight line, so the route keeps 2 m more than the rule asks for here.

The alternate uses the mission engine's [declared landing for a failed waypoint](missions.md#alternate-landings).

## Limits

- One carrier yields and the other never does. There is no negotiation and no third aircraft.
- B plans once per flight, around one carrier that stands still. It does not predict where A goes next, and knows of no other obstacle.
- A held carrier does not move out of the way if A changes its route toward it.
- The path to the alternate is not checked against A.
- Reports are not signed. The link, the clocks and the 1.5 m distance are declared, not measured.
- Calm air only, with the nominal quadcopter model.

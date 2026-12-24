# Patrol weather, dock and link faults

The simulated patrol can fly with a modeled weather station, dock faults and a lost operator link. Pick a case with `--profile`:

```sh
./buddy patrol:simulate --profile fair-weather
./buddy patrol:simulate --profile shower --decisions decisions.json --unsigned-local-review
```

A decision file must name the same profile. With no decisions, nothing flies.

| Profile | What happens with both flights approved |
| --- | --- |
| `nominal` | The recorded windless model, without a weather station |
| `fair-weather` | Both flights complete and dock |
| `shower` | Rain turns the first flight back. It lands and docks. The second flies after its own review. |
| `front` | Rising wind turns the first flight back. It lands too far from the dock contact, so the second is refused. |
| `squall` | The wind is more than the controller can hold. The first flight ends blocked and the second is refused. |
| `high-wind` | Neither flight arms |
| `station-loss` | Old weather data turns the first flight back and holds the second |
| `weather-replay` | A repeated old packet does the same, and the station stays untrusted |
| `dock-missing` | The dock never reports contact, so the second flight is refused |
| `dock-wrong-pad` | Contact comes from another pad, so the second flight is refused |
| `dock-settles` | Contact chatters and then settles. The second flight is refused unless an operator rechecks the dock. |
| `link-loss` | The operator link goes silent in the first flight. The motors stop and the second flight is refused. |
| `link-gap` | The link comes back after half a second. The result is the same: nothing resumes. |
| `link-loss-parked` | The first patrol completes. The link is lost before the second, which never arms. |

## Lost link

The flight sees only the age of the last heartbeat. Once that passes 150 ms the
[authority core](authority.md) stops every output, and the vehicle falls from where it is. It does not hold
position or fly home. That is acceptable for this simulated bench model and would not be for a real aircraft,
which needs its own flight controller to handle a lost link.

A link that comes back does not restore permission or restart the mission. After a link loss in flight, the
session refuses every later launch.

## Recheck a dock

After a dock failure, a decision can ask for the contact to be checked once more:

```json
{ "kind": "dock-recheck", "id": "recheck", "atMs": 52000, "occurrenceId": "patrol-slot-zero", "decision": "approve" }
```

- It opens one more 5 second contact window with the same alignment and dwell limits.
- Each flight gets one recheck. The vehicle must be landed, disarmed and connected.
- A wrong pad, replayed data or a changed vehicle identity cannot be rechecked.
- The first failure stays in the record, and the recheck is listed beside it in `dockRechecks`.
- A recheck never launches anything. The next flight still needs its own approval.

## Rules

- The station samples every 500 ms and delivers 100 ms later. Data older than 1200 ms counts as unavailable.
- Launch needs mean wind up to 1.2 m/s, gusts up to 1.6 m/s, no precipitation and 1.5 s of clear samples.
  After a limit was exceeded, it needs 10 s of clear samples.
- These checks run at the request and again just before arming.
- A flight turns back above 1.8 m/s mean, 2.3 m/s gusts, with precipitation, or without usable weather.
  A flight already returning or landing continues.
- Better weather never starts a flight. Every launch needs its own review, and a refused one stays used.
- A flight that turned back is not a completed patrol, even after a safe landing and a verified dock.
- When the host is lost, weather decisions freeze and the output lease expires as before.

These limits are invented for the small simulated vehicle. Do not use them for a real aircraft.

## What the wind changes

Wind acts on the simulated airframe, so it moves the vehicle and changes where it lands. On the ground,
friction and the landing legs hold it. That ground model is used only when a weather profile is selected.

Wind can push the vehicle slightly inside the planner's extra margin around an obstacle. The planner used
to find no route from there. It may now plan a way out that never passes closer to the obstacle than the
vehicle already is. The braking clearance that stops a flight is unchanged.

The front and squall cases are kept because they fail. The dock tolerance and the controller were not
adjusted to make them pass. A real station, measured wind limits, sensor siting and physical docking remain
open in [#24](https://github.com/stacksjs/drone/issues/24).

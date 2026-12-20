# Owned ground vehicle profile

Issue [#13](https://github.com/stacksjs/drone/issues/13) uses the shared owned vehicle runtime, raw IMU/GNSS acquisition and estimator, mission v2, authority and independent actuator watchdog. `createGroundProfile()` is a reusable declaration. Each `createSession()` allocates independent plant/controller factories, measurement sequence, odometry, implement state, event history and payload port for one execution. The common runtime requests a fresh session for every run, so closing one run cannot poison another run or concurrent session. `createGroundPlant()` remains a standalone public physics API. It has no physical actuator endpoint.

The plant is a 25kg planar two-wheel drive with passive support, 0.15m wheel radius, 0.6m track, 3kg m² yaw inertia, 0.08kg m² wheel inertia, and 3Nm maximum drive torque per wheel. Each wheel angular acceleration includes motor torque, contact reaction and viscous drag. Contact force follows slip velocity with a 160Ns/m stiffness and a Coulomb bound of half the normal weight times friction. Lateral slip has a 320Ns/m relaxation stiffness. Both wheels share the required lateral contact force; each longitudinal force is limited by the remaining Coulomb friction-circle budget. World velocity integrates the actual force vector, so turning does not rotate body velocity without lateral force. Body acceleration and yaw acceleration come from those contact forces, mass, inertia and drag. It does not teleport the body to a commanded velocity. Ground contact is a flat plane at origin down zero. Default friction is 0.65; the low-traction fixture uses 0.015. Neutral drive torque coasts if the separate spring brake is released. The fourth channel models normally engaged 4Nm brakes on each wheel; its neutral value is 1, so the independent watchdog engages brakes on lease loss. Brake torque dissipates angular momentum without driving the wheel backward. This is a modeled mechanical brake, not a hardware implementation.

The wheel geometry follows the differential-drive center/track convention documented by [WPILib](https://docs.wpilib.org/en/stable/docs/software/kinematics-and-odometry/differential-drive-kinematics.html). WPILib measures yaw counterclockwise. Our NED convention has positive clockwise yaw from north toward east, and the body frame is forward, right, down, so the left wheel sits at minus half the track. A faster left wheel therefore gives positive yaw: the vehicle turns right. The equations and implementation are owned here; no external firmware or WPILib implementation is embedded.

The renderer quantizes cumulative wheel angle to signed 4096-count encoders. Count calibration identifies the fixed radius, track and encoder scale. It renders surface contact, stopped state, implement guard, emergency/bumper contacts and proximity ranges in millimetres. Each modeled packet carries capture epoch, sequence, estimator reference, 1ms declared clock uncertainty and receipt 40ms after capture. Qualification includes that 1ms in the 140ms upper age bound and accepts receipt latency only in 20..100ms. The runtime queues it until receipt. Ranges are synthetic fixture readings with a 20m clear sentinel, not a physical scanner or a complete occupancy map.

The decoder requires `estimate.nowMs` to match the current controller epoch. Position prediction must be finite, at or after its capture epoch, no later than the controller epoch and no more than 40ms behind it. These guards also apply before implement actions. It rejects stale packets over 140ms, future receipt, changed or replayed sequences, wrong calibration/reference, malformed counts/ranges/interlocks and unhealthy or stale owned localization. Identical retained packets may be reused while fresh. Calibrated wheel travel propagates local position using estimated yaw; a 20 percent correction to the owned GNSS position bounds wheel drift. Forward speed blends 80 percent GNSS and 20 percent wheel speed. A wheel/body forward-velocity discrepancy over 0.55m/s, or estimated lateral slip over 0.3m/s, for 200ms inhibits output. This is a modeled complementary odometry policy, not a production covariance estimator, certified traction monitor or GNSS-denied navigation solution. Initial yaw north is a simulator alignment assumption; absolute heading remains unobserved by the estimator.

The controller requests at most 0.65m/s, turns before driving when heading error exceeds 0.7rad, and slows approaching task targets. It consumes only qualified sensor packets and owned estimates. Its stopping envelope adds the 0.5m body radius, current measurement age, a further 100ms control/lease allowance, `v² / (2 * 0.5m/s²)`, three-sigma horizontal estimator uncertainty and 0.15m margin. The assumed 0.5m/s² braking bound is checked against the nominal modeled brake trajectory and requires physical validation. Obstacle detection inside this envelope or person detection inside the larger of this envelope and 2m latches inhibition. Opening the guard, losing surface contact, emergency input, timing gaps, traction loss or localization loss also inhibits. Recovery requires a new controller/session and explicit operator authority; fresh data does not clear the latch. Authority handles RC/manual takeover and independent host-loss leases. Inhibition sets zero drive torque, disables the mower and engages the modeled spring brake. The model can stop under its declared grip assumption; this does not prove a moving physical rover has stopped. Low grip can violate the nominal braking bound and triggers traction inhibition without claiming a guaranteed stop.

`planGroundCoverage()` plans up to three rectangular alternating strips, each 1..4m long with 0.5..1m swath. The default mission drives north 3m, shifts east 0.8m, then returns south along the second strip. Its two modeled 0.8m swaths cover a nominal 4.8m² rectangle; turns, imperfect tracking, vegetation and actual cut width require measured coverage evaluation. Obstacles stop the mission rather than create a detour. Arbitrary polygons, slopes, Ackermann steering and dynamic replanning remain open.

The mowing fixture requests a one-time acknowledged mower enable while stopped, drives the strips, requests disable, returns to the rally and stops. The logistics fixture drives to a depot, requests a scoped material drop from `tray-1`, returns and stops. The shared mission engine owns task acceptance, deadlines, energy budget, pause/resume, payload acknowledgement and failure handling. The simulated payload port checks qualified contact/proximity/guard data, stationarity, command location and event identity before confirming. A material tray is consumed only once, even if a caller supplies a new event ID. Mission waypoint arrival speed is limited to 0.08m/s before payload operations, below the measured stopped threshold. It does not command a blade, conveyor or gripper. Modeled action capture and position share the request observation epoch; acknowledgement delivery occurs 60ms later. Rejected commands are not retried automatically.

Scenarios are `nominal`, `logistics`, `low-traction`, `obstacle`, `people`, `manual`, `localization-loss`, `emergency`, `implement-open`, `sensor-loss` and `host-loss`. Except for the low-traction surface present from startup, fault fixtures activate at 4s. Proximity fixtures supply changed range readings; they do not simulate visual recognition or physical obstacle impacts.

The retained tests verify wheel inertia and yaw sign against worked equations, the independent Coulomb acceleration bound, calibrated raw counts, estimator correction, qualification and replay rejection, hazard latching, stopping-envelope arithmetic, payload interlocks, coverage geometry and snapshot isolation. Integrated runtime tests additionally exercise the common sensor-to-actuator path. These are modeled evidence. HIL and physical acceptance remain open: encoder/radius/track calibration under load, ground friction and slip detection across surfaces, braking distance on slopes and wet ground, measured sensor latency and blind regions, redundant emergency stop and RC control, blade coast-down/guard circuitry, payload retention/release sensing, position/heading qualification, actual coverage and stopping performance.

Run the native commands with `./buddy ground:simulate --scenario nominal --seconds 120` or `./buddy ground:simulate --scenario logistics --seconds 120`. The default is a 120s maximum virtual duration; simulation stops when the mission completes or a fault terminates it. Reports omit the large trace/path arrays and retain their counts. The public function returns the full mission trace and independent truth path for tests and UI integration.

On the retained deterministic model, mowing completes in 24.3s after operator start and logistics in 17.9s. Maximum owned-estimator versus truth position error along the recorded paths is under 0.007m for both; final truth rally distance is under 0.11m. These numbers measure a synthetic calibrated sensor model, not field positioning accuracy or actual mowing coverage. Obstacle, people, manual takeover, localization loss, emergency input, open guard and sensor loss all terminate blocked; host loss expires the independent output lease. The low-traction surface exists from startup and triggers the wheel/body disagreement policy 560ms after start. Other fault fixtures activate at 4s. All terminal board outputs use the declared neutral vector `[0, 0, 0, 1]`, including engaged modeled brakes.

## Ackermann chassis

`createGroundProfile(scenario, { chassis: 'ackermann' })` and `./buddy ground:simulate --chassis ackermann` run
the same mission, authority, estimator, payload and failsafe path on a steered chassis. The default
stays `differential`, and its trajectories are unchanged.

The plant is a planar dynamic bicycle on the same 25kg body and 3kg m² yaw inertia:

- **Geometry:** 0.7m wheelbase with the reference point midway between the axles, and a 0.6m rear track.
- **Drive:** two rear wheels behind an open differential, so both get the same torque. Each has the
  differential plant's slip contact and friction-circle bound.
- **Steering:** the front axle steers up to 0.55rad through a servo limited to 1.5rad/s. That gives a 1.14m
  minimum turning radius at the rear axle.
- **Lateral forces:** each axle's lateral force follows that axle's lateral speed, with a 320Ns/m
  stiffness and a Coulomb bound of half the weight times friction. This keeps the model defined at
  standstill and in reverse, where slip-angle models are singular.

At steady lock, forward and reverse yaw rates match `speed * tan(steering) / wheelbase` within 10%.

The renderer adds a steering angle sensor quantized to 2mrad under its own calibration,
`ackermann-4096-015-060-070-v1`. The odometry takes a chassis declaration:

- It rejects packets with the other chassis' calibration or a steering angle beyond the limit.
- Before the slip check, it subtracts the lateral speed that yaw gives the reference point 0.35m
  ahead of the encoder axle.
- The stopping envelope uses a 0.6m body radius instead of 0.5m.

### Headland turns

An Ackermann chassis cannot pivot, and the 0.8m strips are closer than two turning radii.
`planAckermannCoverage()` joins them with an omega turn at a declared 1.4m radius, a 1.23 margin on the
minimum:

- The turn first swings away from the next strip, then loops beyond the strip end and comes back
  onto it.
- Its three arcs have the same radius and touch each other. Points are sampled at most 0.6m apart.
- The loop extends 3.55m beyond the strip end and 1m to the side. The mission declares these turn
  points as drive-through waypoints with 0.35m acceptance and no settle time.

### Steering control

The controller pursues the point 0.9m along the chain of drive-through waypoints ahead, ending at the
first waypoint it must stop at:

- **Behind:** a point behind the vehicle gets full lock toward its side.
- **Unreachable:** a point inside a minimum turning circle cannot be reached forward. The controller
  backs out with opposite lock until the point is 1.25 radii from that circle's center.

Pursuing only the current waypoint was not enough. Switching targets at the acceptance radius left
the next turn point inside the turning circle, and the vehicle reversed in the middle of the loop.

On the retained model:

- **Mowing** completes in 38.8s after operator start against the differential chassis' 24.3s. The
  difference is the headland loop and one back-out at the start of the return.
- **Strip tracking:** the first strip is held within 0.009m and the second within 0.095m, while the
  vehicle settles out of the turn.
- **Estimator error** against truth stays under 0.006m.
- **Logistics** completes in 28.5s against 17.9s.
- **Faults:** every fault scenario blocks, or loses the host, with the board at declared neutral.

These are synthetic results: real steering geometry, servo backlash, tire cornering stiffness and
turf slip need measurement on a chassis.

## Site coverage

`planSiteCoverage()` plans strips over a declared site instead of a fixed rectangle. The site is a
simple polygon of up to 64 vertices within 500m, and may be concave. It can have up to eight keep-out
polygons.

Clearances are exact distances to every edge, not shrunken shapes:

- A lane centerline stays at least the headland from the boundary. A headland smaller than half the
  swath plus the clearance is raised to it.
- The swath edge stays at least the clearance from every keep-out.
- Transits stay at least the clearance from keep-outs and from the boundary.

How the lanes are built and visited:

- **Lanes** run along the longest boundary edge unless a heading is declared, one swath apart.
- **Pieces:** each lane line is clipped to the boundary, then cut where it comes within the
  clearance distances above. Pieces shorter than 0.5m are dropped.
- **Order:** greedy. From the current point the vehicle drives the nearest unvisited piece, starting
  from its nearer end. On a plain rectangle this is the usual back-and-forth pattern.
- **Transits** are straight where that keeps the clearance. Otherwise they take the shortest path
  through a visibility graph whose corners are the keep-outs' outer corners and the boundary's inner
  corners, each pushed out just past the clearance.
- **Failure:** a keep-out that seals part of the site off is reported as unreachable rather than
  crossed.

The result reports lane and transit length and a modeled coverage fraction: lane length times swath
over site area minus keep-outs. Ends, overlaps and turns are not credited.

Turns are not planned. A chassis that cannot pivot needs headland room of about one turning radius,
as with the omega turn above. Sites, headlands and keep-outs must be surveyed, and actual coverage
needs a measured cut width.

### Site missions

`siteCoverageMissions(coverage, { idPrefix, keepOutM, clearanceM })` turns a site plan into a chain
of ground missions. Each one passes the vehicle mission validator: at most 32 tasks and 180 s
worst case.

- **Waypoints:** every lane and transit point in order, with legs longer than 4 m split evenly.
  Waypoint timeouts assume 0.25 m/s plus 4 s for turning and settling.
- **Each mission:** enables the implement, drives its waypoints, and disables it. The implement stays
  on for transits between lanes inside a mission, as in the retained mowing mission.
- **Chaining:** intermediate missions stop on their last waypoint, and the next one starts from
  there. Only the final mission returns to the rally point at the origin, and it is filled backwards
  from the end so the return always fits.
- **Straight legs:** the approach from the origin and the final return are straight lines. Either
  one crossing a keep-out within the clearance is refused, as is a return too long for one mission.
- **Running one:** `createGroundProfile('nominal', { mission })` runs a replacement mission on the
  differential chassis, with its fence as the authority fence.

Measured in simulation:

| Site | Missions | Result |
| --- | --- | --- |
| L-shaped, 5 by 5 m, 0.8 m swath | 1 mission of 16 tasks, 151 s worst case | Completes and returns home in 78.7 s |
| 24 by 20 m with a 4 by 6 m keep-out, 1.2 m swath | 12 missions of 12 to 17 tasks, 144 to 179 s worst case | The first completes in 72.2 s, stopping within 0.25 m of its end waypoint, never closer than 6 m to the keep-out |

The time limit, not the task limit, bounds every mission here: at 0.25 m/s, a mission covers about
40 m of lane. `createGroundProfile('nominal', { mission, startM })` starts the hull at a north-east point, so a
chain can run end to end. A 10 by 12 m field becomes three missions. Each started from the previous
run's final true position, and all three completed with outputs neutral and stops within 0.11 m.

- **Heading:** every run starts facing simulation north, because the estimator aligns heading at
  start. A physical chain would keep its heading, or re-align at each stop.
- **No position check:** nothing checks that the vehicle is at the previous stop before the next
  mission starts.

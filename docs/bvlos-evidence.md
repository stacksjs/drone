# BVLOS operations evidence

This page keeps what a long-range beyond visual line of sight (BVLOS) operation must show apart
from what this software does. Nothing in this repository authorizes, qualifies or demonstrates a
BVLOS operation. The [cargo delivery guide](cargo-delivery.md#bvlos-operations-evidence) covers
the waiver, Part 135 and EASA authorization paths; this page adds the rule status, the standards an
evidence case is usually built on, and a line by line map of the software against them.

Sources were checked on December 20, 2026. Rules and standards change: read the current text for
the actual operation, country and aircraft.

## Rule status

- **United States.** The FAA's proposed Part 108, "Normalizing Unmanned Aircraft Systems Beyond
  Visual Line of Sight Operations" (RIN 2120-AL82), is not a final rule. The draft final rule has
  been under White House review since July 2026, and the December 7, 2026 statutory deadline passed
  without publication ([status summary](https://uasdashboard.com/guides/part-108-guide),
  [timeline](https://uashield.com/guides/part-108-bvlos-status)). BVLOS flight still needs a Part 107
  waiver, an exemption or another FAA authorization, and package delivery for compensation still
  follows the [Part 135 path](https://www.faa.gov/uas/advanced_operations/package_delivery_drone).
  The final text may differ from the proposal, notably on electronic conspicuity and right of way.
- **European Union.** BVLOS outside a standard scenario is a specific category operation under
  Regulation (EU) 2019/947, authorized by the national authority on a risk assessment. EASA's AMC
  and GM now carry JARUS SORA 2.5
  ([ED Decision 2025/018/R annex](https://www.easa.europa.eu/sites/default/files/dfu/annex_to_ed_decision_2025-018-r_1_2.pdf)).
  Higher risk operations move to the certified category.

## Evidence an operation needs

These are the subjects an authority will expect the operator to evidence for the actual aircraft,
crew and route. Each is an engineering or operations deliverable, not a software feature.

| Subject | What it takes | Usual basis |
| --- | --- | --- |
| Air risk and detect and avoid | Qualified detection of cooperative and non-cooperative traffic, alerting and avoidance with measured performance, or strategic mitigation that removes the need | [ASTM F3442-25](https://store.astm.org/f3442-25.html) DAA performance, for aircraft under 8 m and 100 kt, excluding the highest air risk class under SORA 2.5; its metric is aligned with the RTCA DO-396 small near mid-air collision |
| Ground risk | Population density along the route, containment volumes, ground buffers, measured descent and impact behavior | SORA ground risk class and containment requirements |
| Containment | An independent means to keep the aircraft inside the operational volume and stop it at the boundary, with measured probability of escape | SORA containment, authority conditions |
| Command and control link | Measured coverage, latency and loss along the whole route, with a defined lost link behavior | Authority conditions, SORA OSOs |
| Navigation | Measured accuracy, integrity and loss behavior, including GNSS degradation | Authority conditions |
| Identification | Broadcast or network Remote ID as required | 14 CFR Part 89 in the US, [FAA Remote ID](https://www.faa.gov/uas/getting_started/remote_id) |
| Airspace and traffic services | Authorization in controlled airspace and any required UTM participation | LAANC or authority process; ASTM F3548 for USS interoperability where used |
| Aircraft | Design and maintenance evidence for the actual airframe, propulsion, power and release hardware | Authority conditions, SORA OSOs |
| Endurance and weather | Measured energy use with reserves across the declared envelope, and weather limits | Operator manual, authority conditions |
| Crew and procedures | Training, emergency response, handover between operators and recipient or site procedures | Operator manual, SORA OSOs |
| Records | Retained actual flight logs and occurrence reporting | Authority conditions |

## What this software provides

| Subject | In this repository | What it is not |
| --- | --- | --- |
| Air risk and detect and avoid | Nothing. Range obstacle avoidance in simulation and selected-person camera tracking only | Not a DAA system, and not evidence toward one |
| Ground risk | Declared mission fences, rally and alternate sites in mission plans | No population data, no ground risk assessment |
| Containment | Simulated mission fence and supervisor fence breach, independent board output lease expiry | Not a qualified containment function; no measured escape probability |
| Command and control link | Modeled primary and secondary links and their loss in `cargo:fleet`; receive-only physical telemetry | No measured link performance; physical arming and actuator endpoints do not exist |
| Navigation | Owned estimator with GNSS loss and coast handling in simulation | No measured integrity or accuracy on an aircraft |
| Identification | Nothing; [hardware guide](hardware.md) budgets a Remote ID module | No Remote ID broadcast or network service |
| Airspace and traffic services | Nothing | No LAANC, UTM or USS integration |
| Aircraft | Simulated vehicle profiles with declared parameters | No airworthiness, design or maintenance evidence |
| Endurance and weather | Declared power ceilings and reserves in mission validation | Not electrical measurements; no weather model beyond declared wind |
| Crew and procedures | Explicit operator authority, RC override and kill in simulation; modeled fleet handover and cancellation | No procedures, training or emergency response |
| Records | Hash chained host runtime diagnostics journal | Not a full mission flight log from an aircraft |

A passing simulation, a modeled delivery receipt or a source license supplies none of the
approvals above. Before any proposed operation the evidence case must bind the actual aircraft,
crew, route, volumes and authority decisions, as the cargo guide says.

# Methodology

Model versions: simulation `sim-1.0.0`, optimisation `opt-1.0.0`, agents `agents-1.0.0`, metrics `metrics-1.0.0`. Every stored run records these versions.

## Synthetic network

The network has 8 hospitals in three tiers. Two are tertiary (260 beds, 40 ICU), three secondary and three primary. There are 15 population zones on a jittered grid, each with a synthetic population, a vulnerability score and an access priority. There are also 20 ambulances based in zones, and 2 supply depots (D01 north, D02 south), each supplying its own hospitals.

Three kinds of connection link these entities. Road links join each zone to its three nearest hospitals and two nearest zones. Referral links run between hospitals. Supply links run from depot to hospital, including cross-depot links that only the coordinated strategies use. Travel times come from NetworkX shortest paths and respond to closed or slowed links. The network seed (`TWINCARE_NETWORK_SEED`, default 2026) fixes the geography.

## Simulation (SimPy, hourly clock)

- **Demand.** Each zone generates a Poisson process with diurnal factor `1 + 0.25·sin(2π(t−8)/24)`, sampled by thinning. A heatwave with multiplier m scales a zone's rate by `1 + (m−1)(0.5 + vulnerability)`. All arrivals for a seed are generated before the run, independently of strategy (common random numbers), so strategies compared on one seed face identical demand.
- **Admission.** A patient is admitted only when all of these hold: a usable bed is free; staff are within the patients-per-staff ratio; ICU room exists if the case is critical; the hospital is under its hourly intake cap (halved during a workforce shortage); supplies (consumables, critical kits) are available; and the facility is eligible for the case. Otherwise the patient waits or is redirected, at most three times. Unmet demand is demand not admitted within 8 simulated hours.
- **Supply.** Depots deliver every 8 hours. Under the baseline, each hospital gets a pro-rata share from its own depot only. The coordinated strategies allocate across depots with an LP.
- **Disruptions.** There are six types: heatwave, demand surge, workforce shortage, supply disruption, transport disruption (severity ≥ 0.9 closes links) and infrastructure disruption. Each has targets, severity or multiplier, a start hour and a duration. Validation rejects wrong target kinds, duplicate targets, events starting after the horizon, contradictory overlapping events, and scenarios that take every hospital offline.
- **Cascades.** These are recorded as the model runs, never scripted. Each propagation record has a cause (`disruption`, `under_delivery`, `supply_shortage`, `demand_redirect`, `overload_from_redirects`, `access_loss`) and a depth in its chain.
- **Network status.** The network is *critical* when 2 or more facilities are critical or offline, or at least 10% of demand went unmet over the last 6 hours. It is *under pressure* when 3 or more facilities are at or above 90% occupancy, or there is any shortage, a waiting queue above 10, or any unmet demand. It is *recovering* for 6 hours after pressure ends, and *normal* otherwise.

## Strategies

| Strategy | Patient flow | Supply |
|---|---|---|
| Independent baseline | Nearest eligible hospital; redirect on refusal | Own depot, pro-rata |
| Coordinated optimisation | LP plan every 4 h: quotas and bed reservations per zone and hospital | LP across depots |
| Equity-aware optimisation | As coordinated, with demand weighted by vulnerability (λ) and a disparity penalty (δ). Vulnerable zones retry twice as fast | LP across depots |

LP objective:

```
min  α·Σ w_z·(2·u_crit + u_gen) + β·Σ travel·x + γ·Σ cost_h·x + δ·D
```

Defaults are α = 10, β = 0.02 and γ = 0.5; the equity strategy adds δ = 25 and λ = 1.5. The constraints cover zone demand, facility capacity (beds, staff, intake, supplies), critical capacity, eligibility and route availability, ambulance hours, and non-negativity. With `require_full_coverage`, unmet demand is forced to zero, and impossible problems are reported as infeasible. An independent validator recomputes every constraint on each returned allocation.

## Agents

The agents run as a LangGraph state graph. Population, Hospital, Supply Chain and Mobility read the recorded simulation in parallel. Red Team then runs a vulnerability analysis, Defence merges the proposals, and the Scientific Evaluator checks integrity and claims. Every decision record contains the input references, an observation, the proposed action, the constraints checked, an explanation, the execution status and the reasoning source.

Defence interventions are bounded: surge beds ≤ 15% of a hospital's beds, staff redeployment ≤ 10% of staff, and at most 6 ambulance moves. Items outside these bounds are rejected, never clipped. Confidence is left null because the agents are rule-based and no calibrated estimate exists. The optional LLM layer only rewrites the records in words.

## Metrics

| Metric | Definition |
|---|---|
| Unmet demand | Demand units not admitted within 8 simulated hours; demand still waiting at the horizon is censored and excluded |
| Average wait | Arrival to admission, over admitted demand, including ambulance wait and travel |
| Overload hours | Facility-hours with occupancy ≥ 90% of effective beds |
| Shortage hours | Facility-hours with any resource below 25% of par |
| Recovery time | Hours after the last disruption ends until the recovery condition holds for 3 consecutive hours: no critical, offline or short facility; at most 2 overloaded; network occupancy < 85%; no unmet demand in the hour; queue ≤ 10. Null (censored) if never reached |
| Access disparity | Maximum minus minimum zone unmet share, over zones with ≥ 10 resolved units |
| Vulnerable gap | Unmet share in the most vulnerable third of zones minus the share in the rest |

## Statistics

Each trial runs every condition on the same seed (a paired design). Summaries give the mean, median, SD, minimum, maximum and a 95% t-interval. Paired differences (condition − baseline) get a two-sided Wilcoxon signed-rank test when there are at least 6 trials. p-values are not corrected for multiple comparisons. Censored recovery times are excluded and counted separately.

## Hypotheses

- **H1.** Coordination reduces unmet demand and recovery time compared with independent operation.
- **H2.** Equity-aware optimisation reduces access disparity, with at most a small loss of efficiency.
- **H3.** Compound disruptions cause more harm than the sum of their components. The Red Team simulates each component of the chosen attack in isolation and reports the compound excess.

## Limitations

The network is synthetic and uncalibrated. The model has an hourly granularity, no clinical acuity beyond critical and general cases, and no staff fatigue or behaviour. Effect sizes describe this model only.

# Multi-hazard intelligence

TWINCARE watches public sources for anything that could affect the synthetic Bengaluru healthcare network. It turns what it finds into explainable risk estimates. When a person approves, it turns a threat into a scenario for the existing simulation, agents, optimisation and evaluator.

The code is in `backend/app/intelligence/` and the routes are under `/api/intelligence`.

```
providers.py ─► engine.refresh() ─► repository "intelligence" (one cache doc per provider + "health")
                       │
                       ▼
       raw threats (normalised Threat model, freshness, dedupe)
                       │
local.py (simulated + derived resource threats) ─┤
                       ▼
risk.assess(): exposure ─► effects ─► impact per horizon ─► risk score ─► actions
                       │
                       ▼
proposal (scenario draft, awaiting approval) ─► approve ─► Scenario (origin "threat_intelligence")
                       └─► /api/exercises (Red Team ─► Blue Team ─► tested fixes) ─► history and reports
```

## What is real, what is estimated, what is simulated

Every threat carries a `nature` and a `disclaimer`, and the interface labels each one.

| Nature | Meaning | Example |
|---|---|---|
| `observed` | Reported by an authoritative feed | A USGS earthquake, a GDACS alert, a NASA EONET event |
| `forecast` | Worked out by TWINCARE from a forecast using documented thresholds. **Not an official warning.** | Heat, heavy rain, wind or flood exposure from weather data |
| `derived` | Calculated from the synthetic network's own state | A hospital that would run short of stock without deliveries |
| `simulated` | A what-if entered by a user | A power outage, water failure, road closure or depot failure |

Facilities, stock, staff and patients are all synthetic. They sit at real Bengaluru neighbourhood coordinates. Real hospitals from OpenStreetMap are shown only as a separate reference layer and never feed the simulation.

## Providers

| Id | Source | Covers | Key | Refresh |
|---|---|---|---|---|
| `weather` | [Open-Meteo](https://open-meteo.com) for all 15 district centres; falls back to [MET Norway](https://api.met.no) for one city point (no gusts) | 72-hour hourly forecast: heat, heavy rain, intense bursts, wind, rain-driven flood exposure | none | 60 min |
| `air_quality` | Open-Meteo Air Quality (CAMS) | PM2.5 against India's 24-hour standard and CPCB AQI bands | none | 2 h |
| `river_flood` | Open-Meteo Flood API (GloFAS) | River discharge against its own 30-day mean | none | 6 h |
| `usgs` | [USGS FDSN](https://earthquake.usgs.gov/fdsnws/event/1/) | Earthquakes of M3 or more within 2,000 km in the last 30 days | none | 15 min |
| `gdacs` | [GDACS](https://www.gdacs.org) | Earthquakes, cyclones, floods, wildfires, droughts and volcanoes within 2,500 km; affected-area polygons for the 4 nearest | none | 30 min |
| `eonet` | [NASA EONET](https://eonet.gsfc.nasa.gov) | Open wildfire, storm, flood, landslide and volcano events | none | 60 min |
| `firms` | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov) | VIIRS fire hotspots within about 55 km | `TWINCARE_FIRMS_MAP_KEY` | 60 min |
| `tomtom` | [TomTom Traffic Incidents](https://developer.tomtom.com) | Road closures, accidents and flooding inside the network area | `TWINCARE_TOMTOM_API_KEY` | 10 min |
| `osm_facilities` | OpenStreetMap through Overpass (several mirrors) | Real hospitals and clinics, as a reference layer | none | 7 days |
| `osrm` | [OSRM](https://project-osrm.org), public server by default | Road distance, free-flow time and alternatives, on request | none | cached 7 days |

**Failure handling.**
- Each provider runs in its own thread with a 45-second limit. Requests time out, retry once, and treat HTTP 429 as "rate limited".
- A failing provider is marked in `/sources` and its last good data is kept, labelled stale. The other providers, and every simulation, carry on.
- A failing provider is retried at most every `min(ttl, 10)` minutes.
- A forced refresh has a 60-second cooldown.
- If a key is missing, that provider reports `not_configured` and is skipped.

**Deduplication.** Events from different feeds that share a hazard family are merged into one threat when they are within 50 km (150 km for storms) and 48 hours of each other. The merged threat lists every source.

**Freshness.**
- `fresh`: within the provider's refresh interval.
- `stale`: up to 3 times that interval.
- `expired`: older. Ended events are hidden unless `include_ended=true`.

## Forecast thresholds

Each threshold list runs low / moderate / high / severe.

| Hazard | Metric | Thresholds | Basis |
|---|---|---|---|
| Heat | Feels-like °C | 35 / 37 / 40 / 43 | TWINCARE thresholds informed by IMD heatwave criteria and heat-index bands |
| Heavy rain | mm in 24 h | 35.6 / 64.5 / 115.6 / 204.5 | IMD rainfall categories |
| Intense burst | mm in 1 h | 10 / 20 / 35 / 50 | TWINCARE (urban waterlogging) |
| Wind | km/h gusts | 40 / 50 / 62 / 89 | Beaufort (gale 62, storm 89) |
| Flood exposure | mm in 72 h | 60 / 100 / 150 / 250 | TWINCARE proxy, not a flood forecast |
| River discharge | × 30-day mean, when the peak is at least 5 m³/s | 2 / 3 / 5 / 8 | TWINCARE |
| Air quality | 24-h PM2.5 µg/m³ | 60 / 90 / 120 / 250 | India NAAQS (60), CPCB AQI bands |

A district is exposed when its own forecast point crosses the threshold. With the MET Norway fallback there is only one city point, so every district shares it, and the interface says so.

## Exposure

- Distances are Haversine distances (R = 6371.0088 km) from each synthetic facility to the threat.
- For a mapped polygon, the distance is to the polygon edge, or 0 inside it.
- For a point event, the distance is to the point. "Inside" then means within the documented reach. The map draws that reach as a **dashed** circle, an estimate rather than a mapped boundary.
- "Near" means within a further 10 km.
- Ambulances are placed at their base district's centre.

Earthquake reach uses the Bakun and Wentworth (1997) intensity relation:

```
MMI = 3.67 + 1.17 M − 3.19 log10(max(D, 10 km))
reach = distance at which MMI falls to 5
```

It was calibrated on Californian data, so TWINCARE uses it only to rank exposure, not to predict damage.

## From threat to simulation effects

Effects reuse the simulator's existing disruption types. Each type is listed below by severity: low / moderate / high / severe. Capacity values are fractions lost; demand values are multipliers.

| Threat | Effects |
|---|---|
| Heat | `heatwave` with multiplier `1 + 0.05 × (peak feels-like − 33)`, clipped to 1.1–1.9; the simulator scales it by `0.5 + vulnerability` |
| Poor air | `demand_surge` with `1 + 0.002 × (PM2.5 − 60)`, capped at 1.3 |
| Heavy or intense rain | `transport_disruption` 0.2 / 0.35 / 0.55 / 0.8 |
| Flood exposure | `transport_disruption` 0.3 / 0.5 / 0.7 / 0.95 (a flood event also adds `infrastructure_disruption` up to 0.35) |
| Wind, storm, cyclone | Transport and infrastructure loss; a cyclone also adds a demand surge of up to ×1.4 |
| Earthquake | By the estimated MMI at the network: MMI 5 / 6 / 7 / 8 gives infrastructure loss 0.1 / 0.25 / 0.5 / 0.75 and demand ×1.15 / 1.4 / 1.8 / 2.2 |
| Simulated outage | Power: the chosen severity as infrastructure loss. Water, and delivery delays: 60% of it. Communications: dispatch slowdown. Road closure: 0.95. Depot failure: supply loss at the depot |

In the simulator a transport severity `s` multiplies link travel time by `1 + 3s`. A severity of 0.9 or more closes the link.

## Impact per horizon (6, 12, 24, 48, 72 h)

For each horizon, TWINCARE counts how many hours of the threat fall inside the window. It then works out:

- **Extra patients:** `BASE_TOTAL_DEMAND (43 per hour) × each exposed district's share of population × (multiplier − 1) × hours in the window`.
- **Usable beds lost:** `beds × severity` at each exposed hospital.
- **Added ambulance minutes:** the synthetic travel model's minutes × `3 × severity` on the affected links.
- **Supply dependency:** the hospitals served by an affected depot, with their backup depot and its travel time.

Every figure carries its own "how" text and a list of assumptions. All numbers come from these deterministic rules. No language model produces or changes them.

## Risk score

```
risk = severity × confidence × exposure × timing      (each 0–1)
severity   low 0.25, moderate 0.5, high 0.75, severe 1.0
confidence low 0.5, medium 0.75, high 1.0
exposure   inside 1.0, near 0.4, outside 0
timing     starts within 24 h → 1.0, 48 h → 0.8, 72 h → 0.6, later → 0.3, ended → 0
level      high ≥ 0.55, moderate ≥ 0.3, low > 0, otherwise none
```

## Approval workflow

1. `POST /api/intelligence/proposals {threat_ids, horizon_hours}` builds a scenario draft from the chosen threats. Simulation hour 0 is now. The duration is `min(168, max(48, end of the last effect + 24))`. The draft is validated with the existing scenario validator. It is stored as `awaiting_approval`, and nothing runs. A threat with no effect inside the horizon is listed under `skipped`. If nothing is left, the call returns `422 nothing_to_simulate`.
2. `POST /proposals/{id}/approve` saves a normal Scenario with `origin: "threat_intelligence"` and `source_threats`, a snapshot of the threats with their sources. A second approve or reject returns `409`.
3. The Preparedness Planner then starts `POST /api/exercises {scenario_id}`, the existing Red Team → Blue Team → tested-fixes mission. Every later step uses the existing engines and constraint validation unchanged.

## Network analysis (`GET /geo/network`)

- Zone access: the nearest hospital by distance and by synthetic travel time, and beds within 5 and 10 km.
- Bed concentration as a Herfindahl index.
- Articulation points and bridge links of the road graph.
- The added travel time for each district if each hospital were lost.
- Depot dependency with the backup depot.
- The busiest links by betweenness.
- Stock cover: hours until the 25% shortage line at normal demand with no deliveries.

## Transport

`GET /geo/route?from=&to=` returns:

- the straight-line distance;
- the OSRM road distance and free-flow time, with up to two alternatives;
- the detour ratio;
- the synthetic graph's minutes;
- any current threat footprints the route passes through or near.

Drive times are free-flow estimates. **TWINCARE has no live traffic** unless a TomTom key is set, and even then it reports incidents only, not speeds. If OSRM does not answer, the synthetic road graph is used and labelled as such.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `TWINCARE_INTEL_OFFLINE` | `false` | `true` disables every outbound call (tests, air-gapped demos). Simulated threats still work |
| `TWINCARE_INTEL_REFRESH_MINUTES` | `30` | Background refresh interval; `0` refreshes only on request |
| `TWINCARE_INTEL_CONTACT` | empty | Contact added to the User-Agent. MET Norway and Nominatim-style services ask for one |
| `TWINCARE_FIRMS_MAP_KEY` | empty | Enables NASA FIRMS hotspots (free key) |
| `TWINCARE_TOMTOM_API_KEY` | empty | Enables TomTom road incidents |
| `TWINCARE_OSRM_URL` | `https://router.project-osrm.org` | Routing server. Use your own for production volumes |

Keys are read only by the backend and never sent to the browser.

## Database

There are no schema changes. Three new collections use the existing repository (SQLite or Postgres):

- `intelligence`: provider cache, health and route cache.
- `threats`: simulated threats.
- `threat_proposals`.

Scenarios gained an optional `source_threats` field.

## Limitations

- Forecast-derived threats are TWINCARE's interpretation of a forecast. They are not IMD, KSNDMC or BBMP warnings.
- The MET Norway fallback has one point for the city and no gusts.
- The flood indicators are proxies. There is no inundation model.
- The earthquake intensity relation is not calibrated for peninsular India.
- Effect sizes and thresholds are TWINCARE assumptions, documented above, and are not clinically or operationally validated.
- No live traffic speeds, power-grid, water-utility, telecom or hospital-inventory feed is used. Those disruptions are simulated inputs only.
- Public OSRM and Overpass servers are rate-limited and may be unreachable from some networks. Overpass failed from the development machine, so the OSM layer is verified only through its error handling.
- The background refresher runs in the API process. On hosts that sleep (Render free), data is refreshed when the service wakes and on request.

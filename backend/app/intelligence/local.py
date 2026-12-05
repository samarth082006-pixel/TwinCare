"""Infrastructure and resource intelligence built from the synthetic network and user input.

There is no public live feed for hospital power, water, communications or stock levels in the
covered area, and TWINCARE has no access to private hospital or supplier systems. So:
- infrastructure disruptions come from user-entered, clearly labelled simulated inputs;
- resource risks are derived from the synthetic network's stock levels and consumption model;
- the structural analysis (single points of failure, dependencies, concentration) is deterministic.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any

import networkx as nx

from app.database.repository import get_repo
from app.intelligence.geo import haversine_km
from app.intelligence.models import SUBTYPE_LABEL, SimulatedThreatIn, Source, Threat, iso, now_utc, parse_time
from app.simulation.engine import CONSUMPTION, SHORTAGE_THRESHOLD, URGENCY_SHARE
from app.simulation.network import BASE_TOTAL_DEMAND, TravelModel

SIM_DISCLAIMER = "Simulated disruption entered in TWINCARE. It is not a detected real-world event."
TARGET_KIND = {"power_outage": "hospital", "water_supply": "hospital", "facility_capacity": "hospital",
               "communications": "zone", "road_closure": "zone_or_hospital", "depot_failure": "depot", "delivery_delay": "depot"}
SIM_CATEGORY = {"power_outage": "infrastructure", "water_supply": "infrastructure", "facility_capacity": "infrastructure",
                "communications": "infrastructure", "road_closure": "transport", "depot_failure": "resource", "delivery_delay": "resource"}


def _sev_label(x: float) -> str:
    return "severe" if x >= 0.8 else "high" if x >= 0.55 else "moderate" if x >= 0.3 else "low"


def validate_targets(body: SimulatedThreatIn, network: dict[str, Any]) -> list[str]:
    ids = {"hospital": {h["id"] for h in network["hospitals"]}, "zone": {z["id"] for z in network["zones"]},
           "depot": {d["id"] for d in network["depots"]}}
    kind = TARGET_KIND[body.subtype]
    allowed = ids["zone"] | ids["hospital"] if kind == "zone_or_hospital" else ids[kind]
    return [t for t in body.targets if t not in allowed]


def create_simulated(body: SimulatedThreatIn, network: dict[str, Any], new_id: str) -> dict[str, Any]:
    now = now_utc()
    names = {e["id"]: e["name"] for k in ("hospitals", "zones", "depots") for e in network[k]}
    start = now + timedelta(hours=body.starts_in_hours)
    label = SUBTYPE_LABEL[body.subtype]
    t = Threat(
        id=new_id, category=SIM_CATEGORY[body.subtype], subtype=body.subtype,
        title=f"Simulated {label.lower()}: {', '.join(names[x] for x in body.targets[:3])}{'…' if len(body.targets) > 3 else ''}",
        summary=body.note or f"{label} at {len(body.targets)} location(s), severity {body.severity:.0%}, for {body.duration_hours:g} hours.",
        nature="simulated", geometry={"type": "Entities", "ids": body.targets}, footprint="entities",
        detected_at=iso(now), starts_at=iso(start), ends_at=iso(start + timedelta(hours=body.duration_hours)),
        severity=_sev_label(body.severity), magnitude={"value": body.severity, "unit": "fraction of capacity lost"},
        confidence="high", data_quality="User input; exposure follows exactly from the chosen targets.",
        status="active" if body.starts_in_hours == 0 else "forecast",
        sources=[Source(provider="user", name="Simulated input (TWINCARE user)", updated_at=iso(now))],
        disclaimer=SIM_DISCLAIMER, details={"severity_fraction": body.severity},
    )
    return t.model_dump(mode="json")


def simulated_threats() -> list[dict[str, Any]]:
    now = now_utc()
    out = []
    for t in get_repo().list("threats", limit=200):
        end = parse_time(t.get("ends_at"))
        if end and end < now:
            t["status"] = "ended"
        elif parse_time(t.get("starts_at")) and parse_time(t["starts_at"]) <= now:
            t["status"] = "active"
        out.append(t)
    return out


# --------------------------------------------------------------------------- resources
def consumption_per_hour(network: dict[str, Any]) -> dict[str, dict[str, float]]:
    """Expected stock use per hospital per hour at baseline demand.

    Network demand (43 units/h) is shared across hospitals in proportion to beds; each admission
    uses CONSUMPTION[class] units, weighted by the demand-class shares. Same constants as the engine.
    """
    beds = {h["id"]: h["total_beds"] for h in network["hospitals"]}
    total = sum(beds.values())
    per_adm = {r: sum(URGENCY_SHARE[c - 1] * CONSUMPTION[c].get(r, 0.0) for c in CONSUMPTION) for r in ("consumables", "critical_kits")}
    return {hid: {r: BASE_TOTAL_DEMAND * b / total * per_adm[r] for r in per_adm} for hid, b in beds.items()}


def resource_status(network: dict[str, Any]) -> list[dict[str, Any]]:
    """Hours of stock cover per hospital without resupply, and the depot each one depends on."""
    use = consumption_per_hour(network)
    out = []
    for h in network["hospitals"]:
        row = {"hospital_id": h["id"], "name": h["name"], "depot_id": h["depot_id"], "resources": {}}
        for r, par in (h.get("inventory_par") or {}).items():
            stock = (h.get("inventory") or {}).get(r, 0.0)
            rate = use[h["id"]][r]
            row["resources"][r] = {
                "stock": round(stock, 1), "par": par, "use_per_hour": round(rate, 2),
                "hours_of_cover": round(stock / rate, 1) if rate > 0 else None,
                "hours_to_shortage": round(max(0.0, stock - SHORTAGE_THRESHOLD * par) / rate, 1) if rate > 0 else None,
            }
        out.append(row)
    return out


def derived_resource_threats(network: dict[str, Any]) -> list[dict[str, Any]]:
    """A hospital already below half its par stock that would reach the shortage line within 72 h with no deliveries."""
    now = now_utc()
    out = []
    for row in resource_status(network):
        for r, v in row["resources"].items():
            h2s = v["hours_to_shortage"]
            # Only stock that is already low counts as a risk; full stock always "runs out" without deliveries.
            if h2s is None or h2s > 72 or v["stock"] >= 0.5 * v["par"]:
                continue
            sev = "high" if h2s <= 24 else "moderate" if h2s <= 48 else "low"
            out.append(Threat(
                id=f"res:{row['hospital_id']}:{r}", category="resource", subtype="inventory_shortage",
                title=f"{row['name']}: {r.replace('_', ' ')} would run short in {h2s:g} h without deliveries",
                summary=f"Stock {v['stock']:g} of par {v['par']:g}; expected use {v['use_per_hour']:g} per hour at normal demand. Depends on depot {row['depot_id']}.",
                nature="derived", geometry={"type": "Entities", "ids": [row["hospital_id"]]}, footprint="entities",
                detected_at=iso(now), starts_at=iso(now), ends_at=iso(now + timedelta(hours=h2s)), severity=sev, confidence="medium",
                data_quality="Synthetic stock levels and the simulation's consumption model; not a real inventory.",
                status="forecast", sources=[Source(provider="network", name="TWINCARE synthetic network", updated_at=iso(now))],
                details={"resource": r, **v, "depot_id": row["depot_id"]},
            ).model_dump(mode="json"))
    return out


# --------------------------------------------------------------------------- structure
def network_analysis(network: dict[str, Any]) -> dict[str, Any]:
    """Accessibility, concentration, dependencies and single points of failure of the synthetic network."""
    tm = TravelModel(network)
    road = tm.graph(include_supply=False)
    full = tm.graph(include_supply=True)
    hospitals, zones, depots = network["hospitals"], network["zones"], network["depots"]
    hmap = {h["id"]: h for h in hospitals}

    access = []
    for z in zones:
        dists = sorted(((haversine_km(z["latitude"], z["longitude"], h["latitude"], h["longitude"]), h) for h in hospitals), key=lambda x: x[0])
        mins = sorted(((tm.minutes(z["id"], h["id"]), h) for h in hospitals), key=lambda x: x[0])
        beds5 = sum(h["total_beds"] for d, h in dists if d <= 5)
        beds10 = sum(h["total_beds"] for d, h in dists if d <= 10)
        tertiary = min((m for m, h in mins if h["facility_type"] == "tertiary"), default=None)
        access.append({"zone_id": z["id"], "name": z["name"], "population": z["synthetic_population"], "vulnerability": z["vulnerability_score"],
                       "nearest_hospital": dists[0][1]["name"], "nearest_hospital_km": round(dists[0][0], 2),
                       "nearest_by_time": mins[0][1]["name"], "nearest_minutes": round(mins[0][0], 1),
                       "tertiary_minutes": round(tertiary, 1) if tertiary is not None else None,
                       "beds_within_5km": beds5, "beds_within_10km": beds10,
                       "hospitals_within_10km": sum(1 for d, _ in dists if d <= 10)})

    total_beds = sum(h["total_beds"] for h in hospitals)
    shares = [h["total_beds"] / total_beds for h in hospitals]
    hhi = round(sum(s * s for s in shares), 3)

    # Single points of failure: nodes whose loss disconnects the road graph, and bridge links.
    art = sorted(nx.articulation_points(road))
    bridges = sorted("-".join(sorted(e)) for e in nx.bridges(road))
    # Hospitals whose loss most increases access time (re-run shortest paths without them).
    impact = []
    base = {z["id"]: min(tm.minutes(z["id"], h["id"]) for h in hospitals) for z in zones}
    for h in hospitals:
        g = road.copy()
        g.remove_node(h["id"])
        worse, worst = 0, 0.0
        for z in zones:
            try:
                d = nx.single_source_dijkstra_path_length(g, z["id"], weight="minutes")
                m = min(d.get(o["id"], float("inf")) for o in hospitals if o["id"] != h["id"])
            except nx.NodeNotFound:
                m = float("inf")
            if m > base[z["id"]] + 0.5:
                worse += 1
                worst = max(worst, m - base[z["id"]])
        impact.append({"hospital_id": h["id"], "name": h["name"], "beds": h["total_beds"], "share_of_beds": round(h["total_beds"] / total_beds, 3),
                       "zones_with_longer_trips_if_lost": worse, "largest_added_minutes": round(worst, 1) if worst != float("inf") else None})
    impact.sort(key=lambda x: (-x["zones_with_longer_trips_if_lost"], -x["beds"]))

    deps = []
    for d in depots:
        served = [h for h in hospitals if h["depot_id"] == d["id"]]
        alt = []
        for h in served:
            g = full.copy()
            g.remove_node(d["id"])
            others = [o["id"] for o in depots if o["id"] != d["id"]]
            reach = [o for o in others if o in g and h["id"] in g and nx.has_path(g, o, h["id"])]
            alt.append({"hospital_id": h["id"], "name": h["name"], "backup_depot": reach[0] if reach else None,
                        "primary_minutes": round(tm.supply_minutes(d["id"], h["id"]), 1),
                        "backup_minutes": round(tm.supply_minutes(reach[0], h["id"]), 1) if reach else None})
        deps.append({"depot_id": d["id"], "name": d["name"], "hospitals_served": len(served),
                     "beds_served": sum(h["total_beds"] for h in served), "share_of_beds": round(sum(h["total_beds"] for h in served) / total_beds, 3),
                     "hospitals": alt})

    edge_bc = nx.edge_betweenness_centrality(road, weight="minutes", normalized=True)
    bottlenecks = sorted(({"link": road.edges[e]["id"], "between": list(e), "betweenness": round(v, 3), "minutes": round(road.edges[e]["minutes"], 1)}
                          for e, v in edge_bc.items()), key=lambda x: -x["betweenness"])[:6]
    for b in bottlenecks:
        b["names"] = [(hmap.get(x) or next((z for z in zones if z["id"] == x), {})).get("name", x) for x in b["between"]]

    return {
        "zone_access": access, "bed_concentration_hhi": hhi,
        "bed_concentration_note": "Herfindahl index of bed shares across hospitals: 1/8 = 0.125 if all eight were equal, 1.0 if one hospital had every bed.",
        "articulation_points": art, "bridge_links": bridges, "hospital_loss_impact": impact, "depot_dependency": deps,
        "bottleneck_links": bottlenecks,
        "method": ("Travel minutes use the network's synthetic road graph. Articulation points and bridges are graph-theory single points of failure. "
                   "Bottlenecks rank links by edge betweenness (share of shortest trips that use them)."),
        "synthetic": True,
    }

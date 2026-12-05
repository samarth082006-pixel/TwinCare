"""Exposure, near-future impact, risk scoring, recommended actions and scenario proposals.

All numbers come from the deterministic rules below and the synthetic network. The AI agents
can interpret them later but never produce them. Effects reuse the simulator's own disruption
types, so an approved proposal runs through the existing engine unchanged.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta
from typing import Any

from app.intelligence.geo import NEAR_KM, distance_to_geometry_km, entities, exposure_class, haversine_km
from app.intelligence.local import resource_status
from app.intelligence.models import CONFIDENCE_WEIGHT, SEVERITY_SCORE, SUBTYPE_LABEL, now_utc, parse_time
from app.simulation.network import TravelModel

HORIZONS = (6, 12, 24, 48, 72)
SEV_INDEX = {"low": 0, "moderate": 1, "high": 2, "severe": 3}

# Effect rules: subtype -> list of (disruption type, parameter by severity [low, moderate, high, severe]).
# Demand values are multipliers; the others are the fraction of capacity lost. TWINCARE assumptions.
EFFECTS: dict[str, list[tuple[str, list[float]]]] = {
    "heavy_rain": [("transport_disruption", [0.2, 0.35, 0.55, 0.8])],
    "intense_rain": [("transport_disruption", [0.2, 0.35, 0.55, 0.8])],
    "flood_indicator": [("transport_disruption", [0.3, 0.5, 0.7, 0.95])],
    "flood": [("transport_disruption", [0.3, 0.5, 0.7, 0.95]), ("infrastructure_disruption", [0.0, 0.1, 0.2, 0.35])],
    "strong_wind": [("transport_disruption", [0.1, 0.2, 0.35, 0.5]), ("infrastructure_disruption", [0.0, 0.0, 0.15, 0.3])],
    "severe_storm": [("transport_disruption", [0.2, 0.35, 0.5, 0.7]), ("infrastructure_disruption", [0.0, 0.1, 0.15, 0.3])],
    "cyclone": [("transport_disruption", [0.3, 0.5, 0.7, 0.9]), ("infrastructure_disruption", [0.05, 0.1, 0.2, 0.35]),
                ("demand_surge", [1.05, 1.15, 1.25, 1.4])],
    "wildfire": [("demand_surge", [1.05, 1.1, 1.15, 1.25]), ("transport_disruption", [0.1, 0.2, 0.3, 0.5])],
    "landslide": [("transport_disruption", [0.5, 0.7, 0.9, 0.95])],
    "road_incident": [("transport_disruption", [0.2, 0.3, 0.4, 0.6])],
    "road_closure": [("transport_disruption", [0.95, 0.95, 0.95, 0.95])],
}
DEMAND_NOTE = {
    "heat": "Demand rises 5% per °C of peak feels-like temperature above 33 °C (cap +90%); the simulator then scales it by each district's vulnerability (0.5 + vulnerability), as in its Heatwave model.",
    "air_quality": "Demand rises 0.2% per µg/m³ of 24-hour PM2.5 above 60 (cap +30%), reflecting extra respiratory cases.",
}
EARTHQUAKE_BY_MMI = [(8, {"infrastructure_disruption": 0.75, "transport_disruption": 0.9, "demand_surge": 2.2}),
                     (7, {"infrastructure_disruption": 0.5, "transport_disruption": 0.6, "demand_surge": 1.8}),
                     (6, {"infrastructure_disruption": 0.25, "transport_disruption": 0.3, "demand_surge": 1.4}),
                     (5, {"infrastructure_disruption": 0.1, "demand_surge": 1.15})]

EFFECT_TEXT = {
    "demand_surge": "more patients", "heatwave": "more patients (heat)", "transport_disruption": "slower or blocked roads",
    "infrastructure_disruption": "fewer usable beds", "supply_disruption": "fewer supply deliveries", "workforce_shortage": "fewer staff",
}


# --------------------------------------------------------------------------- exposure
def _nearest_zone(lat: float, lon: float, zones: list[dict[str, Any]]) -> dict[str, Any]:
    return min(zones, key=lambda z: haversine_km(lat, lon, z["latitude"], z["longitude"]))


def exposure(threat: dict[str, Any], network: dict[str, Any]) -> dict[str, Any]:
    """Which synthetic entities lie inside or near the threat footprint, with distances."""
    g = threat["geometry"]
    zones = network["zones"]
    zmap = {z["id"]: z for z in zones}
    rows = []
    if g["type"] in ("Zones", "Entities"):
        ids = set(g.get("zone_ids") or g.get("ids") or [])
        listed_zones = {i for i in ids if i in zmap}
        for e in entities(network):
            if e["kind"] == "zone":
                inside = e["id"] in listed_zones
            elif e["kind"] == "ambulance":
                inside = _nearest_zone(e["lat"], e["lon"], zones)["id"] in listed_zones
            elif g["type"] == "Entities":
                inside = e["id"] in ids
            else:
                inside = _nearest_zone(e["lat"], e["lon"], zones)["id"] in listed_zones
            rows.append({**e, "distance_km": 0.0 if inside else None, "class": "inside" if inside else "outside"})
        method = ("Forecast grid: a district is exposed when its own forecast point crosses the threshold; facilities follow the district they sit in."
                  if g["type"] == "Zones" else "Exposure is exactly the entities chosen for this disruption.")
    else:
        reach = float(threat.get("impact_radius_km") or 0.0)
        for e in entities(network):
            d = distance_to_geometry_km(e["lat"], e["lon"], g)
            rows.append({**e, "distance_km": round(d, 2), "distance_to_footprint_km": round(max(0.0, d - reach), 2), "class": exposure_class(d, reach)})
        method = ("Haversine distance from each synthetic facility to the footprint polygon (0 inside it)." if g["type"] == "Polygon" else
                  f"Haversine distance to the event point; 'inside' means within the documented reach of {reach:g} km, "
                  f"'near' within a further {NEAR_KM:g} km. The reach is an estimate, not a mapped boundary.")
    by = {k: [r for r in rows if r["kind"] == k] for k in ("hospital", "zone", "depot", "ambulance")}
    exposed_zone_ids = [r["id"] for r in by["zone"] if r["class"] == "inside"]
    pop = sum(zmap[z]["synthetic_population"] for z in exposed_zone_ids)
    dists = [r["distance_km"] for r in rows if r.get("distance_km") is not None]
    cls = "inside" if any(r["class"] == "inside" for r in rows) else "near" if any(r["class"] == "near" for r in rows) else "outside"
    summary = {k: {"inside": sum(r["class"] == "inside" for r in v), "near": sum(r["class"] == "near" for r in v), "total": len(v)} for k, v in by.items()}
    return {
        "class": cls, "in_region": cls != "outside",
        "distance_to_network_km": round(min(dists), 1) if dists else None,
        "population_exposed": pop, "zones_exposed": exposed_zone_ids, "summary": summary,
        "hospitals": sorted(by["hospital"], key=lambda r: (r["class"] != "inside", r["class"] != "near", r.get("distance_km") or 0)),
        "zones": sorted(by["zone"], key=lambda r: (r["class"] != "inside", r.get("distance_km") or 0)),
        "depots": by["depot"], "ambulances": [r for r in by["ambulance"] if r["class"] != "outside"],
        "method": method, "coordinates_note": "Facility, district and depot coordinates are synthetic placements in real Bengaluru neighbourhoods.",
    }


# --------------------------------------------------------------------------- effects
def effects(threat: dict[str, Any], exp: dict[str, Any]) -> list[dict[str, Any]]:
    """Disruption events (simulator vocabulary) implied by the threat on the exposed entities."""
    sub, sev = threat["subtype"], threat.get("severity", "moderate")
    si = SEV_INDEX[sev]
    zones = exp["zones_exposed"]
    hosp = [h["id"] for h in exp["hospitals"] if h["class"] == "inside"]
    depots = [d["id"] for d in exp["depots"] if d["class"] == "inside"]
    mag = (threat.get("magnitude") or {}).get("value")
    out: list[dict[str, Any]] = []

    def add(type_, targets, **kw):
        if targets:
            out.append({"type": type_, "targets": sorted(set(targets)), **kw})

    if sub == "heat" and mag is not None:
        add("heatwave", zones, demand_multiplier=round(min(1.9, max(1.1, 1 + 0.05 * (float(mag) - 33))), 2), note=DEMAND_NOTE["heat"])
    elif sub == "air_quality" and mag is not None:
        add("demand_surge", zones, demand_multiplier=round(min(1.3, max(1.05, 1 + 0.002 * (float(mag) - 60))), 2), note=DEMAND_NOTE["air_quality"])
    elif sub == "earthquake":
        mmi = (threat.get("details") or {}).get("mmi_at_network") or 0
        for level, eff in EARTHQUAKE_BY_MMI:
            if mmi >= level:
                add("infrastructure_disruption", hosp, severity=eff["infrastructure_disruption"])
                if "transport_disruption" in eff:
                    add("transport_disruption", zones, severity=eff["transport_disruption"])
                add("demand_surge", zones, demand_multiplier=eff["demand_surge"])
                break
    elif sub in ("power_outage", "facility_capacity"):
        add("infrastructure_disruption", [t for t in threat["geometry"]["ids"] if t.startswith("H")], severity=_frac(threat))
    elif sub == "water_supply":
        add("infrastructure_disruption", [t for t in threat["geometry"]["ids"] if t.startswith("H")], severity=round(0.6 * _frac(threat), 2),
            note="A water failure is modelled as losing 60% of the stated severity in usable beds.")
    elif sub == "communications":
        add("transport_disruption", [t for t in threat["geometry"]["ids"] if t.startswith("Z")], severity=round(0.5 * _frac(threat), 2),
            note="Dispatch delays are modelled as slower ambulance trips (half the stated severity).")
    elif sub == "road_closure" and threat.get("nature") == "simulated":
        add("transport_disruption", threat["geometry"]["ids"], severity=max(0.9, _frac(threat)))
    elif sub == "depot_failure":
        add("supply_disruption", [t for t in threat["geometry"]["ids"] if t.startswith("D")], severity=_frac(threat))
    elif sub == "delivery_delay":
        add("supply_disruption", [t for t in threat["geometry"]["ids"] if t.startswith("D")], severity=round(0.6 * _frac(threat), 2),
            note="Delivery delays are modelled as 60% of the stated severity in lost distribution capacity.")
    elif sub == "inventory_shortage":
        add("supply_disruption", [(threat.get("details") or {}).get("depot_id")], severity=0.3)
    else:
        for type_, by_sev in EFFECTS.get(sub, []):
            v = by_sev[si]
            if not v:
                continue
            if type_ == "transport_disruption":
                add(type_, zones or hosp, severity=v)
            elif type_ == "infrastructure_disruption":
                add(type_, hosp, severity=v)
            elif type_ == "demand_surge":
                add(type_, zones, demand_multiplier=v)
    return out


def _frac(threat: dict[str, Any]) -> float:
    return float((threat.get("details") or {}).get("severity_fraction") or (threat.get("magnitude") or {}).get("value") or 0.5)


def window(threat: dict[str, Any], now: datetime) -> tuple[datetime, datetime]:
    start = parse_time(threat.get("starts_at")) or now
    end = parse_time(threat.get("ends_at"))
    if not end or end <= start:
        end = max(start, now) + timedelta(hours=24)  # unknown duration: assume 24 h (stated in assumptions)
    return max(start, now) if end > now else start, end


def overlap_hours(threat: dict[str, Any], now: datetime, horizon: int) -> float:
    s, e = window(threat, now)
    a, b = max(s, now), min(e, now + timedelta(hours=horizon))
    return max(0.0, (b - a).total_seconds() / 3600)


def impact(threat: dict[str, Any], exp: dict[str, Any], network: dict[str, Any], now: datetime, horizon: int,
           tm: TravelModel | None = None, stock: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Estimated operational impact within the horizon, from the effect rules and the synthetic network."""
    hrs = overlap_hours(threat, now, horizon)
    effs = effects(threat, exp)
    zmap = {z["id"]: z for z in network["zones"]}
    hmap = {h["id"]: h for h in network["hospitals"]}
    tm = tm or TravelModel(network)
    out: dict[str, Any] = {"horizon_hours": horizon, "hours_in_window": round(hrs, 1), "effects": effs, "figures": [], "assumptions": []}
    if hrs <= 0 or not effs:
        out["headline"] = "No expected effect on the network in this period." if exp["in_region"] else "Outside the network area: no expected effect."
        return out
    for ef in effs:
        t = ef["type"]
        if t in ("heatwave", "demand_surge"):
            extra = 0.0
            for z in ef["targets"]:
                m = ef["demand_multiplier"] - 1
                if t == "heatwave":
                    m *= 0.5 + zmap[z]["vulnerability_score"]
                extra += zmap[z]["demand_rate"] * m * hrs
            out["extra_patients"] = round(out.get("extra_patients", 0) + extra)
            out["figures"].append({"label": "Extra patients expected", "value": round(extra), "unit": "patients",
                                   "how": f"Σ district demand × added demand × {hrs:.0f} h in the period"})
        elif t == "transport_disruption":
            closed = ef["severity"] >= 0.9
            added = []
            for z in [x for x in ef["targets"] if x in zmap]:
                base = min(tm.minutes(z, h) for h in hmap)
                added.append(base * 3 * ef["severity"])
            avg = round(sum(added) / len(added), 1) if added else None
            out["added_trip_minutes"] = avg
            out["roads_closed"] = closed
            out["figures"].append({"label": "Roads closed" if closed else "Added minutes per ambulance trip",
                                   "value": "closed" if closed else avg, "unit": "" if closed else "min",
                                   "how": "Simulator rule: travel time × (1 + 3 × severity); severity 0.9 or more closes the link"})
        elif t == "infrastructure_disruption":
            beds = sum(hmap[h]["total_beds"] * ef["severity"] for h in ef["targets"] if h in hmap)
            out["beds_lost"] = round(out.get("beds_lost", 0) + beds)
            out["figures"].append({"label": "Usable beds lost", "value": round(beds), "unit": "beds", "how": "Σ beds at exposed hospitals × severity"})
        elif t == "supply_disruption":
            stock = stock if stock is not None else resource_status(network)
            hit = [r for r in stock if r["depot_id"] in ef["targets"]]
            first = min((r["resources"]["consumables"]["hours_to_shortage"] for r in hit), default=None)
            out["hospitals_supply_dependent"] = len(hit)
            out["first_shortage_hours"] = first
            out["figures"].append({"label": "Hospitals relying on the depot", "value": len(hit), "unit": "hospitals", "how": "Each hospital's assigned depot"})
            if first is not None:
                out["figures"].append({"label": "Earliest stock shortage if deliveries stop", "value": first, "unit": "h",
                                       "how": "(stock − 25% of par) ÷ expected use per hour at normal demand"})
        if ef.get("note"):
            out["assumptions"].append(ef["note"])
    if not parse_time(threat.get("ends_at")):
        out["assumptions"].append("The source gives no end time; TWINCARE assumes 24 hours.")
    out["assumptions"].append("Effect sizes are TWINCARE prototype assumptions applied to the synthetic network; they are estimates, not predictions of real outcomes.")
    parts = [f"{EFFECT_TEXT[e['type']]}" for e in effs]
    out["headline"] = "Expected: " + ", ".join(dict.fromkeys(parts)) + f" over {hrs:.0f} h."
    return out


# --------------------------------------------------------------------------- risk & actions
def risk_score(threat: dict[str, Any], exp: dict[str, Any], now: datetime) -> dict[str, Any]:
    sev = SEVERITY_SCORE[threat.get("severity", "moderate")]
    conf = CONFIDENCE_WEIGHT[threat.get("confidence", "medium")]
    expo = {"inside": 1.0, "near": 0.4, "outside": 0.0}[exp["class"]]
    s, e = window(threat, now)
    lead = max(0.0, (s - now).total_seconds() / 3600)
    if e <= now:
        timing = 0.0
    else:
        timing = 1.0 if lead <= 24 else 0.8 if lead <= 48 else 0.6 if lead <= 72 else 0.3
    score = round(sev * conf * expo * timing, 3)
    level = "high" if score >= 0.55 else "moderate" if score >= 0.3 else "low" if score > 0 else "none"
    return {"score": score, "level": level, "lead_time_hours": round(lead, 1),
            "factors": {"severity": sev, "confidence": conf, "exposure": expo, "timing": timing},
            "formula": "severity × confidence × exposure × timing (each 0-1)"}


ACTIONS = {
    "heatwave": ["Open cooling and rehydration points in {zones}.", "Raise emergency staffing at {hospitals} for the hot hours.",
                 "Pre-position ambulances in the most vulnerable exposed districts.", "Check stock of IV fluids and electrolytes."],
    "demand_surge": ["Prepare surge beds at {hospitals}.", "Stagger elective admissions during the period.", "Brief call-takers to triage by urgency."],
    "transport_disruption": ["Re-base ambulances so each exposed district has one on its side of the disruption.",
                             "Agree alternative routes with traffic police for {zones}.", "Warn hospitals of slower arrivals and transfers."],
    "infrastructure_disruption": ["Test backup generators and fuel at {hospitals}.", "Plan transfers of critical patients from {hospitals}.",
                                  "Confirm water storage and an alternative supplier."],
    "supply_disruption": ["Bring forward deliveries from the backup depot.", "Ask the affected hospitals to report stock twice a day.",
                          "Hold critical kits centrally for the worst-hit hospital."],
}


def actions(threat: dict[str, Any], exp: dict[str, Any], network: dict[str, Any]) -> list[str]:
    names = {e["id"]: e["name"] for k in ("hospitals", "zones", "depots") for e in network[k]}
    zones = [names[z] for z in exp["zones_exposed"]][:4]
    hosp = [h["name"] for h in exp["hospitals"] if h["class"] == "inside"][:3]
    fill = {"zones": ", ".join(zones) or "the exposed districts", "hospitals": ", ".join(hosp) or "the nearest hospitals"}
    out: list[str] = []
    for ef in effects(threat, exp):
        out += [a.format(**fill) for a in ACTIONS.get(ef["type"], [])]
    if not out:
        out = ["Keep monitoring: no effect on the network is expected from this event."] if not exp["in_region"] else ["Keep monitoring the situation."]
    if threat.get("nature") == "forecast":
        out.append("Check official IMD warnings before acting on a forecast-derived risk.")
    return list(dict.fromkeys(out))


def assess(threat: dict[str, Any], network: dict[str, Any], now: datetime | None = None, tm: TravelModel | None = None,
           stock: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    now = now or now_utc()
    tm = tm or TravelModel(network)
    exp = exposure(threat, network)
    return {
        **threat, "label": SUBTYPE_LABEL.get(threat["subtype"], threat["subtype"]),
        "exposure": exp, "risk": risk_score(threat, exp, now),
        "impact": {str(h): impact(threat, exp, network, now, h, tm, stock) for h in HORIZONS},
        "actions": actions(threat, exp, network),
    }


# --------------------------------------------------------------------------- proposals
def build_scenario(assessed: list[dict[str, Any]], horizon: int, now: datetime | None = None) -> tuple[dict[str, Any], list[str]]:
    """A ScenarioIn payload from assessed threats. Simulation hour 0 = now."""
    now = now or now_utc()
    events, skipped = [], []
    end_h = 0.0
    for t in assessed:
        effs = effects(t, t["exposure"])
        s, e = window(t, now)
        start_h = max(0.0, (s - now).total_seconds() / 3600)
        dur = min((e - now).total_seconds() / 3600, horizon) - start_h
        if not effs:
            skipped.append(f"{t['title']}: no exposed facility or no modelled effect.")
            continue
        if start_h >= horizon or dur <= 0:
            skipped.append(f"{t['title']}: does not fall inside the next {horizon} hours.")
            continue
        for ef in effs:
            ev = {"type": ef["type"], "targets": ef["targets"], "start_hour": round(start_h, 1), "duration_hours": round(max(1.0, dur), 1)}
            if "demand_multiplier" in ef:
                ev["demand_multiplier"] = ef["demand_multiplier"]
            else:
                ev["severity"] = ef["severity"]
            events.append(ev)
            end_h = max(end_h, start_h + max(1.0, dur))
    events = events[:12]
    types = {e["type"] for e in events}
    first = assessed[0]
    name = (f"Preparedness: {first['label']}" if len(assessed) == 1 else f"Preparedness: {len(assessed)} combined threats")[:80]
    desc = ("Proposed from live intelligence: " + "; ".join(t["title"] for t in assessed))[:560] + f" (next {horizon} h)."
    scenario = {
        "name": name, "description": desc[:600],
        "category": next(iter(types)) if len(types) == 1 else "compound",
        "disruption_events": events, "simulation_duration": int(min(168, max(48, math.ceil(end_h) + 24))), "random_seed": 42,
    }
    return scenario, skipped

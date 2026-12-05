"""HTTP API for live intelligence, geographic analysis, risk forecasts and threat-based proposals.

Additive only: no existing endpoint changes. Approval creates an ordinary scenario, which the
existing exercise (Red Team, Blue Team, optimisation, evaluation) then runs.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal, Optional

from fastapi import APIRouter, Query

from app.api.routes import APIError, not_found
from app.database.repository import get_repo, utcnow
from app.intelligence import engine, local, risk, transport
from app.intelligence.models import ProposalIn, SimulatedThreatIn, now_utc
from app.schemas.scenario import Scenario, ScenarioIn
from app.services import simulations, twin
from app.simulation.scenarios import validate_scenario

router = APIRouter(prefix="/api/intelligence", tags=["intelligence"])


@router.get("/threats")
def list_threats(scope: Literal["region", "all"] = "region", category: Optional[str] = Query(None, max_length=20),
                 include_ended: bool = False):
    items = engine.assessed_threats(scope=scope, include_ended=include_ended)
    if category:
        items = [t for t in items if t["category"] == category]
    return {"threats": items, "generated_at": utcnow(), "count": len(items)}


@router.get("/threats/{threat_id:path}")
def get_threat(threat_id: str):
    t = engine.get_assessed(threat_id)
    if not t:
        raise not_found("Threat", threat_id)
    return t


@router.post("/refresh")
def refresh():
    return engine.refresh(force=True)


@router.get("/sources")
def sources():
    return engine.sources()


@router.get("/environment")
def environment():
    """Current weather, hourly and daily forecast, air quality and river discharge as last fetched."""
    return {k: engine.provider_data(k) for k in ("weather", "air_quality", "river_flood")}


@router.get("/forecast")
def forecast(horizon: int = Query(24)):
    if horizon not in risk.HORIZONS:
        raise APIError(422, "invalid_horizon", f"horizon must be one of {', '.join(map(str, risk.HORIZONS))} hours.")
    now = now_utc()
    names = {e["id"]: e["name"] for k in ("hospitals", "zones", "depots") for e in twin.base_network()[k]}
    projections = []
    for t in engine.assessed_threats(scope="region"):
        imp = t["impact"][str(horizon)]
        if imp["hours_in_window"] <= 0:
            continue
        s, e = risk.window(t, now)
        exp = t["exposure"]
        projections.append({
            "threat_id": t["id"], "title": t["title"], "label": t["label"], "subtype": t["subtype"], "category": t["category"], "nature": t["nature"],
            "severity": t["severity"], "risk": t["risk"], "confidence": t["confidence"],
            "period": {"from": max(s, now).isoformat(timespec="minutes"), "to": min(e, now + timedelta(hours=horizon)).isoformat(timespec="minutes")},
            "area": {"zones": [names[z] for z in exp["zones_exposed"]], "population": exp["population_exposed"], "class": exp["class"]},
            "facilities": [{"id": h["id"], "name": h["name"], "class": h["class"], "distance_km": h.get("distance_km")} for h in exp["hospitals"] if h["class"] != "outside"],
            "impact": imp, "risk_factors": t["risk"]["factors"], "sources": t["sources"], "data_quality": t.get("data_quality"),
            "assumptions": imp["assumptions"], "actions": t["actions"], "disclaimer": t.get("disclaimer"),
        })
    live = [p for p in projections if p["impact"]["effects"]]
    compound = None
    if len(live) >= 2:
        compound = {
            "threat_ids": [p["threat_id"] for p in live], "titles": [p["title"] for p in live],
            "extra_patients": sum(p["impact"].get("extra_patients", 0) for p in live),
            "beds_lost": sum(p["impact"].get("beds_lost", 0) for p in live),
            "max_added_trip_minutes": max((p["impact"].get("added_trip_minutes") or 0 for p in live), default=0),
            "note": "Several threats overlap in this period. Figures are added together; the simulation captures how they interact.",
        }
    return {"horizon_hours": horizon, "generated_at": utcnow(), "projections": projections, "compound": compound}


@router.get("/summary")
def summary():
    """What the command centre needs in one call."""
    threats = engine.assessed_threats(scope="region")
    network = twin.base_network()
    view = twin.current_view()
    live = [t for t in threats if t["risk"]["level"] != "none"]
    now_t = [t for t in live if t["status"] == "active"]
    nxt = [t for t in live if t["status"] == "forecast"]
    hosp: dict[str, dict[str, Any]] = {}
    for t in live:
        for h in t["exposure"]["hospitals"]:
            if h["class"] == "inside":
                r = hosp.setdefault(h["id"], {"id": h["id"], "name": h["name"], "threats": [], "score": 0.0})
                r["threats"].append(t["label"])
                r["score"] = max(r["score"], t["risk"]["score"])
    for h in view["hospitals"]:
        if h.get("overloaded") or h.get("operational_status") in ("critical", "offline") or h.get("shortage"):
            r = hosp.setdefault(h["id"], {"id": h["id"], "name": h["name"], "threats": [], "score": 0.0})
            r["threats"].append("Over safe capacity in the latest run" if h.get("overloaded") else "Running short of supplies in the latest run")
            r["score"] = max(r["score"], 0.5)
    zones: dict[str, dict[str, Any]] = {}
    zmap = {z["id"]: z for z in network["zones"]}
    for t in live:
        for z in t["exposure"]["zones_exposed"]:
            r = zones.setdefault(z, {"id": z, "name": zmap[z]["name"], "population": zmap[z]["synthetic_population"],
                                     "vulnerability": zmap[z]["vulnerability_score"], "threats": []})
            r["threats"].append(t["label"])
    actions = []
    for t in live[:5]:
        actions += [{"action": a, "threat": t["label"], "threat_id": t["id"]} for a in t["actions"][:2]]
    pending = [p for p in get_repo().list("threat_proposals", limit=50) if p.get("status") == "awaiting_approval"]
    return {
        "generated_at": utcnow(),
        "threats_now": len(now_t), "threats_next": len(nxt),
        "highest": live[0] if live else None,
        "top_threats": [{k: t[k] for k in ("id", "title", "label", "category", "severity", "status", "nature", "starts_at", "ends_at", "risk")} for t in live[:6]],
        "hospitals_at_risk": sorted(hosp.values(), key=lambda r: -r["score"]),
        "areas_at_risk": sorted(zones.values(), key=lambda r: -len(r["threats"])),
        "resources": twin.summary(view) | {"stock_cover": local.resource_status(network)},
        "actions": actions[:8],
        "pending_proposals": [{k: p.get(k) for k in ("id", "name", "created_at", "horizon_hours", "threat_titles")} for p in pending],
        "sources": [{k: s.get(k) for k in ("id", "name", "status", "freshness")} for s in engine.sources()["providers"]],
    }


# --------------------------------------------------------------------------- simulated disruptions
@router.post("/simulated-threats", status_code=201)
def create_simulated(body: SimulatedThreatIn):
    network = twin.base_network()
    bad = local.validate_targets(body, network)
    if bad:
        raise APIError(422, "invalid_targets", f"These targets do not fit a {body.subtype.replace('_', ' ')}: {', '.join(bad)}.")
    doc = local.create_simulated(body, network, simulations.new_id("sim-threat"))
    return get_repo().put("threats", doc)


@router.delete("/simulated-threats/{threat_id}")
def delete_simulated(threat_id: str):
    if not get_repo().get("threats", threat_id):
        raise not_found("Simulated disruption", threat_id)
    get_repo().delete("threats", threat_id)
    return {"deleted": threat_id}


# --------------------------------------------------------------------------- geography
@router.get("/geo/nearest")
def nearest(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
            kind: Literal["hospital", "ambulance", "depot", "zone"] = "hospital", limit: int = Query(5, ge=1, le=15), road: bool = False):
    return transport.nearest(twin.base_network(), lat, lon, kind, limit, road)


@router.get("/geo/route")
def route(from_id: str = Query(..., alias="from", pattern=r"^[A-Z]\d{2}$"), to_id: str = Query(..., alias="to", pattern=r"^[A-Z]\d{2}$")):
    network = twin.base_network()
    threats = [t for t in engine.assessed_threats(scope="region") if t["exposure"]["in_region"]]
    try:
        return transport.route_between(network, from_id, to_id, threats)
    except KeyError as e:
        raise not_found("Entity", str(e)) from e


@router.get("/geo/network")
def network_analysis():
    network = twin.base_network()
    return local.network_analysis(network) | {"stock_cover": local.resource_status(network)}


@router.get("/geo/facilities")
def real_facilities():
    d = engine.provider_data("osm_facilities")
    return {"facilities": (d or {}).get("data", {}).get("facilities", []), "fetched_at": (d or {}).get("fetched_at"),
            "note": "Real hospitals mapped in OpenStreetMap, shown for reference. The simulation uses its synthetic facilities.",
            "attribution": "© OpenStreetMap contributors (ODbL)"}


# --------------------------------------------------------------------------- proposals
@router.post("/proposals", status_code=201)
def create_proposal(body: ProposalIn):
    assessed = []
    for tid in dict.fromkeys(body.threat_ids):
        t = engine.get_assessed(tid)
        if not t:
            raise not_found("Threat", tid)
        assessed.append(t)
    payload, skipped = risk.build_scenario(assessed, body.horizon_hours)
    if not payload["disruption_events"]:
        raise APIError(422, "nothing_to_simulate", "None of these threats affects the network in that period, so there is nothing to simulate.", skipped)
    sc = ScenarioIn(**payload)
    v = validate_scenario(sc, twin.base_network())
    doc = {
        "id": simulations.new_id("prop"), "status": "awaiting_approval", "created_at": utcnow(), "horizon_hours": body.horizon_hours,
        "threat_ids": [t["id"] for t in assessed], "threat_titles": [t["title"] for t in assessed], "name": sc.name,
        "scenario": sc.model_dump(mode="json"), "validation": v.model_dump(mode="json"), "skipped": skipped,
        "impact": {t["id"]: t["impact"][str(body.horizon_hours)] for t in assessed},
        "actions": list(dict.fromkeys(a for t in assessed for a in t["actions"])),
        "snapshot": [{k: t.get(k) for k in ("id", "title", "category", "subtype", "nature", "severity", "confidence", "starts_at", "ends_at", "sources", "disclaimer")} for t in assessed],
    }
    return get_repo().put("threat_proposals", doc)


@router.get("/proposals")
def list_proposals(status: Optional[Literal["awaiting_approval", "approved", "rejected"]] = None):
    items = get_repo().list("threat_proposals", limit=100)
    return [p for p in items if not status or p.get("status") == status]


@router.get("/proposals/{proposal_id}")
def get_proposal(proposal_id: str):
    p = get_repo().get("threat_proposals", proposal_id)
    if not p:
        raise not_found("Proposal", proposal_id)
    return p


@router.post("/proposals/{proposal_id}/approve")
def approve_proposal(proposal_id: str):
    p = get_proposal(proposal_id)
    if p["status"] != "awaiting_approval":
        raise APIError(409, "already_decided", f"This proposal was already {p['status'].replace('_', ' ')}.")
    if not p["validation"]["valid"]:
        raise APIError(422, "invalid_scenario", "The proposed scenario did not pass validation.", p["validation"]["errors"])
    body = ScenarioIn(**p["scenario"])
    v = validate_scenario(body, twin.base_network())
    sc = Scenario(**body.model_dump(), id=simulations.new_id("scn"), status="validated" if v.valid else "draft", validation=v,
                  origin="threat_intelligence", source_threats=p["snapshot"]).model_dump(mode="json")
    get_repo().put("scenarios", sc)
    p.update({"status": "approved", "approved_at": utcnow(), "scenario_id": sc["id"]})
    get_repo().put("threat_proposals", p)
    return {"proposal": p, "scenario": sc}


@router.post("/proposals/{proposal_id}/reject")
def reject_proposal(proposal_id: str):
    p = get_proposal(proposal_id)
    if p["status"] != "awaiting_approval":
        raise APIError(409, "already_decided", f"This proposal was already {p['status'].replace('_', ' ')}.")
    p.update({"status": "rejected", "rejected_at": utcnow()})
    return get_repo().put("threat_proposals", p)


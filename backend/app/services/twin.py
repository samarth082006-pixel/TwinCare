"""The digital twin: the base synthetic network plus the state of the active simulation."""
from __future__ import annotations

import copy
from typing import Any, Optional

from app.core.config import settings
from app.database.repository import get_repo
from app.simulation.network import default_network, public_view

TWIN_ID = "current"


def base_network() -> dict[str, Any]:
    return default_network(settings.network_seed)


def twin_record() -> dict[str, Any]:
    repo = get_repo()
    rec = repo.get("twin_state", TWIN_ID)
    if rec is None:
        rec = repo.put("twin_state", {"id": TWIN_ID, "active_simulation_id": None, "mode": "initial"})
    return rec


def set_active(simulation_id: Optional[str]) -> dict[str, Any]:
    rec = twin_record()
    rec["active_simulation_id"] = simulation_id
    rec["mode"] = "simulation" if simulation_id else "initial"
    return get_repo().put("twin_state", rec)


def overlay(network: dict[str, Any], snap: dict[str, Any]) -> dict[str, Any]:
    """Apply a simulation snapshot to the public network view."""
    out = public_view(network)
    for h in out["hospitals"]:
        s = snap["hospitals"][h["id"]]
        h.update({
            "occupied_beds": s["occupied"], "effective_beds": s["beds_eff"], "available_beds": max(0, s["beds_eff"] - s["occupied"]),
            "available_staff": s["staff"], "staff_limit": s["staff_limit"], "icu_occupied": s["icu_occ"],
            "inventory": s["inventory"], "inventory_ratio": s["inventory_ratio"], "operational_status": s["status"],
            "occupancy_ratio": s["occ_ratio"], "shortage": s["shortage"], "overloaded": s["overloaded"], "intake_capacity": s["intake_cap"],
            "admissions_last_hour": s["admissions"], "rejections_last_hour": s["rejections"],
        })
    for z in out["zones"]:
        s = snap["zones"][z["id"]]
        z.update({"current_demand_rate": s["demand_rate"], "demand_multiplier": s["multiplier"],
                  "arrivals_last_hour": s["arrivals"], "unmet_last_hour": s["unmet"], "served_last_hour": s["served"]})
    for a in out["ambulances"]:
        s = snap["ambulances"][a["id"]]
        a.update({"availability_status": s["status"], "current_zone": s["location"], "destination": s["destination"]})
    for d in out["depots"]:
        s = snap["depots"][d["id"]]
        d.update({"operational_status": s["status"], "capacity_factor": s["capacity_factor"], "inventory": s["inventory"]})
    closed, slowed = set(snap.get("closed_links", [])), set(snap.get("slowed_links", []))
    for c in out["connections"]:
        c["status"] = "closed" if c["id"] in closed else "slowed" if c["id"] in slowed else "open"
    out["network_status"] = snap["network_status"]
    out["hour"] = snap["t"]
    out["waiting"] = snap["waiting"]
    return out


def initial_view() -> dict[str, Any]:
    from app.services.optimisation_service import initial_snapshot

    net = base_network()
    view = overlay(net, initial_snapshot(net))
    view["network_status"] = "normal"
    return view


def current_view(simulation_id: Optional[str] = None, hour: Optional[int] = None) -> dict[str, Any]:
    rec = twin_record()
    sim_id = simulation_id or rec.get("active_simulation_id")
    if not sim_id:
        view = initial_view()
        view["view"] = {"mode": "initial", "simulation_id": None, "hour": 0}
        return view
    data = get_repo().get("simulation_data", sim_id)
    meta = get_repo().get("simulations", sim_id)
    if not data or not meta:
        view = initial_view()
        view["view"] = {"mode": "initial", "simulation_id": None, "hour": 0, "note": f"simulation {sim_id} not found"}
        return view
    snaps = data["snapshots"]
    if hour is None:
        snap = snaps[-1]
    else:
        snap = min(snaps, key=lambda s: abs(s["t"] - hour))
    view = overlay(base_network(), snap)
    view["view"] = {"mode": "simulation", "simulation_id": sim_id, "scenario_id": meta.get("scenario_id"),
                    "scenario_name": meta.get("scenario_name"), "strategy": meta.get("strategy"), "hour": snap["t"],
                    "duration": meta.get("duration"), "status": meta.get("status")}
    return view


def summary(view: dict[str, Any]) -> dict[str, Any]:
    hs, zs = view["hospitals"], view["zones"]
    return {
        "hospitals": len(hs), "zones": len(zs), "ambulances": len(view["ambulances"]), "depots": len(view["depots"]),
        "total_beds": sum(h.get("effective_beds", h["total_beds"]) for h in hs),
        "available_beds": sum(h["available_beds"] for h in hs),
        "occupied_beds": sum(h["occupied_beds"] for h in hs),
        "active_ambulances": sum(1 for a in view["ambulances"] if a["availability_status"] != "available"),
        "available_ambulances": sum(1 for a in view["ambulances"] if a["availability_status"] == "available"),
        "hospital_inventory": {r: round(sum(h["inventory"].get(r, 0) for h in hs), 0) for r in ("consumables", "critical_kits")},
        "depot_inventory": {r: round(sum(d["inventory"].get(r, 0) for d in view["depots"]), 0) for r in ("consumables", "critical_kits")},
        "demand_rate": round(sum(z.get("current_demand_rate", z["demand_rate"]) for z in zs), 2),
        "overloaded_hospitals": [h["id"] for h in hs if h.get("overloaded")],
        "short_hospitals": [h["id"] for h in hs if h.get("shortage")],
        "closed_links": sum(1 for c in view["connections"] if c.get("status") == "closed"),
        "network_status": view.get("network_status", "normal"),
    }


def alerts(view: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for h in view["hospitals"]:
        if h.get("operational_status") in ("critical", "offline"):
            out.append({"severity": "critical", "entity": h["id"], "kind": "capacity", "message": f"{h['name']} is {h['operational_status']} ({h['occupied_beds']}/{h.get('effective_beds', h['total_beds'])} beds)."})
        elif h.get("overloaded"):
            out.append({"severity": "warning", "entity": h["id"], "kind": "capacity", "message": f"{h['name']} above 90% safe occupancy ({h['occupancy_ratio']:.0%})."})
        for r in h.get("shortage", []) or []:
            out.append({"severity": "warning", "entity": h["id"], "kind": "supply", "message": f"{h['name']}: {r.replace('_', ' ')} below 25% of par level."})
    for z in view["zones"]:
        if z.get("unmet_last_hour"):
            out.append({"severity": "warning", "entity": z["id"], "kind": "access", "message": f"{z['name']}: {z['unmet_last_hour']} demand units went unmet in the last simulated hour."})
    busy = sum(1 for a in view["ambulances"] if a["availability_status"] != "available")
    if busy >= 0.8 * len(view["ambulances"]):
        out.append({"severity": "warning", "entity": None, "kind": "mobility", "message": f"Ambulance availability reduced: {busy} of {len(view['ambulances'])} busy."})
    for d in view["depots"]:
        if d.get("operational_status") != "operational":
            out.append({"severity": "warning", "entity": d["id"], "kind": "supply", "message": f"{d['name']} running at {d.get('capacity_factor', 1):.0%} distribution capacity."})
    closed = [c["id"] for c in view["connections"] if c.get("status") == "closed"]
    if closed:
        out.append({"severity": "warning", "entity": None, "kind": "transport", "message": f"{len(closed)} transport links disrupted: {', '.join(closed[:6])}{'...' if len(closed) > 6 else ''}."})
    order = {"critical": 0, "warning": 1}
    return sorted(out, key=lambda a: order[a["severity"]])

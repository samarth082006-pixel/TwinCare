"""Builds allocation problems from recorded network states and runs the three strategies."""
from __future__ import annotations

import math
import uuid
from typing import Any, Optional

from app.core.config import OPTIMISATION_MODEL_VERSION
from app.optimisation import allocation as opt
from app.simulation.engine import URGENCY_LOS_H, URGENCY_SHARE, Simulation
from app.simulation.network import TravelModel

MEAN_LOS_H = sum(s * l for s, l in zip(URGENCY_SHARE, URGENCY_LOS_H))
HORIZON_H = 4.0


def initial_snapshot(network: dict[str, Any]) -> dict[str, Any]:
    sim = Simulation(network, {"simulation_duration": 24, "disruption_events": []}, "baseline", seed=0)
    for h0 in network["hospitals"]:
        h = sim.hospitals[h0["id"]]
        h.occupied, h.icu_occ = h0["occupied_beds"], h0.get("icu_occupied", 0)
    return sim.snapshot()


def problem_from_snapshot(network: dict[str, Any], sim: Optional[dict[str, Any]], snap: dict[str, Any],
                          surge: Optional[dict[str, int]] = None, horizon: float = HORIZON_H,
                          require_full_coverage: bool = False) -> opt.AllocationProblem:
    surge = surge or {}
    hosp = {h["id"]: h for h in network["hospitals"]}
    demand = {}
    for z in network["zones"]:
        rate = snap["zones"][z["id"]]["demand_rate"] if snap.get("zones") else z["demand_rate"]
        d = rate * horizon
        demand[z["id"]] = {"critical": d * URGENCY_SHARE[0], "general": d * (1 - URGENCY_SHARE[0])}
    cap, ccap = {}, {}
    for hid, h in snap["hospitals"].items():
        leaving = h["occupied"] * horizon / MEAN_LOS_H
        beds = h["beds_eff"] + surge.get(hid, 0) - h["occupied"] + leaving
        staff = h["staff_limit"] - h["occupied"] + leaving
        intake = h["intake_cap"] * horizon
        supplies = h["inventory"].get("consumables", 0.0) / 2.3
        cap[hid] = max(0.0, min(beds, staff, intake, supplies))
        if hosp[hid]["facility_type"] in opt.CRITICAL_ELIGIBLE:
            icu_leaving = h["icu_occ"] * horizon / URGENCY_LOS_H[0]
            ccap[hid] = max(0.0, min(h["icu_cap"] - h["icu_occ"] + icu_leaving, h["inventory"].get("critical_kits", 0.0), cap[hid]))
        else:
            ccap[hid] = 0.0
    tm = TravelModel(network)
    mods = {c: math.inf for c in snap.get("closed_links", [])}
    mods |= {c: 2.5 for c in snap.get("slowed_links", [])}
    tm.set_modifiers(mods)
    travel = {z["id"]: {hid: tm.minutes(z["id"], hid) for hid in hosp} for z in network["zones"]}
    amb_avail = sum(1 for a in snap.get("ambulances", {}).values() if a["status"] == "available") or len(network["ambulances"])
    return opt.AllocationProblem(
        zones=sorted(demand), hospitals=sorted(hosp), demand=demand, capacity=cap, critical_capacity=ccap,
        facility_type={hid: h["facility_type"] for hid, h in hosp.items()}, travel=travel,
        vulnerability={z["id"]: z["vulnerability_score"] for z in network["zones"]},
        ambulance_hours=len(network["ambulances"]) * horizon * 0.85 * min(1.0, 0.4 + amb_avail / len(network["ambulances"])),
        require_full_coverage=require_full_coverage,
        meta={"snapshot_hour": snap["t"], "horizon_hours": horizon},
    )


def run_optimisation(network: dict[str, Any], sim: Optional[dict[str, Any]], *, simulation_id: Optional[str],
                     hour: Optional[int], strategies: list[str], weights: dict[str, float],
                     horizon: float, require_full_coverage: bool, surge: Optional[dict[str, int]] = None) -> dict[str, Any]:
    if sim is not None:
        snaps = [s for s in sim["snapshots"] if s["t"] < sim["duration"]]
        if hour is None:
            snap = max(snaps, key=lambda s: (sum(h["occ_ratio"] for h in s["hospitals"].values()), s["t"]))
        else:
            snap = next((s for s in snaps if s["t"] == hour), snaps[-1])
        source = f"simulation {simulation_id}, hour {snap['t']}"
    else:
        snap = initial_snapshot(network)
        source = "initial network state"
    prob = problem_from_snapshot(network, sim, snap, surge=surge, horizon=horizon, require_full_coverage=require_full_coverage)
    results = []
    for s in strategies:
        w = opt.Weights.for_strategy(s, weights)
        res = opt.solve(prob, s, w)
        checks = opt.validate(prob, res)
        summary = opt.summarise(prob, res)
        alloc = []
        if res.get("x"):
            for i in prob.zones:
                for j in prob.hospitals:
                    for g in opt.GROUPS:
                        v = res["x"][i][j][g]
                        if v > 1e-3:
                            alloc.append({"zone": i, "hospital": j, "group": g, "units": round(v, 3), "travel_minutes": round(prob.travel[i][j], 1)})
        results.append({
            "strategy": s, "status": res["status"], "solver": res["solver"],
            "objective": None if res["objective"] is None else round(res["objective"], 3),
            "weights": w.as_dict() if s != "baseline" else None, "summary": summary, "constraints": checks,
            "constraints_ok": all(c["satisfied"] for c in checks), "allocation": alloc,
        })
    return {
        "id": f"opt_{uuid.uuid4().hex[:10]}", "status": "completed", "model_version": OPTIMISATION_MODEL_VERSION,
        "simulation_id": simulation_id, "source": source, "snapshot_hour": snap["t"], "horizon_hours": horizon,
        "require_full_coverage": require_full_coverage,
        "problem": {
            "demand": {i: {g: round(v, 3) for g, v in d.items()} for i, d in prob.demand.items()},
            "capacity": {j: round(v, 3) for j, v in prob.capacity.items()},
            "critical_capacity": {j: round(v, 3) for j, v in prob.critical_capacity.items()},
            "ambulance_hours": round(prob.ambulance_hours, 2),
            "unreachable_pairs": sum(1 for i in prob.zones for j in prob.hospitals if not math.isfinite(prob.travel[i][j])),
        },
        "formulation": opt.__doc__,
        "results": results,
    }

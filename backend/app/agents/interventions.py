"""Deterministic validation of intervention plans proposed by agents.

Agents may propose; only plans that pass these bounds are executed.
"""
from __future__ import annotations

from typing import Any

MAX_SURGE_FRACTION = 0.15  # of a hospital's total beds
MAX_REDEPLOY_FRACTION = 0.10  # of the source hospital's staff
MAX_AMBULANCE_MOVES = 6
STRATEGIES = ("baseline", "coordinated", "equity")


def validate_interventions(plan: dict[str, Any], network: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return (accepted plan, checks). Out-of-bound items are rejected, never silently clipped."""
    hosp = {h["id"]: h for h in network["hospitals"]}
    zones = {z["id"] for z in network["zones"]}
    ambs = {a["id"] for a in network["ambulances"]}
    checks: list[dict[str, Any]] = []
    accepted: dict[str, Any] = {"start_hour": float(plan.get("start_hour", 0.0))}

    strategy = plan.get("strategy", "coordinated")
    ok = strategy in STRATEGIES
    checks.append({"item": f"strategy = {strategy}", "accepted": ok, "rule": f"one of {', '.join(STRATEGIES)}"})
    accepted["strategy"] = strategy if ok else "coordinated"

    surge = {}
    for hid, beds in (plan.get("surge_beds") or {}).items():
        limit = int(hosp[hid]["total_beds"] * MAX_SURGE_FRACTION) if hid in hosp else 0
        ok = hid in hosp and 0 < int(beds) <= limit
        checks.append({"item": f"surge beds {hid} +{beds}", "accepted": ok, "rule": f"hospital exists and 0 < beds <= {MAX_SURGE_FRACTION:.0%} of total ({limit})"})
        if ok:
            surge[hid] = int(beds)
    accepted["surge_beds"] = surge

    moves = []
    out_by_src: dict[str, int] = {}
    for mv in plan.get("staff_redeployment") or []:
        src, dst, n = mv.get("from"), mv.get("to"), int(mv.get("count", 0))
        limit = int(hosp[src]["available_staff"] * MAX_REDEPLOY_FRACTION) if src in hosp else 0
        total = out_by_src.get(src, 0) + n
        ok = src in hosp and dst in hosp and src != dst and 0 < n and total <= limit
        checks.append({"item": f"redeploy {n} staff {src} -> {dst}", "accepted": ok, "rule": f"distinct hospitals; total moved from source <= {MAX_REDEPLOY_FRACTION:.0%} of its staff ({limit})"})
        if ok:
            out_by_src[src] = total
            moves.append({"from": src, "to": dst, "count": n})
    accepted["staff_redeployment"] = moves

    pre = []
    for mv in (plan.get("ambulance_prepositioning") or [])[: MAX_AMBULANCE_MOVES + 5]:
        ok = mv.get("ambulance_id") in ambs and mv.get("zone") in zones and len(pre) < MAX_AMBULANCE_MOVES
        checks.append({"item": f"pre-position {mv.get('ambulance_id')} -> {mv.get('zone')}", "accepted": ok, "rule": f"known ambulance and zone; at most {MAX_AMBULANCE_MOVES} moves"})
        if ok:
            pre.append({"ambulance_id": mv["ambulance_id"], "zone": mv["zone"]})
    accepted["ambulance_prepositioning"] = pre

    for flag in ("supply_rebalancing", "cross_depot_coverage"):
        if plan.get(flag):
            checks.append({"item": flag.replace("_", " "), "accepted": True, "rule": "boolean policy switch"})
            accepted[flag] = True
    if plan.get("weights"):
        accepted["weights"] = {k: float(v) for k, v in plan["weights"].items() if k in ("alpha", "beta", "gamma", "delta", "equity_lambda") and float(v) >= 0}
    return accepted, checks

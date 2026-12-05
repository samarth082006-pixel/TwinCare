"""Red Team findings and Blue Team fixes for a scenario exercise.

The Red Team turns the specialist agents' observations of the emergency run into a
ranked list of problems. Every problem carries the measure it was found with, so the
same measure can be recomputed on the run with fixes applied: problems are judged by
the simulation, never by the agents' own claims.

The Blue Team turns the validated Defence plan into individual fixes, each linked to
the problems it targets. The user chooses which fixes to test; only those are applied.
"""
from __future__ import annotations

from collections import Counter
from typing import Any

from app.agents.interventions import MAX_REDEPLOY_FRACTION, MAX_SURGE_FRACTION

SEVERITY_ORDER = {"critical": 0, "serious": 1, "warning": 2}


def _hourly(sim: dict[str, Any]) -> list[dict[str, Any]]:
    seen, out = set(), []
    for s in sim["snapshots"]:
        if s["t"] < sim["duration"] and s["t"] not in seen:
            seen.add(s["t"])
            out.append(s)
    return out


# ----------------------------------------------------------------- measures
def measure(sim: dict[str, Any], kind: str, entity: str | None) -> float:
    """Recompute a problem's measure from a run's raw records."""
    snaps = _hourly(sim)
    if kind == "overload_hours":
        return sum(1 for s in snaps if s["hospitals"][entity]["overloaded"])
    if kind == "staff_limited_hours":
        return sum(1 for s in snaps if s["hospitals"][entity]["occupied"] >= s["hospitals"][entity]["staff_limit"])
    if kind == "shortage_hours":
        return sum(1 for s in snaps if s["hospitals"][entity]["shortage"])
    if kind == "zone_unmet_share":
        arr = [p for p in sim["patients"] if p["zone"] == entity and p["status"] in ("admitted", "unmet")]
        return round(sum(1 for p in arr if p["status"] == "unmet") / len(arr), 4) if arr else 0.0
    if kind == "zone_no_ambulance":
        return sum(1 for p in sim["patients"] if p["zone"] == entity and p["status"] == "unmet" and p["reason"] == "no_ambulance")
    if kind == "cascade_depth":
        return max((r["depth"] for r in sim.get("propagation", [])), default=0)
    if kind == "depot_degraded_hours":
        return sum(1 for s in snaps if s["depots"][entity]["capacity_factor"] < 1)
    raise ValueError(kind)


def outcome(kind: str, before: float, after: float) -> str:
    if kind == "depot_degraded_hours":
        return "external"  # caused by the disruption itself; no fix can change it
    if after <= 0 < before:
        return "solved"
    if after < before:
        return "reduced"
    if after > before:
        return "worse"
    return "unchanged"


# ----------------------------------------------------------------- red team
def find_problems(decisions: list[dict[str, Any]], sim: dict[str, Any], network: dict[str, Any]) -> list[dict[str, Any]]:
    obs = {d["agent_id"]: d.get("observation") or {} for d in decisions}
    names = {e["id"]: e["name"] for e in [*network["hospitals"], *network["zones"], *network["depots"]]}
    duration = int(sim["duration"])
    out: list[dict[str, Any]] = []

    def add(kind: str, entity: str | None, area: str, severity: str, title: str, evidence: str, value: float):
        out.append({"id": f"P{len(out) + 1}", "kind": kind, "entity": entity, "entity_name": names.get(entity or "", None),
                    "area": area, "severity": severity, "title": title, "evidence": evidence, "before": value})

    for r in (obs.get("hospital") or {}).get("hospitals", []):
        h = r["hospital"]
        if r["overload_hours"] > 0:
            sev = "critical" if r["overload_hours"] >= 12 or r["critical_hours"] > 0 else "serious" if r["overload_hours"] >= 4 else "warning"
            add("overload_hours", h, "Hospitals", sev, f"{names[h]} ran over safe capacity",
                f"Above 90% bed occupancy for {r['overload_hours']} of {duration} hours, peaking at {r['peak_occupancy']:.0%}; "
                f"{r['rejections']} admissions were turned away.", r["overload_hours"])
        if r["staff_limited_hours"] >= 3:
            add("staff_limited_hours", h, "Staff", "serious" if r["staff_limited_hours"] >= 8 else "warning",
                f"Not enough staff at {names[h]}",
                f"For {r['staff_limited_hours']} hours, staff numbers, not beds, capped how many patients it could hold.", r["staff_limited_hours"])

    sup = obs.get("supply") or {}
    for r in sup.get("hospitals", []):
        if r["shortage_hours"] > 0:
            low = min(r["min_stock_ratio"].values()) if r["min_stock_ratio"] else 0
            add("shortage_hours", r["hospital"], "Supplies", "serious" if r["shortage_hours"] >= 8 else "warning",
                f"{names[r['hospital']]} ran short of supplies",
                f"Stock stayed below a quarter of its normal level for {r['shortage_hours']} hours (lowest {low:.0%}).", r["shortage_hours"])
    for d in sup.get("depots", []):
        if d["degraded_hours"] > 0:
            add("depot_degraded_hours", d["depot"], "Supplies", "serious" if d["min_capacity_factor"] <= 0.3 else "warning",
                f"{names[d['depot']]} lost delivery capacity",
                f"Worked at {d['min_capacity_factor']:.0%} of normal capacity for {d['degraded_hours']} hours.", d["degraded_hours"])

    pop = obs.get("population") or {}
    vulnerable = set(pop.get("underserved", []))
    for r in sorted(pop.get("zones", []), key=lambda r: -r["unmet_fraction"]):
        if r["unmet_fraction"] > 0.03:
            sev = "critical" if r["unmet_fraction"] >= 0.15 else "serious" if r["unmet_fraction"] >= 0.07 else "warning"
            extra = " It is one of the more vulnerable areas." if r["zone"] in vulnerable else ""
            add("zone_unmet_share", r["zone"], "Emergency demand", sev, f"Patients in {names[r['zone']]} could not be admitted",
                f"{r['unmet_fraction']:.0%} of emergency demand from this area went unmet.{extra}", r["unmet_fraction"])

    mob = obs.get("mobility") or {}
    for z in mob.get("zones", []):
        if z["isolated"]:
            add("zone_unmet_share", z["zone"], "Roads", "critical", f"{names[z['zone']]} was cut off from every hospital",
                "Road closures left no open route from this area to any hospital.", measure(sim, "zone_unmet_share", z["zone"]))
        elif z["nearest_minutes_disrupted"] and z["nearest_minutes_disrupted"] > 1.5 * z["nearest_minutes"]:
            add("zone_unmet_share", z["zone"], "Roads", "warning", f"Slower trips to hospital from {names[z['zone']]}",
                f"The nearest hospital went from {z['nearest_minutes']:.0f} to {z['nearest_minutes_disrupted']:.0f} minutes away.",
                measure(sim, "zone_unmet_share", z["zone"]))
        if z["unmet_no_ambulance"] > 0:
            add("zone_no_ambulance", z["zone"], "Ambulances", "serious" if z["unmet_no_ambulance"] >= 5 else "warning",
                f"No ambulance free for calls in {names[z['zone']]}",
                f"{z['unmet_no_ambulance']} emergency calls went unanswered because every nearby ambulance was busy.", z["unmet_no_ambulance"])

    depth = measure(sim, "cascade_depth", None)
    if depth >= 2:
        mech = Counter(r["mechanism"] for r in sim.get("propagation", []))
        add("cascade_depth", None, "Knock-on effects", "serious" if depth >= 3 else "warning", "Failures spread between facilities",
            f"Pressure passed on through {depth} steps ({', '.join(m.replace('_', ' ') for m in mech)}).", depth)

    # Merge duplicates (same measure and place), keeping the most severe wording.
    merged: dict[tuple, dict[str, Any]] = {}
    for p in out:
        key = (p["kind"], p["entity"])
        if key not in merged or SEVERITY_ORDER[p["severity"]] < SEVERITY_ORDER[merged[key]["severity"]]:
            merged[key] = p
    ranked = sorted(merged.values(), key=lambda p: (SEVERITY_ORDER[p["severity"]], -float(p["before"])))[:14]
    for i, p in enumerate(ranked, 1):
        p["id"] = f"P{i}"
    return ranked


# ----------------------------------------------------------------- blue team
def propose_fixes(plan: dict[str, Any] | None, checks: list[dict[str, Any]], problems: list[dict[str, Any]], network: dict[str, Any]) -> list[dict[str, Any]]:
    if not plan:
        return []
    names = {e["id"]: e["name"] for e in [*network["hospitals"], *network["zones"], *network["depots"]]}
    hosp = {h["id"]: h for h in network["hospitals"]}

    def targets(*pairs: tuple[str, str | None]) -> list[str]:
        ids = []
        for kind, ent in pairs:
            ids += [p["id"] for p in problems if p["kind"] == kind and (ent is None or p["entity"] == ent)]
        return list(dict.fromkeys(ids))

    fixes: list[dict[str, Any]] = []

    def add(key: str, area: str, title: str, detail: str, limit: str, addresses: list[str]):
        fixes.append({"id": f"F{len(fixes) + 1}", "key": key, "area": area, "title": title, "detail": detail, "limit": limit, "addresses": addresses})

    strategy = plan.get("strategy", "baseline")
    if strategy in ("coordinated", "equity"):
        add("strategy", "Coordination",
            "Share patients across hospitals" + (", most vulnerable areas first" if strategy == "equity" else ""),
            "Hospitals stop working alone: each hour, admissions are planned across the whole network so free beds anywhere are used"
            + (", giving priority to the areas with the highest vulnerability." if strategy == "equity" else "."),
            "Changes routing only; no hospital goes over its staffed beds.",
            targets(("zone_unmet_share", None), ("overload_hours", None), ("cascade_depth", None)))
    for hid, beds in (plan.get("surge_beds") or {}).items():
        add(f"surge:{hid}", "Hospitals", f"Open {beds} extra beds at {names[hid]}",
            "Temporary surge beds in existing wards, used only while staff numbers allow.",
            f"At most {int(hosp[hid]['total_beds'] * MAX_SURGE_FRACTION)} beds ({MAX_SURGE_FRACTION:.0%} of the hospital's total).",
            targets(("overload_hours", hid), ("cascade_depth", None)))
    for i, mv in enumerate(plan.get("staff_redeployment") or []):
        add(f"staff:{i}", "Staff", f"Move {mv['count']} staff from {names[mv['from']]} to {names[mv['to']]}",
            f"{names[mv['from']]} was not under pressure, so it can lend staff to the hospital that was staff-limited.",
            f"At most {MAX_REDEPLOY_FRACTION:.0%} of the lending hospital's staff.",
            targets(("staff_limited_hours", mv["to"]), ("overload_hours", mv["to"])))
    for i, mv in enumerate(plan.get("ambulance_prepositioning") or []):
        add(f"amb:{i}", "Ambulances", f"Station ambulance {mv['ambulance_id']} in {names[mv['zone']]}",
            "Moves an ambulance from an area that had spare cover to one where calls went unanswered or trips got longer.",
            "At most 6 ambulances moved; every area keeps at least one.",
            targets(("zone_no_ambulance", mv["zone"]), ("zone_unmet_share", mv["zone"])))
    if plan.get("cross_depot_coverage"):
        add("cross_depot", "Supplies", "Let the working depot supply the other depot's hospitals",
            "When one depot loses capacity, the other one also delivers to its hospitals.",
            "Limited by the working depot's own delivery capacity.",
            targets(("shortage_hours", None), ("depot_degraded_hours", None)))
    if plan.get("supply_rebalancing"):
        add("rebalance", "Supplies", "Share supplies between hospitals",
            "Hospitals with plenty of stock send some to hospitals running low.",
            "Donors keep at least 70% of their normal stock; up to 20% given per delivery cycle.",
            targets(("shortage_hours", None)))
    rejected = [c["item"] for c in checks if not c["accepted"]]
    for f in fixes:
        f["within_limits"] = True
    if rejected:
        fixes.append({"id": f"F{len(fixes) + 1}", "key": "rejected", "area": "Rejected", "title": "Proposals that broke the safety limits",
                      "detail": "; ".join(rejected), "limit": "Not applied.", "addresses": [], "within_limits": False})
    return fixes


def plan_from_fixes(plan: dict[str, Any], fixes: list[dict[str, Any]], chosen: list[str] | None) -> dict[str, Any]:
    """Keep only the parts of the validated plan that belong to the chosen fixes."""
    keys = {f["key"] for f in fixes if f["within_limits"] and (chosen is None or f["id"] in chosen)}
    out: dict[str, Any] = {"start_hour": plan.get("start_hour", 0.0), "strategy": plan.get("strategy") if "strategy" in keys else "baseline"}
    if plan.get("weights") and "strategy" in keys:
        out["weights"] = plan["weights"]
    out["surge_beds"] = {h: b for h, b in (plan.get("surge_beds") or {}).items() if f"surge:{h}" in keys}
    out["staff_redeployment"] = [m for i, m in enumerate(plan.get("staff_redeployment") or []) if f"staff:{i}" in keys]
    out["ambulance_prepositioning"] = [m for i, m in enumerate(plan.get("ambulance_prepositioning") or []) if f"amb:{i}" in keys]
    if "cross_depot" in keys:
        out["cross_depot_coverage"] = True
    if "rebalance" in keys:
        out["supply_rebalancing"] = True
    return out

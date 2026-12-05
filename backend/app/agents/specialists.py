"""The seven TWINCARE agents.

Every agent is deterministic: it reads a restricted slice of the simulation
records and emits a structured decision record. An optional LLM narrative may be
attached later (see llm.py) but never changes observations, actions or numbers.
"""
from __future__ import annotations

import math
import uuid
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any

from app.agents.interventions import MAX_REDEPLOY_FRACTION, MAX_SURGE_FRACTION, validate_interventions
from app.core.config import AGENT_MODEL_VERSION
from app.experiments.metrics import compute_metrics
from app.optimisation import allocation as opt
from app.simulation.network import TravelModel, criticality

AGENTS = [
    {"id": "population", "name": "Population Agent", "role": "Analyses synthetic demand, high-pressure and underserved zones.",
     "reads": ["zones", "patient records (zone, status, wait)", "zone snapshots"]},
    {"id": "hospital", "name": "Hospital Agent", "role": "Analyses occupancy, staffing and facility status; proposes capacity adjustments.",
     "reads": ["hospital snapshots"]},
    {"id": "supply", "name": "Supply Chain Agent", "role": "Monitors inventory and depot capacity; proposes supply movements.",
     "reads": ["hospital inventory snapshots", "depot snapshots"]},
    {"id": "mobility", "name": "Mobility Agent", "role": "Analyses ambulance availability, links and travel times; proposes repositioning.",
     "reads": ["ambulance snapshots", "connections", "disrupted links", "unmet-by-reason"]},
    {"id": "red_team", "name": "Red Team Agent", "role": "Finds structural vulnerabilities and generates bounded compound disruptions.",
     "reads": ["network topology", "specialist observations"]},
    {"id": "defence", "name": "Blue Team Agent", "role": "Combines specialist proposals into a validated intervention plan.",
     "reads": ["specialist proposals", "intervention bounds", "optimisation feasibility check"]},
    {"id": "evaluator", "name": "Scientific Evaluator", "role": "Recomputes metrics from raw records, checks invariants and agent claims, lists limitations.",
     "reads": ["raw patient records", "hourly snapshots", "other agents' claims"]},
]


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def decision(agent_id: str, ctx: dict[str, Any], observation: dict[str, Any], action: dict[str, Any] | None,
             constraints: list[str], explanation: str, status: str, inputs: list[str]) -> dict[str, Any]:
    return {
        "id": f"dec_{uuid.uuid4().hex[:10]}",
        "agent_id": agent_id,
        "simulation_id": ctx.get("simulation_id"),
        "scenario_id": ctx.get("scenario_id"),
        "timestamp": now(),
        "input_references": inputs,
        "observation": observation,
        "proposed_action": action,
        "constraints": constraints,
        "confidence": None,  # deterministic rules: no calibrated confidence is claimed
        "explanation": explanation,
        "execution_status": status,
        "model_version": AGENT_MODEL_VERSION,
        "reasoning_source": "deterministic",
    }


def _hourly(sim):
    seen, out = set(), []
    for s in sim["snapshots"]:
        if s["t"] < sim["duration"] and s["t"] not in seen:
            seen.add(s["t"])
            out.append(s)
    return out


# ----------------------------------------------------------------- 1. population
def population_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    sim, net = ctx["sim"], ctx["network"]
    zones = {z["id"]: z for z in net["zones"]}
    stats = defaultdict(lambda: {"arrivals": 0, "unmet": 0, "admitted": 0, "wait": 0.0})
    for p in sim["patients"]:
        s = stats[p["zone"]]
        s["arrivals"] += 1
        if p["status"] == "unmet":
            s["unmet"] += 1
        elif p["status"] == "admitted":
            s["admitted"] += 1
            s["wait"] += p["admitted_at"] - p["arrival"]
    peak_mult = {zid: max((s["zones"][zid]["multiplier"] for s in sim["snapshots"]), default=1.0) for zid in zones}
    total_res = sum(s["admitted"] + s["unmet"] for s in stats.values())
    avg_unmet = sum(s["unmet"] for s in stats.values()) / total_res if total_res else 0.0
    rows = []
    for zid, z in zones.items():
        s = stats[zid]
        res = s["admitted"] + s["unmet"]
        rows.append({
            "zone": zid, "name": z["name"], "vulnerability": z["vulnerability_score"], "arrivals": s["arrivals"],
            "unmet_fraction": round(s["unmet"] / res, 4) if res else 0.0,
            "avg_wait_hours": round(s["wait"] / s["admitted"], 2) if s["admitted"] else None,
            "peak_demand_multiplier": round(peak_mult[zid], 2),
        })
    high = [r for r in rows if r["unmet_fraction"] > 0.05 or r["peak_demand_multiplier"] >= 1.3]
    under = [r for r in rows if r["vulnerability"] >= 0.5 and r["unmet_fraction"] > avg_unmet]
    high.sort(key=lambda r: -r["unmet_fraction"])
    priority = {r["zone"]: round(1 + r["vulnerability"], 2) for r in sorted(under + high, key=lambda r: r["zone"])}
    action = {"type": "demand_priority", "zone_weights": priority} if priority else None
    expl = (f"{len(high)} zones under high pressure (unmet > 5% or demand multiplier >= 1.3); "
            f"{len(under)} vulnerable zones (v >= 0.5) have unmet share above the network average of {avg_unmet:.1%}.")
    return decision("population", ctx, {"zones": rows, "high_pressure": [r["zone"] for r in high], "underserved": [r["zone"] for r in under], "network_unmet_fraction": round(avg_unmet, 4)},
                    action, ["Vulnerability scores are synthetic model parameters."], expl, "proposed" if action else "informational",
                    ["patients", "snapshots.zones", "network.zones"])


# ----------------------------------------------------------------- 2. hospital
def hospital_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    sim, net = ctx["sim"], ctx["network"]
    snaps = _hourly(sim)
    rows, surge, redeploy = [], {}, []
    for h in net["hospitals"]:
        hs = [s["hospitals"][h["id"]] for s in snaps]
        overload = sum(1 for x in hs if x["overloaded"])
        staff_bound = sum(1 for x in hs if x["occupied"] >= x["staff_limit"])
        crit = sum(1 for x in hs if x["status"] in ("critical", "offline"))
        rows.append({
            "hospital": h["id"], "name": h["name"], "type": h["facility_type"], "overload_hours": overload,
            "staff_limited_hours": staff_bound, "critical_hours": crit,
            "peak_occupancy": round(max(x["occ_ratio"] for x in hs), 3),
            "mean_occupancy": round(sum(x["occ_ratio"] for x in hs) / len(hs), 3),
            "rejections": sum(x["rejections"] for x in hs),
        })
    by_pressure = sorted(rows, key=lambda r: -(r["overload_hours"] + r["critical_hours"]))
    for r in by_pressure:
        if r["overload_hours"] >= 6 and r["staff_limited_hours"] < r["overload_hours"] / 2:
            h = next(x for x in net["hospitals"] if x["id"] == r["hospital"])
            surge[r["hospital"]] = max(1, int(h["total_beds"] * MAX_SURGE_FRACTION * min(1.0, r["overload_hours"] / 24)))
    donors = [r for r in sorted(rows, key=lambda r: r["mean_occupancy"]) if r["overload_hours"] == 0 and r["critical_hours"] == 0]
    needy = [r for r in by_pressure if r["staff_limited_hours"] >= 3]
    for d, n in zip(donors, needy):
        h = next(x for x in net["hospitals"] if x["id"] == d["hospital"])
        k = int(h["available_staff"] * MAX_REDEPLOY_FRACTION)
        if k > 0 and d["hospital"] != n["hospital"]:
            redeploy.append({"from": d["hospital"], "to": n["hospital"], "count": k})
    action = {"type": "capacity_adjustment", "surge_beds": surge, "staff_redeployment": redeploy} if (surge or redeploy) else None
    over = [r["hospital"] for r in rows if r["overload_hours"] > 0]
    expl = (f"{len(over)} hospitals exceeded safe occupancy (90%) during the run. "
            + (f"Surge beds proposed where overload lasted >= 6 h and staffing was not the binding limit: {', '.join(f'{k} +{v}' for k, v in surge.items())}. " if surge else "")
            + (f"Staff moves proposed from under-used to staff-limited hospitals: {', '.join(f'{m['from']}->{m['to']} ({m['count']})' for m in redeploy)}." if redeploy else ""))
    return decision("hospital", ctx, {"hospitals": rows, "overloaded": over}, action,
                    [f"Surge beds <= {MAX_SURGE_FRACTION:.0%} of total beds", f"Redeployment <= {MAX_REDEPLOY_FRACTION:.0%} of source staff", "Staff ratio still limits occupancy"],
                    expl.strip(), "proposed" if action else "informational", ["snapshots.hospitals", "network.hospitals"])


# ----------------------------------------------------------------- 3. supply
def supply_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    sim, net = ctx["sim"], ctx["network"]
    snaps = _hourly(sim)
    rows = []
    for h in net["hospitals"]:
        hs = [s["hospitals"][h["id"]] for s in snaps]
        mins = {r: min(x["inventory_ratio"][r] for x in hs if x["inventory_ratio"][r] is not None) for r in h["inventory_par"] if h["inventory_par"][r] > 0}
        rows.append({"hospital": h["id"], "name": h["name"], "depot": h["depot_id"], "shortage_hours": sum(1 for x in hs if x["shortage"]),
                     "min_stock_ratio": {r: round(v, 3) for r, v in mins.items()},
                     "final_stock_ratio": {r: v for r, v in hs[-1]["inventory_ratio"].items() if v is not None}})
    depots = []
    for d in net["depots"]:
        factors = [s["depots"][d["id"]]["capacity_factor"] for s in snaps]
        depots.append({"depot": d["id"], "name": d["name"], "min_capacity_factor": min(factors), "degraded_hours": sum(1 for f in factors if f < 1)})
    short = [r for r in rows if r["shortage_hours"] > 0]
    surplus = [r for r in rows if min(r["final_stock_ratio"].values()) >= 0.7]
    degraded = [d for d in depots if d["degraded_hours"] > 0]
    transfers = []
    for s, p in zip(sorted(short, key=lambda r: -r["shortage_hours"]), surplus):
        transfers.append({"from": p["hospital"], "to": s["hospital"], "resource": "consumables", "rule": "up to 20% of donor stock per delivery cycle"})
    action = None
    if short or degraded:
        action = {"type": "supply_policy", "cross_depot_coverage": bool(degraded), "supply_rebalancing": bool(short and surplus), "indicative_transfers": transfers}
    expl = (f"{len(short)} hospitals spent time below 25% of par stock; {len(degraded)} depots ran at reduced capacity. "
            + ("Cross-depot coverage proposed so the intact depot can serve hospitals of the degraded one. " if degraded else "")
            + ("Inter-hospital rebalancing proposed from hospitals above 70% of par." if short and surplus else ""))
    return decision("supply", ctx, {"hospitals": rows, "depots": depots, "short": [r["hospital"] for r in short]}, action,
                    ["Depot distribution capacity per 8 h cycle", "Donor hospitals keep >= 70% of par before giving", "Routes must be open"],
                    expl.strip(), "proposed" if action else "informational", ["snapshots.hospitals.inventory", "snapshots.depots"])


# ----------------------------------------------------------------- 4. mobility
def mobility_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    sim, net = ctx["sim"], ctx["network"]
    snaps = _hourly(sim)
    busy = [sum(1 for a in s["ambulances"].values() if a["status"] != "available") for s in snaps]
    closed = sorted({c for s in snaps for c in s["closed_links"]})
    slowed = sorted({c for s in snaps for c in s["slowed_links"]})
    unmet_no_amb = Counter(p["zone"] for p in sim["patients"] if p["status"] == "unmet" and p["reason"] == "no_ambulance")
    unmet_all = Counter(p["zone"] for p in sim["patients"] if p["status"] == "unmet")
    tm = TravelModel(net)
    base = {z["id"]: min(tm.minutes(z["id"], h["id"]) for h in net["hospitals"]) for z in net["zones"]}
    disrupted = {}
    if closed or slowed:
        mods = {c: math.inf for c in closed} | {c: 2.5 for c in slowed}
        tm.set_modifiers(mods)
        disrupted = {z["id"]: min(tm.minutes(z["id"], h["id"]) for h in net["hospitals"]) for z in net["zones"]}
    access = []
    for z in net["zones"]:
        after = disrupted.get(z["id"], base[z["id"]])
        access.append({"zone": z["id"], "name": z["name"], "nearest_minutes": round(base[z["id"]], 1),
                       "nearest_minutes_disrupted": None if math.isinf(after) else round(after, 1),
                       "isolated": math.isinf(after), "unmet_no_ambulance": unmet_no_amb.get(z["id"], 0)})
    need = [z for z, _ in (unmet_no_amb + unmet_all).most_common() if z]
    need += [a["zone"] for a in access if a["isolated"] or (a["nearest_minutes_disrupted"] or 0) > 1.5 * a["nearest_minutes"]]
    seen, targets = set(), []
    for z in need:
        if z not in seen:
            seen.add(z)
            targets.append(z)
    # Donor ambulances: from zones with several ambulances based and no unmet demand.
    base_count = Counter(a["base_zone"] for a in net["ambulances"])
    donors = [a for a in sorted(net["ambulances"], key=lambda a: a["id"]) if base_count[a["base_zone"]] > 1 and a["base_zone"] not in targets]
    moves = []
    for zt, a in zip(targets[:4], donors):
        base_count[a["base_zone"]] -= 1
        moves.append({"ambulance_id": a["id"], "zone": zt})
    action = {"type": "ambulance_prepositioning", "moves": moves} if moves else None
    expl = (f"Peak {max(busy, default=0)} of {len(net['ambulances'])} ambulances busy at once; {len(closed)} links closed and {len(slowed)} slowed during the run; "
            f"{sum(unmet_no_amb.values())} demand units went unmet for lack of an ambulance. "
            + (f"Pre-positioning proposed toward {', '.join(m['zone'] for m in moves)}." if moves else ""))
    return decision("mobility", ctx, {"peak_busy": max(busy, default=0), "mean_busy": round(sum(busy) / max(1, len(busy)), 2), "closed_links": closed,
                                      "slowed_links": slowed, "zones": access}, action,
                    ["At most 6 ambulance moves", "Donor zones keep at least one ambulance", "Travel times are synthetic estimates"],
                    expl.strip(), "proposed" if action else "informational", ["snapshots.ambulances", "network.connections", "patients.reason"])


# ----------------------------------------------------------------- 5. red team (analysis)
def vulnerability_analysis(network: dict[str, Any], observations: dict[str, Any] | None = None) -> dict[str, Any]:
    cent = criticality(network)
    total_beds = sum(h["total_beds"] for h in network["hospitals"])
    hospitals = []
    for h in network["hospitals"]:
        hospitals.append({"hospital": h["id"], "name": h["name"], "type": h["facility_type"],
                          "centrality": round(cent.get(h["id"], 0.0), 4), "bed_share": round(h["total_beds"] / total_beds, 3),
                          "score": round(cent.get(h["id"], 0.0) + h["total_beds"] / total_beds, 4)})
    hospitals.sort(key=lambda r: -r["score"])
    depots = []
    for d in network["depots"]:
        dep = [h for h in network["hospitals"] if h["depot_id"] == d["id"]]
        depots.append({"depot": d["id"], "name": d["name"], "dependent_hospitals": [h["id"] for h in dep],
                       "dependent_beds": sum(h["total_beds"] for h in dep)})
    depots.sort(key=lambda r: -r["dependent_beds"])
    zones = sorted(({"zone": z["id"], "centrality": round(cent.get(z["id"], 0.0), 4), "vulnerability": z["vulnerability_score"]} for z in network["zones"]),
                   key=lambda r: -(r["centrality"] + r["vulnerability"]))
    findings = [
        f"Most structurally critical facility: {hospitals[0]['name']} (betweenness {hospitals[0]['centrality']}, {hospitals[0]['bed_share']:.0%} of beds).",
        f"Depot single point of failure: {depots[0]['name']} supplies {len(depots[0]['dependent_hospitals'])} hospitals ({depots[0]['dependent_beds']} beds).",
        f"Zones combining high connectivity and vulnerability: {', '.join(z['zone'] for z in zones[:3])}.",
    ]
    if observations:
        hosp_obs = observations.get("hospital", {})
        if hosp_obs.get("overloaded"):
            findings.append(f"Observed overload in this run at {', '.join(hosp_obs['overloaded'])}.")
        sup = observations.get("supply", {})
        if sup.get("short"):
            findings.append(f"Observed supply shortages at {', '.join(sup['short'])}.")
    return {"hospitals": hospitals, "depots": depots, "zones": zones[:6], "findings": findings}


def red_team_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    obs = {d["agent_id"]: d["observation"] for d in ctx.get("decisions", [])}
    va = vulnerability_analysis(ctx["network"], obs)
    sim = ctx.get("sim")
    if sim:
        casc = sim.get("propagation", [])
        va["observed_cascade"] = {"records": len(casc), "max_depth": max((r["depth"] for r in casc), default=0),
                                  "mechanisms": dict(Counter(r["mechanism"] for r in casc))}
    action = {"type": "stress_test_suggestion", "targets": {
        "hospitals": [h["hospital"] for h in va["hospitals"][:2]], "depot": va["depots"][0]["depot"], "zones": [z["zone"] for z in va["zones"][:3]]},
        "note": "Use a Red Team exercise in the Scenario Laboratory to test a combined emergency against these targets."}
    return decision("red_team", ctx, va, action,
                    ["Disruptions must stay within scenario parameter bounds", "Red Team cannot set or report outcomes; only simulations do"],
                    " ".join(va["findings"]), "informational", ["network topology (NetworkX betweenness)", "specialist observations"])


# ----------------------------------------------------------------- 6. defence
def defence_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    net, sim = ctx["network"], ctx["sim"]
    props = {d["agent_id"]: d for d in ctx.get("decisions", [])}
    pop = props.get("population", {}).get("observation", {})
    plan: dict[str, Any] = {"start_hour": 0.0}
    sources = []
    vul_gap = 0.0
    zrows = {r["zone"]: r for r in pop.get("zones", [])}
    vz = [r for r in zrows.values() if r["vulnerability"] >= 0.5]
    oz = [r for r in zrows.values() if r["vulnerability"] < 0.5]
    if vz and oz:
        vul_gap = sum(r["unmet_fraction"] for r in vz) / len(vz) - sum(r["unmet_fraction"] for r in oz) / len(oz)
    plan["strategy"] = "equity" if (vul_gap > 0.02 or len(pop.get("underserved", [])) >= 2) else "coordinated"
    for agent in ("hospital", "supply", "mobility"):
        a = (props.get(agent) or {}).get("proposed_action") or {}
        if a.get("surge_beds"):
            plan["surge_beds"] = a["surge_beds"]
        if a.get("staff_redeployment"):
            plan["staff_redeployment"] = a["staff_redeployment"]
        if a.get("cross_depot_coverage"):
            plan["cross_depot_coverage"] = True
        if a.get("supply_rebalancing"):
            plan["supply_rebalancing"] = True
        if a.get("moves"):
            plan["ambulance_prepositioning"] = a["moves"]
        if a:
            sources.append(agent)
    accepted, checks = validate_interventions(plan, net)

    # Feasibility check by the optimisation engine at the most stressed hour of the run.
    feas = optimisation_check(net, sim, accepted)
    status = "validated" if feas["status"] != "infeasible" else "rejected"
    expl = (f"Strategy '{accepted['strategy']}' chosen ({'vulnerable-zone unmet gap ' + format(vul_gap, '.1%') if accepted['strategy'] == 'equity' else 'no material equity gap'}). "
            f"Combined proposals from {', '.join(sources) or 'no agents'}; {sum(1 for c in checks if c['accepted'])}/{len(checks)} items passed bounds. "
            f"OR-Tools check at hour {feas.get('hour')}: forecast unmet {feas.get('unmet_before')} -> {feas.get('unmet_after')} demand units over 4 h ({feas['status']}).")
    return decision("defence", ctx, {"vulnerable_gap": round(vul_gap, 4), "proposal_sources": sources, "bound_checks": checks, "optimisation_check": feas},
                    {"type": "intervention_plan", "plan": accepted},
                    ["All items checked against deterministic bounds", "Plan must be feasible for the OR-Tools allocation model", "Executed only in a separate simulation run"],
                    expl, status, [f"decision:{d['id']}" for d in ctx.get("decisions", [])])


def optimisation_check(net: dict[str, Any], sim: dict[str, Any], plan: dict[str, Any]) -> dict[str, Any]:
    from app.services.optimisation_service import problem_from_snapshot

    snaps = _hourly(sim)
    worst = max(snaps, key=lambda s: (sum(h["occ_ratio"] for h in s["hospitals"].values()), s["t"]))
    p0 = problem_from_snapshot(net, sim, worst)
    base = opt.solve(p0, "baseline")
    p1 = problem_from_snapshot(net, sim, worst, surge=plan.get("surge_beds") or {})
    res = opt.solve(p1, plan["strategy"], opt.Weights.for_strategy(plan["strategy"], plan.get("weights")))
    checks = opt.validate(p1, res)
    s0, s1 = opt.summarise(p0, base), opt.summarise(p1, res)
    return {"hour": worst["t"], "status": res["status"], "constraints_ok": all(c["satisfied"] for c in checks),
            "unmet_before": s0.get("unmet_demand"), "unmet_after": s1.get("unmet_demand"),
            "disparity_before": s0.get("access_disparity"), "disparity_after": s1.get("access_disparity")}


# ----------------------------------------------------------------- 7. scientific evaluator
def evaluator_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    sim = ctx["sim"]
    m = compute_metrics(sim)
    snaps = _hourly(sim)
    checks = []
    total = len(sim["patients"])
    checks.append({"check": "Demand conservation (admitted + unmet + censored = arrivals)",
                   "passed": m["admitted"] + m["unmet_demand"] + m["demand_censored"] == total, "detail": f"{m['admitted']} + {m['unmet_demand']} + {m['demand_censored']} vs {total}"})
    expected = int(sim["duration"])
    checks.append({"check": "One snapshot per simulated hour", "passed": len(snaps) == expected, "detail": f"{len(snaps)} of {expected}"})
    # Occupancy may sit above effective beds only after beds were removed with patients still admitted;
    # it must never *rise* while already above capacity.
    violations = []
    for prev, cur in zip(snaps, snaps[1:]):
        for hid, h in cur["hospitals"].items():
            p = prev["hospitals"][hid]
            if h["occupied"] > h["beds_eff"] and p["occupied"] >= p["beds_eff"] and h["occupied"] > p["occupied"]:
                violations.append((cur["t"], hid))
    checks.append({"check": "No admissions while a facility is above its effective beds", "passed": not violations,
                   "detail": f"{len(violations)} violations" if violations else "none"})
    neg = [(s["t"], hid) for s in snaps for hid, h in s["hospitals"].items() if any(v < -1e-6 for v in h["inventory"].values())]
    checks.append({"check": "Inventories never negative", "passed": not neg, "detail": f"{len(neg)} violations"})
    checks.append({"check": "Every admitted unit has an admission time >= arrival", "passed": all(p["admitted_at"] >= p["arrival"] - 1e-9 for p in sim["patients"] if p["status"] == "admitted"), "detail": ""})

    # Cross-check claims by other agents.
    claims = []
    for d in ctx.get("decisions", []):
        if d["agent_id"] == "hospital":
            claimed = sum(r["overload_hours"] for r in d["observation"]["hospitals"])
            claims.append({"agent": "hospital", "claim": "total overload hours", "claimed": claimed, "recomputed": m["overload_hours"], "consistent": claimed == m["overload_hours"]})
        if d["agent_id"] == "supply":
            claimed = sum(r["shortage_hours"] for r in d["observation"]["hospitals"])
            claims.append({"agent": "supply", "claim": "total shortage hours", "claimed": claimed, "recomputed": m["shortage_hours"], "consistent": claimed == m["shortage_hours"]})
        if d["agent_id"] == "population":
            claimed = d["observation"]["network_unmet_fraction"]
            claims.append({"agent": "population", "claim": "network unmet share", "claimed": claimed, "recomputed": m["unmet_fraction"], "consistent": abs(claimed - m["unmet_fraction"]) < 1e-3})
    limitations = LIMITATIONS
    all_ok = all(c["passed"] for c in checks) and all(c["consistent"] for c in claims)
    expl = (f"Recomputed from {total} demand records and {len(snaps)} hourly snapshots: unmet {m['unmet_demand']} ({m['unmet_fraction']:.1%}), "
            f"mean wait {m['avg_wait_hours']:.2f} h, overload {m['overload_hours']} facility-hours, shortage {m['shortage_hours']} facility-hours. "
            f"{sum(c['passed'] for c in checks)}/{len(checks)} integrity checks passed; {sum(c['consistent'] for c in claims)}/{len(claims)} agent claims consistent.")
    return decision("evaluator", ctx, {"metrics": {k: v for k, v in m.items() if k not in ("zones", "hospitals")}, "integrity_checks": checks,
                                       "claim_checks": claims, "limitations": limitations},
                    None, ["Metrics are recomputed from raw records; agent numbers are not trusted"], expl,
                    "completed" if all_ok else "failed", ["patients", "snapshots", "decisions"])


LIMITATIONS = [
    "All populations, demand rates and vulnerability scores are synthetic assumptions.",
    "Healthcare operations are simplified to beds, staff ratio, ICU places, intake rate and two resource types.",
    "Travel times are straight-line estimates on a synthetic road graph, not real routing.",
    "Urgency classes are abstract demand classes, not clinical triage.",
    "Resource consumption per admission is a modelled assumption.",
    "Agent proposals are rule-based and may be sub-optimal; they are validated, not guaranteed beneficial.",
    "The model has no clinical validation and has not been validated against real hospital operations.",
]

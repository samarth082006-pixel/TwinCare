"""Scenario exercises: Red Team emergency search, findings, and Blue Team fixes.

The Red Team searches a small, bounded space of compound disruptions built from
the structural vulnerability analysis. Every candidate is *simulated* (baseline
policy, fixed seed, 48 h) and scored from the run's own metrics; the worst
candidate is proposed. The Red Team never reports outcomes it did not simulate.
"""
from __future__ import annotations

from typing import Any, Optional

from app.agents.specialists import AGENTS, vulnerability_analysis
from app.database.repository import get_repo, utcnow
from app.experiments.metrics import compute_metrics
from app.schemas.scenario import DisruptionEvent, ScenarioIn
from app.services import agents_service, exercise, jobs, simulations, twin
from app.simulation.engine import Simulation
from app.simulation.scenarios import validate_scenario

SEARCH_HOURS = 48
BOUNDS = {"max_disruptions": 4, "max_multiplier": 2.0, "max_severity": 0.9, "max_duration": 48}


def _ev(type_, targets, start, dur, severity=0.5, mult=None):
    return DisruptionEvent(type=type_, targets=targets, start_hour=start, duration_hours=dur, severity=severity, demand_multiplier=mult).model_dump(mode="json")


def candidates(network: dict[str, Any], va: dict[str, Any]) -> list[dict[str, Any]]:
    zones_all = [z["id"] for z in network["zones"]]
    h1, h2 = va["hospitals"][0]["hospital"], va["hospitals"][1]["hospital"]
    tert = [h["id"] for h in network["hospitals"] if h["facility_type"] == "tertiary"]
    depot = va["depots"][0]["depot"]
    hot_zones = [z["zone"] for z in va["zones"][:3]]
    # Zones nearest the most critical hospital (by connection) for a surge.
    near_h1 = sorted({c["source"] if c["target"] == h1 else c["target"] for c in network["connections"] if h1 in (c["source"], c["target"]) and c["kind"] == "road"})
    near_h1 = [z for z in near_h1 if z.startswith("Z")][:4] or hot_zones
    return [
        {"key": "heat_staff", "label": "Heatwave + staff shortage at the most critical hospitals",
         "events": [_ev("heatwave", zones_all, 4, 40, mult=1.8), _ev("workforce_shortage", [h1, h2], 8, 36, severity=0.4)]},
        {"key": "heat_depot", "label": "Heatwave + loss of the depot with most dependent beds",
         "events": [_ev("heatwave", zones_all, 4, 40, mult=1.7), _ev("supply_disruption", [depot], 0, 44, severity=0.9)]},
        {"key": "isolate_hub", "label": "Close links around the most central hospital + local demand surge",
         "events": [_ev("transport_disruption", [h1], 6, 30, severity=0.95), _ev("demand_surge", near_h1, 6, 24, mult=2.0)]},
        {"key": "tertiary_cut", "label": "Infrastructure loss and staff shortage across tertiary care",
         "events": [_ev("infrastructure_disruption", tert[:1], 6, 36, severity=0.5), _ev("workforce_shortage", tert[1:2] or [h2], 6, 36, severity=0.4),
                    _ev("heatwave", zones_all, 6, 36, mult=1.5)]},
        {"key": "triple", "label": "Depot loss + staff shortage + heatwave",
         "events": [_ev("supply_disruption", [depot], 0, 44, severity=0.85), _ev("workforce_shortage", [h1], 8, 36, severity=0.4),
                    _ev("heatwave", zones_all, 4, 40, mult=1.7)]},
        {"key": "quad", "label": "Depot loss + staff shortage + vulnerable-zone isolation + heatwave",
         "events": [_ev("supply_disruption", [depot], 0, 44, severity=0.85), _ev("workforce_shortage", [h1, h2], 8, 36, severity=0.35),
                    _ev("transport_disruption", hot_zones[:2], 6, 30, severity=0.95), _ev("heatwave", zones_all, 4, 40, mult=1.8)]},
    ]


def score(m: dict[str, Any]) -> float:
    return round(100 * m["unmet_fraction"] + m["overload_hours"] / 10 + m["shortage_hours"] / 10 + 10 * m["access_disparity"], 3)


def _quick(network, events, seed, hours=SEARCH_HOURS) -> dict[str, Any]:
    res = Simulation(network, {"simulation_duration": hours, "disruption_events": events}, "baseline", seed=seed, keep_events=False).run()
    return compute_metrics(res)


def red_team_generate(seed: int = 7, progress_id: Optional[str] = None) -> dict[str, Any]:
    network = twin.base_network()
    va = vulnerability_analysis(network)
    cands = candidates(network, va)
    control = _quick(network, [], seed)
    evaluated = []
    for n, c in enumerate(cands):
        m = _quick(network, c["events"], seed)
        evaluated.append({"key": c["key"], "label": c["label"], "events": c["events"], "score": score(m),
                          "unmet_fraction": m["unmet_fraction"], "overload_hours": m["overload_hours"], "shortage_hours": m["shortage_hours"],
                          "access_disparity": m["access_disparity"], "cascade_max_depth": m["cascade_max_depth"]})
        if progress_id:
            jobs.set_progress(progress_id, progress=round((n + 1) / (len(cands) + 4), 3), stage=f"Tested emergency {n + 1} of {len(cands)}")
    best = max(evaluated, key=lambda e: e["score"])
    # H3 evidence: compare the compound scenario with each component in isolation (same seed, same policy).
    isolated = []
    for ev in best["events"]:
        m = _quick(network, [ev], seed)
        isolated.append({"type": ev["type"], "targets": ev["targets"], "unmet_fraction": m["unmet_fraction"], "score": score(m),
                         "overload_hours": m["overload_hours"], "shortage_hours": m["shortage_hours"]})
    excess_unmet = round(best["unmet_fraction"] - control["unmet_fraction"] - sum(i["unmet_fraction"] - control["unmet_fraction"] for i in isolated), 4)
    scenario_in = ScenarioIn(
        name=f"Red Team: {best['label']}"[:80],
        description=f"Created by the Red Team: it tried {len(cands)} combined emergencies on the Bengaluru network "
                    f"and kept the one that caused the most harm.",
        category="red_team", disruption_events=[DisruptionEvent(**e) for e in best["events"]], simulation_duration=72, random_seed=seed,
    )
    v = validate_scenario(scenario_in, network)
    sc = scenario_in.model_dump(mode="json") | {
        "id": simulations.new_id("scn"), "status": "validated" if v.valid else "draft", "origin": "red_team",
        "validation": v.model_dump(),
        "red_team_rationale": {
            "vulnerabilities": va["findings"], "bounds": BOUNDS, "search_hours": SEARCH_HOURS, "seed": seed,
            "control": {"unmet_fraction": control["unmet_fraction"], "score": score(control)},
            "candidates": sorted(evaluated, key=lambda e: -e["score"]), "chosen": best["key"],
            "isolated_components": isolated,
            "compound_excess_unmet": excess_unmet,
            "interpretation": (
                f"Compound unmet share {best['unmet_fraction']:.1%} vs control {control['unmet_fraction']:.1%}. "
                f"The compound effect exceeds the sum of isolated effects by {excess_unmet * 100:.1f} percentage points"
                if excess_unmet > 0 else
                f"Compound unmet share {best['unmet_fraction']:.1%} vs control {control['unmet_fraction']:.1%}. "
                f"The compound effect does not exceed the sum of isolated effects ({excess_unmet * 100:+.1f} pp)"
            ) + " (one seed; not a statistical test).",
        },
    }
    get_repo().put("scenarios", sc)
    return sc


# ----------------------------------------------------------------- arena runs


def start_run(scenario: dict[str, Any], seed: int) -> dict[str, Any]:
    run = {"id": simulations.new_id("arena"), "scenario_id": scenario["id"], "scenario_name": scenario["name"], "seed": seed,
           "status": "running", "stage": "attack", "started_at": utcnow(), "steps": []}
    get_repo().put("arena_runs", run, ref=scenario["id"])
    jobs.submit(run["id"], lambda: _attack(run["id"], scenario, seed), lambda e: _fail(run["id"], e))
    return run


def _step(run: dict[str, Any], name: str, detail: str) -> None:
    run["steps"].append({"t": utcnow(), "step": name, "detail": detail})
    get_repo().put("arena_runs", run, ref=run["scenario_id"])
    jobs.set_progress(run["id"], stage=name, detail=detail)


def _fail(run_id: str, error: str) -> None:
    repo = get_repo()
    run = repo.get("arena_runs", run_id)
    if run:
        run["status"], run["error"] = "failed", error
        repo.put("arena_runs", run, ref=run["scenario_id"])


def _attack(run_id: str, scenario: dict[str, Any], seed: int) -> None:
    repo = get_repo()
    run = repo.get("arena_runs", run_id)
    _step(run, "attack_simulation", "Running the emergency with every hospital working on its own")
    rec = simulations.create(scenario, "baseline", seed, label="exercise: emergency", parent=run_id)
    simulations.execute(rec["id"], scenario, "baseline", seed)
    run = repo.get("arena_runs", run_id)
    run["attack_simulation_id"] = rec["id"]
    _step(run, "agent_analysis", "Red Team is analysing what went wrong")
    analysis = agents_service.analyse(rec["id"], use_llm=False)
    data = repo.get("simulation_data", rec["id"])
    network = twin.base_network()
    problems = exercise.find_problems(analysis["decisions"], data, network)
    plan = agents_service.defence_plan(analysis["decisions"])
    blue = next((d for d in analysis["decisions"] if d["agent_id"] == "defence"), None)
    checks = (blue or {}).get("observation", {}).get("bound_checks", [])
    fixes = exercise.propose_fixes(plan, checks, problems, network)
    run = repo.get("arena_runs", run_id)
    run["decision_ids"] = analysis["decision_ids"]
    run["defence_plan"] = plan
    run["problems"], run["fixes"] = problems, fixes
    if not problems:
        run["status"], run["stage"] = "completed", "no_problems"
        _step(run, "completed", "Red Team found no problems: the network coped with this emergency")
        return
    if plan is None or not any(f["within_limits"] for f in fixes):
        run["status"], run["stage"] = "failed", "no_fixes"
        run["error"] = "The Blue Team could not find fixes that stay within the safety limits for this emergency."
        repo.put("arena_runs", run, ref=run["scenario_id"])
        return
    run["status"], run["stage"] = "awaiting_approval", "defence_proposed"
    _step(run, "defence_proposed", f"Red Team found {len(problems)} problems; Blue Team proposes {sum(f['within_limits'] for f in fixes)} fixes")


def execute_defence(run_id: str, fix_ids: list[str] | None = None) -> dict[str, Any]:
    repo = get_repo()
    run = repo.get("arena_runs", run_id)
    if not run:
        raise KeyError(run_id)
    if run["status"] != "awaiting_approval":
        raise ValueError(f"This exercise is {run['status'].replace('_', ' ')}, so there is nothing to approve.")
    valid = {f["id"] for f in run.get("fixes", []) if f["within_limits"]}
    chosen = valid if fix_ids is None else set(fix_ids)
    unknown = chosen - valid
    if unknown:
        raise ValueError(f"Unknown fixes: {', '.join(sorted(unknown))}.")
    if not chosen:
        raise ValueError("Choose at least one fix to test.")
    run["status"], run["chosen_fixes"] = "running", sorted(chosen)
    repo.put("arena_runs", run, ref=run["scenario_id"])
    scenario = repo.get("scenarios", run["scenario_id"])
    if scenario is None:
        scenario = repo.get("simulations", run["attack_simulation_id"])["scenario_config"] | {"id": run["scenario_id"]}
    jobs.submit(run_id, lambda: _defend(run_id, scenario), lambda e: _fail(run_id, e))
    return run


def _defend(run_id: str, scenario: dict[str, Any]) -> None:
    repo = get_repo()
    run = repo.get("arena_runs", run_id)
    plan = exercise.plan_from_fixes(run["defence_plan"], run["fixes"], run["chosen_fixes"])
    interventions = {k: v for k, v in plan.items() if k not in ("strategy", "weights")}
    _step(run, "defence_simulation", f"Re-running the same emergency with {len(run['chosen_fixes'])} Blue Team fixes")
    rec = simulations.create(scenario, plan["strategy"], run["seed"], interventions=interventions, weights=plan.get("weights"),
                             label="exercise: with fixes", parent=run_id)
    simulations.execute(rec["id"], scenario, plan["strategy"], run["seed"], interventions=interventions, weights=plan.get("weights"))
    atk = repo.get("simulations", run["attack_simulation_id"])
    dfn = repo.get("simulations", rec["id"])
    data = repo.get("simulation_data", rec["id"])
    keys = ["unmet_demand", "unmet_fraction", "avg_wait_hours", "overload_hours", "shortage_hours", "recovery_hours",
            "resource_utilisation", "access_disparity", "vulnerable_gap", "transport_minutes", "redirects", "cascade_max_depth"]
    comparison = []
    for k in keys:
        a, d = atk["metrics"].get(k), dfn["metrics"].get(k)
        comparison.append({"metric": k, "attack": a, "defended": d,
                           "difference": None if a is None or d is None else round(d - a, 4)})
    run = repo.get("arena_runs", run_id)
    for p in run["problems"]:
        p["after"] = exercise.measure(data, p["kind"], p["entity"])
        p["outcome"] = exercise.outcome(p["kind"], p["before"], p["after"])
    run["applied_plan"] = plan
    run["defended_simulation_id"] = rec["id"]
    run["comparison"] = comparison
    run["comparison_note"] = "Same emergency and same random draws in both runs, so the differences come from the fixes. One run each: use Experiment Studio to repeat it."
    run["status"], run["stage"], run["completed_at"] = "completed", "completed", utcnow()
    _step(run, "completed", "Fixes tested; every problem re-measured")
    jobs.set_progress(run_id, progress=1.0)


def timeline(sim_id: str) -> list[dict[str, Any]]:
    data = get_repo().get("simulation_data", sim_id)
    if not data:
        return []
    keep = ("disruption_start", "disruption_end", "shortage_start", "shortage_end", "overload_start", "overload_end", "status_change",
            "intervention", "staff_absence", "capacity_reduction", "route_disruption", "supply_disruption", "supply_transfer")
    return [e for e in data["event_log"] if e["type"] in keep]


AGENT_IDS = [a["id"] for a in AGENTS]

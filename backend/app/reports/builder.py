"""Resilience reports built only from stored experiment / arena records.

Narrative sentences are templated from the measured numbers; nothing is invented.
Findings state direction and size of measured differences and, where a test was
run, its p-value, without claiming significance beyond what the test supports.
"""
from __future__ import annotations

import csv
import io
import uuid
from typing import Any, Optional

from app.agents.specialists import AGENTS, LIMITATIONS
from app.database.repository import get_repo, utcnow
from app.experiments.metrics import METRIC_DEFS
from app.simulation.engine import MODEL_ASSUMPTIONS
from app.simulation.scenarios import DISRUPTION_INFO
from app.schemas.scenario import DisruptionType
from app.services import twin

KEY_METRICS = ["unmet_demand", "avg_wait_hours", "overload_hours", "shortage_hours", "recovery_hours",
               "resource_utilisation", "access_disparity", "vulnerable_gap", "transport_minutes"]


def _fmt(v: Optional[float], unit: str = "") -> str:
    if v is None:
        return "n/a"
    if unit == "fraction" or unit == "fraction points":
        return f"{v * 100:.1f}%" if unit == "fraction" else f"{v * 100:.1f} pp"
    return f"{v:,.2f}" if abs(v) < 100 else f"{v:,.0f}"


def _disruptions(scenario: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for e in scenario.get("disruption_events", []):
        info = DISRUPTION_INFO[DisruptionType(e["type"])]
        out.append({"type": info["label"], "targets": e["targets"], "start_hour": e["start_hour"], "duration_hours": e["duration_hours"],
                    "severity": e["severity"] if e["type"] not in ("heatwave", "demand_surge") else None,
                    "demand_multiplier": e.get("demand_multiplier"), "effect": info["effect"]})
    return out


def _initial_conditions() -> dict[str, Any]:
    view = twin.initial_view()
    s = twin.summary(view)
    return {"hospitals": s["hospitals"], "zones": s["zones"], "ambulances": s["ambulances"], "depots": s["depots"],
            "total_beds": s["total_beds"], "occupied_beds": s["occupied_beds"], "baseline_demand_per_hour": s["demand_rate"],
            "hospital_inventory": s["hospital_inventory"], "synthetic": True}


def build_experiment_report(exp: dict[str, Any]) -> dict[str, Any]:
    repo = get_repo()
    scenario = repo.get("scenarios", exp["scenario_id"]) or {}
    res = exp["results"]
    stats, paired = res["statistics"], res["paired_vs_baseline"]
    labels = {c["key"]: c["label"] for c in exp["conditions"]}

    table = []
    for m in KEY_METRICS + ["unmet_fraction"]:
        row = {"metric": m, "label": METRIC_DEFS[m]["label"], "unit": METRIC_DEFS[m]["unit"], "better": METRIC_DEFS[m]["better"]}
        for c in labels:
            row[c] = stats[c][m]
        table.append(row)

    findings = []
    for c, diffs in paired.items():
        for m in ("unmet_demand", "avg_wait_hours", "overload_hours", "access_disparity", "transport_minutes"):
            d = diffs[m]
            if d["mean"] is None:
                continue
            unit = METRIC_DEFS[m]["unit"]
            direction = "lower" if d["mean"] < 0 else "higher" if d["mean"] > 0 else "unchanged"
            test = f"; {d['test']} p = {d['p_value']}" if d.get("p_value") is not None else f"; {d['note']}" if d.get("note") else ""
            ci = f", 95% CI of mean difference [{_fmt(d['ci95'][0], unit)}, {_fmt(d['ci95'][1], unit)}]" if d.get("ci95") else ""
            findings.append({"condition": c, "metric": m, "mean_difference": d["mean"], "p_value": d.get("p_value"),
                             "text": f"{labels[c]} vs baseline: {METRIC_DEFS[m]['label'].lower()} {direction} by {_fmt(abs(d['mean']), unit)} {'' if unit in ('fraction', 'fraction points') else unit} on average over {d['n']} paired trials{ci}{test}."})

    # Equity section.
    zone = res["zone_unmet_fraction"]
    zones_net = {z["id"]: z for z in twin.base_network()["zones"]}
    equity = {"zone_unmet_fraction": zone, "vulnerability": {z: zones_net[z]["vulnerability_score"] for z in zones_net},
              "disparity": {c: stats[c]["access_disparity"] for c in labels}, "vulnerable_gap": {c: stats[c]["vulnerable_gap"] for c in labels}}

    # Failure propagation: rerun is not needed; the arena / single simulations record full cascades.
    sims = [s for s in repo.list("simulations", ref=exp["scenario_id"], limit=20) if s.get("status") == "completed"]
    cascade = None
    if sims:
        data = repo.get("simulation_data", sims[0]["id"])
        if data:
            from collections import Counter

            prop = data["propagation"]
            cascade = {"simulation_id": sims[0]["id"], "strategy": sims[0]["strategy"], "records": len(prop),
                       "max_depth": max((p["depth"] for p in prop), default=0), "by_mechanism": dict(Counter(p["mechanism"] for p in prop)),
                       "first_links": prop[:25]}
    decisions = []
    if sims:
        decisions = repo.list("agent_decisions", ref=sims[0]["id"], limit=20)

    unmet_b = stats.get("baseline", {}).get("unmet_demand", {}).get("mean")
    best = min((c for c in labels), key=lambda c: stats[c]["unmet_demand"]["mean"] if stats[c]["unmet_demand"]["mean"] is not None else 1e18)
    summary = (f"Experiment '{exp['name']}' compared {len(labels)} conditions on scenario '{scenario.get('name', exp['scenario_id'])}' over "
               f"{len(exp['random_seeds'])} paired trials of {exp['simulation_duration']} simulated hours. "
               f"Lowest mean unmet demand: {labels[best]} ({_fmt(stats[best]['unmet_demand']['mean'])} units"
               + (f" vs {_fmt(unmet_b)} for the baseline)." if unmet_b is not None and best != "baseline" else ").")
               + " All values are from a synthetic model and are not real-world predictions.")

    sections = [
        {"key": "executive_summary", "title": "1. Executive summary", "text": summary, "findings": findings[:6]},
        {"key": "identification", "title": "2. Experiment identification", "data": {
            "experiment_id": exp["id"], "name": exp["name"], "created_at": exp["created_at"], "completed_at": exp.get("completed_at"),
            "scenario_id": exp["scenario_id"], "hypotheses": exp.get("hypotheses", [])}},
        {"key": "scenario", "title": "3. Scenario description", "data": {"name": scenario.get("name"), "description": scenario.get("description"),
                                                                        "category": scenario.get("category"), "origin": scenario.get("origin")}},
        {"key": "initial_conditions", "title": "4. Initial network conditions", "data": _initial_conditions()},
        {"key": "disruptions", "title": "5. Disruptions introduced", "data": _disruptions(scenario)},
        {"key": "methodology", "title": "6. Simulation methodology", "data": {
            "engine": "SimPy discrete-event simulation; NetworkX shortest paths; OR-Tools GLOP linear programs",
            "design": "Paired trials: each trial runs every condition with the same seed (common random numbers).",
            "assumptions": MODEL_ASSUMPTIONS, "versions": res["versions"], "notes": res["notes"]}},
        {"key": "agents", "title": "7. AI agents activated", "data": {"agents": AGENTS, "decisions_referenced": [
            {"agent": d["agent_id"], "status": d["execution_status"], "explanation": d["explanation"]} for d in decisions]}},
        {"key": "proposals", "title": "8. Intervention proposals", "data": [
            {"agent": d["agent_id"], "action": d["proposed_action"], "status": d["execution_status"]} for d in decisions if d.get("proposed_action")]},
        {"key": "executed", "title": "9. Executed interventions", "data": [
            {"condition": c["key"], "label": c["label"], "strategy": c["strategy"], "interventions": c["interventions"]} for c in exp["conditions"]]},
        {"key": "comparison", "title": "10. Strategy comparison", "data": {"labels": labels, "paired_vs_baseline": paired}, "findings": findings},
        {"key": "metrics", "title": "11. Performance metrics", "data": {"table": table, "definitions": res["metric_definitions"],
                                                                         "timeseries": res["timeseries"]}},
        {"key": "equity", "title": "12. Access-equity analysis", "data": equity},
        {"key": "propagation", "title": "13. Failure propagation analysis", "data": cascade,
         "text": None if cascade else "No single simulation of this scenario with a full event record exists yet; run one from the Scenario Laboratory to record cascades."},
        {"key": "limitations", "title": "14. Limitations", "data": LIMITATIONS + [
            f"{len(exp['random_seeds'])} trials; results describe this synthetic network only.",
            "Recovery time is censored when the network does not recover before the horizon."]},
        {"key": "reproducibility", "title": "15. Reproducibility", "data": {
            "random_seeds": exp["random_seeds"], "trial_count": len(exp["random_seeds"]), "simulation_duration": exp["simulation_duration"],
            "conditions": exp["conditions"], "weights": exp.get("weights"), "network_seed": twin.base_network()["seed"],
            "versions": res["versions"], "scenario_config": {k: scenario.get(k) for k in ("disruption_events", "simulation_duration", "random_seed")}}},
    ]
    return {"id": f"rep_{uuid.uuid4().hex[:10]}", "kind": "experiment", "source_id": exp["id"], "title": f"Resilience report: {exp['name']}",
            "scenario_id": exp["scenario_id"], "status": "completed", "generated_at": utcnow(), "sections": sections}


def build_arena_report(run: dict[str, Any]) -> dict[str, Any]:
    repo = get_repo()
    scenario = repo.get("scenarios", run["scenario_id"]) or {}
    atk = repo.get("simulations", run["attack_simulation_id"])
    dfn = repo.get("simulations", run.get("defended_simulation_id")) if run.get("defended_simulation_id") else None
    data = repo.get("simulation_data", run["attack_simulation_id"]) or {"propagation": []}
    from collections import Counter

    prop = data["propagation"]
    comp = run.get("comparison") or []
    lines = []
    for r in comp:
        if r["metric"] in KEY_METRICS and r["difference"] is not None:
            u = METRIC_DEFS[r["metric"]]["unit"]
            lines.append(f"{METRIC_DEFS[r['metric']]['label']}: {_fmt(r['attack'], u)} in the emergency, {_fmt(r['defended'], u)} with fixes.")
    problems, fixes = run.get("problems") or [], run.get("fixes") or []
    chosen = set(run.get("chosen_fixes") or [])
    outcomes = Counter(p.get("outcome") for p in problems if p.get("outcome"))
    summary = (f"Exercise on '{scenario.get('name')}'. The Red Team found {len(problems)} problems "
               f"({sum(p['severity'] == 'critical' for p in problems)} critical) in the emergency run, where every hospital worked on its own. "
               f"The Blue Team proposed {sum(f['within_limits'] for f in fixes)} fixes within the safety limits. "
               + (f"{len(chosen)} were tested on the same emergency: {outcomes.get('solved', 0)} problems solved, {outcomes.get('reduced', 0)} reduced, "
                  f"{outcomes.get('unchanged', 0)} unchanged, {outcomes.get('worse', 0)} worse. " if dfn else "The fixes have not been tested yet. ")
               + "One run each: differences are descriptive, not statistical.")
    sections = [
        {"key": "executive_summary", "title": "1. Executive summary", "text": summary, "findings": [{"text": t} for t in lines]},
        {"key": "identification", "title": "2. Run identification", "data": {"exercise_id": run["id"], "started_at": run["started_at"],
                                                                             "completed_at": run.get("completed_at"), "scenario_id": run["scenario_id"]}},
        {"key": "scenario", "title": "3. Scenario description", "data": {"name": scenario.get("name"), "description": scenario.get("description"),
                                                                        "origin": scenario.get("origin"), "red_team_rationale": scenario.get("red_team_rationale")}},
        {"key": "initial_conditions", "title": "4. Initial network conditions", "data": _initial_conditions()},
        {"key": "disruptions", "title": "5. Disruptions introduced", "data": _disruptions(scenario)},
        {"key": "methodology", "title": "6. Simulation methodology", "data": {
            "design": "The emergency is run with every hospital working on its own. The Red Team lists the problems from that run; the Blue Team proposes fixes "
                      "within fixed safety limits; the chosen fixes are applied in a second run of the same emergency with the same random draws, and every problem is re-measured.",
            "assumptions": MODEL_ASSUMPTIONS}},
        {"key": "agents", "title": "7. Red Team findings", "data": [
            {k: p.get(k) for k in ("id", "severity", "area", "title", "evidence", "before", "after", "outcome")} for p in problems]},
        {"key": "proposals", "title": "8. Blue Team fixes", "data": [
            {k: f.get(k) for k in ("id", "area", "title", "detail", "limit", "addresses", "within_limits")} | {"tested": f["id"] in chosen} for f in fixes]},
        {"key": "executed", "title": "9. Fixes applied in the test run", "data": run.get("applied_plan") if dfn else None},
        {"key": "comparison", "title": "10. Strategy comparison", "data": {"rows": comp, "note": run.get("comparison_note")}},
        {"key": "metrics", "title": "11. Performance metrics", "data": {"attack": atk.get("metrics") if atk else None, "defended": dfn.get("metrics") if dfn else None}},
        {"key": "equity", "title": "12. Access-equity analysis", "data": {"attack": atk.get("zone_metrics") if atk else None, "defended": dfn.get("zone_metrics") if dfn else None}},
        {"key": "propagation", "title": "13. Failure propagation analysis", "data": {"records": len(prop), "max_depth": max((p["depth"] for p in prop), default=0),
                                                                                    "by_mechanism": dict(Counter(p["mechanism"] for p in prop)), "first_links": prop[:25]}},
        {"key": "limitations", "title": "14. Limitations", "data": LIMITATIONS + ["A single paired run cannot establish a general effect; use Experiment Studio for repeated trials."]},
        {"key": "reproducibility", "title": "15. Reproducibility", "data": {"seed": run["seed"], "attack_simulation_id": run["attack_simulation_id"],
                                                                            "defended_simulation_id": run.get("defended_simulation_id"),
                                                                            "scenario_config": {k: scenario.get(k) for k in ("disruption_events", "simulation_duration")},
                                                                            "network_seed": twin.base_network()["seed"]}},
    ]
    return {"id": f"rep_{uuid.uuid4().hex[:10]}", "kind": "arena", "source_id": run["id"], "title": f"Exercise report: {scenario.get('name')}",
            "scenario_id": run["scenario_id"], "status": "completed", "generated_at": utcnow(), "sections": sections}


def experiment_csv(exp: dict[str, Any]) -> str:
    buf = io.StringIO()
    keys = list(exp["trials"][0]["metrics"].keys()) if exp.get("trials") else []
    w = csv.writer(buf)
    w.writerow(["experiment_id", "trial", "seed", "condition", "strategy", *keys])
    for t in exp.get("trials", []):
        w.writerow([exp["id"], t["trial"], t["seed"], t["condition"], t["strategy"], *[t["metrics"].get(k) for k in keys]])
    return buf.getvalue()


def arena_csv(run: dict[str, Any]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["exercise_id", "metric", "emergency", "with_fixes", "difference"])
    for r in run.get("comparison") or []:
        w.writerow([run["id"], r["metric"], r["attack"], r["defended"], r["difference"]])
    return buf.getvalue()

"""Reproducible paired experiments.

For trial k the seed is seeds[k]; every condition in that trial uses the same
seed, so all conditions face identical synthetic demand (common random numbers)
and differences are paired.
"""
from __future__ import annotations

from typing import Any, Optional

from app.core.config import METRICS_VERSION, OPTIMISATION_MODEL_VERSION, SIMULATION_MODEL_VERSION
from app.database.repository import get_repo, utcnow
from app.experiments.metrics import METRIC_DEFS, PRIMARY_METRICS, compute_metrics, describe, paired_difference
from app.services import jobs, twin
from app.simulation.engine import Simulation

CONDITION_LABELS = {
    "baseline": "A. Independent baseline",
    "coordinated": "B. Coordinated optimisation",
    "equity": "C. Equity-aware optimisation",
    "agents_only": "Ablation: agent interventions, no optimisation",
    "full_system": "Ablation: full system (optimisation + agent interventions)",
}
REPORT_METRICS = PRIMARY_METRICS + ["unmet_fraction", "vulnerable_gap", "ambulance_minutes", "redirects", "p90_wait_hours"]


def conditions_for(strategies: list[str], ablation_plan: Optional[dict[str, Any]], weights: dict[str, float]) -> list[dict[str, Any]]:
    conds = [{"key": s, "label": CONDITION_LABELS[s], "strategy": s, "interventions": None, "weights": weights} for s in strategies]
    if ablation_plan:
        iv = {k: v for k, v in ablation_plan.items() if k not in ("strategy", "weights")}
        conds.append({"key": "agents_only", "label": CONDITION_LABELS["agents_only"], "strategy": "baseline", "interventions": iv, "weights": weights})
        conds.append({"key": "full_system", "label": CONDITION_LABELS["full_system"], "strategy": ablation_plan["strategy"], "interventions": iv,
                      "weights": weights | (ablation_plan.get("weights") or {})})
    return conds


def _series(res: dict[str, Any]) -> dict[str, list[float]]:
    snaps = [s for s in res["snapshots"] if s["t"] < res["duration"]]
    seen, out = set(), {"unmet": [], "occupancy": [], "overloaded": [], "waiting": [], "short": []}
    for s in snaps:
        if s["t"] in seen:
            continue
        seen.add(s["t"])
        hs = s["hospitals"].values()
        out["unmet"].append(sum(z["unmet"] for z in s["zones"].values()))
        occ = sum(h["occupied"] for h in hs)
        beds = sum(h["beds_eff"] for h in hs)
        out["occupancy"].append(round(occ / beds, 4) if beds else 1.0)
        out["overloaded"].append(sum(1 for h in hs if h["overloaded"]))
        out["short"].append(sum(1 for h in hs if h["shortage"]))
        out["waiting"].append(s["waiting"])
    return out


def run_experiment(exp_id: str) -> None:
    repo = get_repo()
    exp = repo.get("experiments", exp_id)
    scenario = repo.get("scenarios", exp["scenario_id"])
    network = twin.base_network()
    sc = dict(scenario, simulation_duration=exp["simulation_duration"])
    conds = exp["conditions"]
    trials: list[dict[str, Any]] = []
    series_acc: dict[str, dict[str, list[list[float]]]] = {c["key"]: {} for c in conds}
    total = len(exp["random_seeds"]) * len(conds)
    done = 0
    for k, seed in enumerate(exp["random_seeds"]):
        for c in conds:
            res = Simulation(network, sc, strategy=c["strategy"], seed=seed, interventions=c["interventions"],
                             weights=c["weights"], keep_events=False).run()
            m = compute_metrics(res)
            trials.append({
                "trial": k + 1, "seed": seed, "condition": c["key"], "strategy": c["strategy"],
                "metrics": {key: m.get(key) for key in REPORT_METRICS} | {"recovery_censored": m["recovery_censored"], "demand_total": m["demand_total"],
                                                                          "demand_censored": m["demand_censored"], "admitted": m["admitted"]},
                "zones": m["zones"], "cascade_max_depth": m["cascade_max_depth"],
            })
            for name, vals in _series(res).items():
                series_acc[c["key"]].setdefault(name, []).append(vals)
            done += 1
            jobs.set_progress(exp_id, progress=round(done / total, 3), stage=f"trial {k + 1}/{len(exp['random_seeds'])}: {c['label']}")
            exp["progress"] = {"done": done, "total": total}
            if done % len(conds) == 0:
                exp["trials"] = trials
                repo.put("experiments", exp, ref=exp["scenario_id"])
    exp["trials"] = trials
    exp["results"] = summarise(exp, trials, series_acc)
    exp["status"], exp["completed_at"] = "completed", utcnow()
    repo.put("experiments", exp, ref=exp["scenario_id"])


def summarise(exp: dict[str, Any], trials: list[dict[str, Any]], series_acc) -> dict[str, Any]:
    conds = [c["key"] for c in exp["conditions"]]
    by = {c: [t for t in trials if t["condition"] == c] for c in conds}
    stats = {c: {m: describe([t["metrics"].get(m) for t in sorted(by[c], key=lambda t: t["trial"])]) for m in REPORT_METRICS} for c in conds}
    paired = {}
    if "baseline" in conds:
        base = sorted(by["baseline"], key=lambda t: t["trial"])
        for c in conds:
            if c == "baseline":
                continue
            other = sorted(by[c], key=lambda t: t["trial"])
            paired[c] = {m: paired_difference([t["metrics"].get(m) for t in base], [t["metrics"].get(m) for t in other]) for m in REPORT_METRICS}
    zone_means = {}
    for c in conds:
        acc: dict[str, list[float]] = {}
        for t in by[c]:
            for z, v in t["zones"].items():
                acc.setdefault(z, []).append(v["unmet_fraction"])
        zone_means[c] = {z: round(sum(v) / len(v), 4) for z, v in sorted(acc.items())}
    series = {}
    for c, d in series_acc.items():
        series[c] = {}
        for name, runs in d.items():
            n = min(len(r) for r in runs)
            series[c][name] = [round(sum(r[i] for r in runs) / len(runs), 4) for i in range(n)]
    recovery_censored = {c: sum(1 for t in by[c] if t["metrics"]["recovery_censored"]) for c in conds}
    return {
        "metric_definitions": {m: METRIC_DEFS[m] for m in REPORT_METRICS if m in METRIC_DEFS},
        "statistics": stats, "paired_vs_baseline": paired, "zone_unmet_fraction": zone_means,
        "timeseries": series, "recovery_censored_trials": recovery_censored,
        "versions": {"simulation": SIMULATION_MODEL_VERSION, "optimisation": OPTIMISATION_MODEL_VERSION, "metrics": METRICS_VERSION},
        "notes": [
            "Each trial runs every condition with the same random seed (paired design).",
            "Confidence intervals: 95% t-intervals on the mean. Paired tests: two-sided Wilcoxon signed-rank on per-trial differences, reported only for 6 or more trials.",
            "p-values are not corrected for multiple comparisons.",
            "Recovery time is censored (null) in trials where the recovery condition was not reached before the horizon; summaries use the uncensored trials only.",
        ],
    }

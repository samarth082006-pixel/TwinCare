"""Running and storing simulations."""
from __future__ import annotations

import uuid
from typing import Any, Optional

from app.database.repository import get_repo, utcnow
from app.experiments.metrics import compute_metrics
from app.services import jobs, twin
from app.simulation.engine import Simulation

LIGHT_KEYS = ("t", "network_status", "waiting")


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def _light(snap: dict[str, Any]) -> dict[str, Any]:
    return {
        "t": snap["t"], "network_status": snap["network_status"], "waiting": snap["waiting"],
        "occupied": sum(h["occupied"] for h in snap["hospitals"].values()),
        "beds": sum(h["beds_eff"] for h in snap["hospitals"].values()),
        "overloaded": [k for k, h in snap["hospitals"].items() if h["overloaded"]],
        "short": [k for k, h in snap["hospitals"].items() if h["shortage"]],
        "unmet_last_hour": sum(z["unmet"] for z in snap["zones"].values()),
        "arrivals_last_hour": sum(z["arrivals"] for z in snap["zones"].values()),
    }


def execute(sim_id: str, scenario: dict[str, Any], strategy: str, seed: int, interventions: Optional[dict[str, Any]] = None,
            weights: Optional[dict[str, float]] = None, keep_events: bool = True, make_active: bool = True) -> dict[str, Any]:
    """Run synchronously, persist results, and return the simulation record."""
    repo = get_repo()
    rec = repo.get("simulations", sim_id)
    trail: list[dict[str, Any]] = []

    def progress(frac: float, snap: dict[str, Any]) -> None:
        trail.append(_light(snap))
        jobs.set_progress(sim_id, progress=round(frac, 3), latest=trail[-1], trail=trail[-200:])

    sim = Simulation(twin.base_network(), scenario, strategy=strategy, seed=seed, interventions=interventions,
                     weights=weights, keep_events=keep_events, progress=progress)
    result = sim.run()
    metrics = compute_metrics(result)
    repo.put("simulation_data", {"id": sim_id, **result}, ref=sim_id)
    rec.update({
        "status": "completed", "completed_at": utcnow(), "metrics": {k: v for k, v in metrics.items() if k not in ("zones", "hospitals")},
        "zone_metrics": metrics["zones"], "hospital_metrics": metrics["hospitals"],
        "initial_state": _light(result["initial_snapshot"]), "final_state": _light(result["final_snapshot"]),
        "event_count": len(result["event_log"]), "propagation_count": len(result["propagation"]),
        "model_version": result["model_version"], "weights": result["weights"], "assumptions": result["assumptions"],
    })
    repo.put("simulations", rec, ref=rec.get("scenario_id"))
    sc = repo.get("scenarios", rec["scenario_id"]) if rec.get("scenario_id") else None
    if sc:
        sc["status"], sc["last_simulation_id"] = "completed", sim_id
        repo.put("scenarios", sc)
    if make_active:
        twin.set_active(sim_id)
    return rec


def create(scenario: dict[str, Any], strategy: str, seed: int, interventions=None, weights=None, label: str = "",
           parent: Optional[str] = None) -> dict[str, Any]:
    sim_id = new_id("sim")
    rec = {
        "id": sim_id, "scenario_id": scenario.get("id"), "scenario_name": scenario.get("name"), "strategy": strategy,
        "random_seed": seed, "duration": scenario.get("simulation_duration", 72), "interventions": interventions or {},
        "label": label, "parent": parent, "status": "running", "started_at": utcnow(), "completed_at": None,
        "scenario_config": {k: scenario.get(k) for k in ("name", "category", "disruption_events", "simulation_duration")},
    }
    get_repo().put("simulations", rec, ref=scenario.get("id"))
    return rec


def mark_failed(sim_id: str, error: str) -> None:
    repo = get_repo()
    rec = repo.get("simulations", sim_id)
    if rec:
        rec["status"], rec["error"], rec["completed_at"] = "failed", error, utcnow()
        repo.put("simulations", rec, ref=rec.get("scenario_id"))
        if rec.get("scenario_id"):
            sc = repo.get("scenarios", rec["scenario_id"])
            if sc:
                sc["status"] = "failed"
                repo.put("scenarios", sc)


def launch(scenario: dict[str, Any], strategy: str, seed: int, interventions=None, weights=None, label: str = "") -> dict[str, Any]:
    rec = create(scenario, strategy, seed, interventions, weights, label)
    if scenario.get("id"):
        repo = get_repo()
        sc = repo.get("scenarios", scenario["id"])
        if sc:
            sc["status"] = "running"
            repo.put("scenarios", sc)
    jobs.submit(rec["id"], lambda: execute(rec["id"], scenario, strategy, seed, interventions, weights), lambda e: mark_failed(rec["id"], e))
    return rec

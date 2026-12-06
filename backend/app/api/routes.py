"""HTTP API (PRD section 13)."""
from __future__ import annotations

import asyncio
import json

import httpx
from typing import Any, Optional

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from fastapi.responses import PlainTextResponse, StreamingResponse

from app.agents.llm import llm_available, llm_provider
from app.core.config import SIMULATION_MODEL_VERSION, settings
from app.database.repository import get_repo, utcnow
from app.experiments import runner
from app.reports import builder
from app.schemas.api import (
    ArenaRunIn, ExperimentRunIn, FixChoiceIn, Health, OptimisationRunIn, RedTeamIn, ReportCreateIn, SimulationRunIn,
)
from app.schemas.scenario import Scenario, ScenarioIn, ValidationResult
from app.services import arena, jobs, simulations, twin, weather
from app.services.optimisation_service import run_optimisation
from app.simulation.scenarios import DISRUPTION_INFO, TARGET_KIND, TEMPLATES, validate_scenario


class APIError(Exception):
    def __init__(self, status: int, code: str, message: str, details: Any = None):
        self.status, self.code, self.message, self.details = status, code, message, details


def not_found(kind: str, id_: str) -> APIError:
    return APIError(404, "not_found", f"{kind} '{id_}' was not found.")


def _get(collection: str, kind: str, id_: str) -> dict[str, Any]:
    doc = get_repo().get(collection, id_)
    if doc is None:
        raise not_found(kind, id_)
    return doc


router = APIRouter(prefix="/api")


# ----------------------------------------------------------------- health
@router.get("/health", response_model=Health, tags=["health"])
def health() -> Health:
    db = "ok"
    try:
        get_repo().ping()
    except Exception as exc:  # noqa: BLE001
        db = f"error: {exc}"
    try:
        from ortools.linear_solver import pywraplp

        solver = "ok" if pywraplp.Solver.CreateSolver("GLOP") else "unavailable"
    except Exception:  # noqa: BLE001
        solver = "unavailable"
    from app.agents.graph import HAVE_LANGGRAPH

    return Health(status="ok" if db == "ok" and solver == "ok" else "degraded", version="1.0.0", database=db, solver=solver,
                  simulation=SIMULATION_MODEL_VERSION,
                  agents={"orchestrator": "langgraph" if HAVE_LANGGRAPH else "sequential", "llm": "enabled" if llm_available() else "disabled (deterministic agents only)",
                          "llm_provider": llm_provider(), "llm_model": settings.llm_model if llm_available() else None},
                  time=utcnow())


# ----------------------------------------------------------------- network
@router.get("/network", tags=["network"])
def network(view: str = Query("current", pattern="^(current|initial)$"), simulation_id: Optional[str] = None, hour: Optional[int] = Query(None, ge=0)):
    if view == "initial":
        v = twin.initial_view()
        v["view"] = {"mode": "initial", "simulation_id": None, "hour": 0}
    else:
        if simulation_id:
            _get("simulations", "Simulation", simulation_id)
        v = twin.current_view(simulation_id, hour)
    return v | {"summary": twin.summary(v), "alerts": twin.alerts(v)}


@router.get("/network/hospitals", tags=["network"])
def hospitals():
    return twin.current_view()["hospitals"]


@router.get("/network/zones", tags=["network"])
def zones():
    return twin.current_view()["zones"]


@router.get("/network/ambulances", tags=["network"])
def ambulances():
    return twin.current_view()["ambulances"]


@router.get("/network/depots", tags=["network"])
def depots():
    return twin.current_view()["depots"]


@router.post("/network/reset", tags=["network"])
def reset_network():
    twin.set_active(None)
    return {"status": "reset", "mode": "initial"}


@router.get("/overview", tags=["network"])
def overview():
    v = twin.current_view()
    repo = get_repo()
    rec = twin.twin_record()
    active = repo.get("simulations", rec["active_simulation_id"]) if rec.get("active_simulation_id") else None
    series = None
    if active and active.get("status") == "completed":
        data = repo.get("simulation_data", active["id"])
        if data:
            series = _series(data)
    running = [s for s in repo.list("simulations", limit=20) if s["status"] == "running"]
    return {
        "summary": twin.summary(v), "alerts": twin.alerts(v), "view": v["view"], "series": series,
        "active_simulation": active and {k: active.get(k) for k in ("id", "scenario_name", "strategy", "status", "completed_at", "metrics", "duration", "random_seed")},
        "running_simulations": [{k: s.get(k) for k in ("id", "scenario_name", "strategy", "started_at")} for s in running],
        "latest_exercise": next((_exercise_brief(r) for r in repo.list("arena_runs", limit=1)), None),
        "counts": {c: repo.count(c) for c in ("scenarios", "simulations", "experiments", "reports")} | {"exercises": repo.count("arena_runs")},
        "latest_report": next(iter(repo.list("reports", limit=1)), None) and _report_brief(repo.list("reports", limit=1)[0]),
        "hospitals": [{k: h.get(k) for k in ("id", "name", "facility_type", "total_beds", "effective_beds", "occupied_beds", "available_beds", "occupancy_ratio", "operational_status")} for h in v["hospitals"]],
        "zones": [{k: z.get(k) for k in ("id", "name", "demand_rate", "current_demand_rate", "demand_multiplier", "vulnerability_score", "arrivals_last_hour", "unmet_last_hour")} for z in v["zones"]],
    }


def _exercise_brief(r):
    probs = r.get("problems") or []
    return {k: r.get(k) for k in ("id", "scenario_id", "scenario_name", "status", "started_at", "completed_at")} | {
        "problems": len(probs), "critical": sum(p["severity"] == "critical" for p in probs),
        "fixes": sum(f["within_limits"] for f in r.get("fixes") or []),
        "solved": sum(p.get("outcome") == "solved" for p in probs), "reduced": sum(p.get("outcome") == "reduced" for p in probs)}


def _report_brief(r):
    return {k: r.get(k) for k in ("id", "title", "kind", "source_id", "generated_at", "scenario_id")}


# ----------------------------------------------------------------- scenarios
@router.get("/scenarios/templates", tags=["scenarios"])
def scenario_templates():
    return {"templates": TEMPLATES, "disruption_types": [
        {"type": t.value, "label": info["label"], "effect": info["effect"], "uses": info["uses"], "targets": TARGET_KIND[t]}
        for t, info in DISRUPTION_INFO.items()]}


@router.get("/scenarios", tags=["scenarios"])
def list_scenarios(limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0)):
    return get_repo().list("scenarios", limit=limit, offset=offset)


def _validated(body: ScenarioIn) -> tuple[ValidationResult, str]:
    v = validate_scenario(body, twin.base_network())
    return v, "validated" if v.valid else "draft"


@router.post("/scenarios", status_code=201, tags=["scenarios"])
def create_scenario(body: ScenarioIn):
    v, status = _validated(body)
    sc = Scenario(**body.model_dump(), id=simulations.new_id("scn"), status=status, validation=v).model_dump(mode="json")
    return get_repo().put("scenarios", sc)


@router.get("/scenarios/{scenario_id}", tags=["scenarios"])
def get_scenario(scenario_id: str):
    sc = _get("scenarios", "Scenario", scenario_id)
    sc["simulations"] = [{k: s.get(k) for k in ("id", "strategy", "status", "random_seed", "completed_at", "label")}
                         for s in get_repo().list("simulations", ref=scenario_id, limit=50)]
    return sc


@router.put("/scenarios/{scenario_id}", tags=["scenarios"])
def update_scenario(scenario_id: str, body: ScenarioIn):
    sc = _get("scenarios", "Scenario", scenario_id)
    if sc["status"] == "running":
        raise APIError(409, "conflict", "This scenario is running and cannot be edited.")
    v, status = _validated(body)
    sc.update(body.model_dump(mode="json"))
    sc["validation"], sc["status"] = v.model_dump(), status
    return get_repo().put("scenarios", sc)


@router.delete("/scenarios/{scenario_id}", tags=["scenarios"])
def delete_scenario(scenario_id: str, include_runs: bool = Query(False, description="Also delete every run, exercise, experiment and report made from it.")):
    sc = _get("scenarios", "Scenario", scenario_id)
    if sc["status"] == "running":
        raise APIError(409, "conflict", "This scenario is running and cannot be deleted.")
    repo = get_repo()
    removed: dict[str, int] = {}
    if include_runs:
        sims = repo.list("simulations", ref=scenario_id, limit=500)
        arenas = repo.list("arena_runs", ref=scenario_id, limit=500)
        exps = repo.list("experiments", ref=scenario_id, limit=500)
        if any(d.get("status") == "running" for d in sims + arenas + exps):
            raise APIError(409, "conflict", "A run from this scenario is still going. Wait for it to finish, then delete.")

        def drop(coll: str, doc_id: str) -> None:
            repo.delete(coll, doc_id)
            removed[coll] = removed.get(coll, 0) + 1

        active = (twin.twin_record() or {}).get("active_simulation_id")
        for sim in sims:
            for coll in ("agent_decisions", "optimisation_runs", "reports"):
                for d in repo.list(coll, ref=sim["id"], limit=500):
                    drop(coll, d["id"])
            if repo.get("simulation_data", sim["id"]):
                drop("simulation_data", sim["id"])
            drop("simulations", sim["id"])
        for doc, coll in [(a, "arena_runs") for a in arenas] + [(e, "experiments") for e in exps]:
            for d in repo.list("reports", ref=doc["id"], limit=500):
                drop("reports", d["id"])
            drop(coll, doc["id"])
        if active and any(sim["id"] == active for sim in sims):
            # Show the latest remaining finished run instead of an empty twin
            rest = [x for x in repo.list("simulations", limit=200) if x.get("status") == "completed"]
            twin.set_active(rest[0]["id"] if rest else None)
    repo.delete("scenarios", scenario_id)
    return {"deleted": scenario_id, "removed": removed}


@router.post("/scenarios/{scenario_id}/validate", response_model=ValidationResult, tags=["scenarios"])
def validate(scenario_id: str):
    sc = _get("scenarios", "Scenario", scenario_id)
    body = ScenarioIn(**{k: sc[k] for k in ScenarioIn.model_fields})
    v, status = _validated(body)
    if sc["status"] in ("draft", "validated", "ready", "completed", "failed"):
        sc["status"] = "ready" if v.valid else "draft"
    sc["validation"] = v.model_dump()
    get_repo().put("scenarios", sc)
    return v


# ----------------------------------------------------------------- simulations
@router.post("/simulations/run", status_code=202, tags=["simulations"])
def run_simulation(body: SimulationRunIn):
    sc = _get("scenarios", "Scenario", body.scenario_id)
    v = validate_scenario(ScenarioIn(**{k: sc[k] for k in ScenarioIn.model_fields}), twin.base_network())
    if not v.valid:
        raise APIError(422, "invalid_scenario", "The scenario failed validation and was not executed.", v.errors)
    if sc["status"] == "running":
        raise APIError(409, "conflict", "This scenario already has a running simulation.")
    seed = body.random_seed if body.random_seed is not None else sc["random_seed"]
    iv = body.interventions.model_dump() if body.interventions else None
    return simulations.launch(sc, body.strategy, seed, iv, body.weights.clean(), body.label)


@router.get("/simulations", tags=["simulations"])
def list_simulations(limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0), scenario_id: Optional[str] = None):
    return get_repo().list("simulations", ref=scenario_id, limit=limit, offset=offset)


@router.get("/simulations/{simulation_id}", tags=["simulations"])
def get_simulation(simulation_id: str):
    rec = _get("simulations", "Simulation", simulation_id)
    rec["progress"] = jobs.get_progress(simulation_id) if rec["status"] == "running" else None
    return rec


@router.get("/simulations/{simulation_id}/state", tags=["simulations"])
def simulation_state(simulation_id: str, hour: Optional[int] = Query(None, ge=0)):
    _get("simulations", "Simulation", simulation_id)
    data = get_repo().get("simulation_data", simulation_id)
    if not data:
        raise APIError(409, "not_ready", "This simulation has not completed yet.")
    v = twin.current_view(simulation_id, hour)
    return v | {"summary": twin.summary(v), "alerts": twin.alerts(v)}


def _series(data: dict[str, Any]) -> dict[str, Any]:
    seen, rows = set(), []
    for s in data["snapshots"]:
        if s["t"] in seen or s["t"] >= data["duration"]:
            continue
        seen.add(s["t"])
        hs = s["hospitals"]
        rows.append({
            "t": s["t"], "status": s["network_status"], "waiting": s["waiting"],
            "arrivals": sum(z["arrivals"] for z in s["zones"].values()), "unmet": sum(z["unmet"] for z in s["zones"].values()),
            "served": sum(z["served"] for z in s["zones"].values()),
            "occupied": sum(h["occupied"] for h in hs.values()), "beds": sum(h["beds_eff"] for h in hs.values()),
            "overloaded": sum(1 for h in hs.values() if h["overloaded"]), "short": sum(1 for h in hs.values() if h["shortage"]),
            "busy_ambulances": sum(1 for a in s["ambulances"].values() if a["status"] != "available"),
            "fleet": len(s["ambulances"]),
            "hospital_occ": {k: h["occ_ratio"] for k, h in hs.items()},
            "zone_arrivals": {k: z["arrivals"] for k, z in s["zones"].items()},
        })
    return {"duration": data["duration"], "rows": rows}


@router.get("/simulations/{simulation_id}/series", tags=["simulations"])
def simulation_series(simulation_id: str):
    _get("simulations", "Simulation", simulation_id)
    data = get_repo().get("simulation_data", simulation_id)
    if not data:
        raise APIError(409, "not_ready", "This simulation has not completed yet.")
    return _series(data)


@router.get("/simulations/{simulation_id}/playback", tags=["simulations"])
def simulation_playback(simulation_id: str):
    """Everything the twin needs to replay a run in the browser: one frame per simulated hour
    (the recorded snapshots, unchanged), the disruption windows, a feed of notable events,
    and hourly counts of patient and ambulance events."""
    meta = _get("simulations", "Simulation", simulation_id)
    data = get_repo().get("simulation_data", simulation_id)
    if not data:
        raise APIError(409, "not_ready", "This simulation has not completed yet.")
    frames, seen = [], set()
    for s in data["snapshots"]:
        if s["t"] in seen:
            continue
        seen.add(s["t"])
        frames.append({k: v for k, v in s.items() if k != "raw_level"})
    frames.sort(key=lambda f: f["t"])
    hourly: dict[int, dict[str, int]] = {}
    feed = []
    for e in data["event_log"]:
        h = int(e["t"])
        if e["type"].startswith(("patient_", "ambulance_")):
            c = hourly.setdefault(h, {})
            c[e["type"]] = c.get(e["type"], 0) + 1
        if e["type"] == "patient_unmet" or not e["type"].startswith(("patient_", "ambulance_")):
            feed.append({k: e.get(k) for k in ("t", "type", "entity", "detail")})
    events_cfg = (meta.get("scenario_config") or {}).get("disruption_events") or []
    return {
        "simulation_id": simulation_id, "scenario_name": meta.get("scenario_name"), "strategy": meta.get("strategy"),
        "seed": meta.get("random_seed"), "duration": data["duration"], "frames": frames, "feed": feed[:4000],
        "hourly": [{"t": h, **hourly[h]} for h in sorted(hourly)],
        "disruptions": [
            {"type": e.get("type"), "targets": e.get("targets", []), "start": w[0], "end": w[1], "severity": e.get("severity"),
             "demand_multiplier": e.get("demand_multiplier")}
            for e, w in zip(events_cfg, data.get("disruption_windows", []))
        ] if len(events_cfg) == len(data.get("disruption_windows", [])) else
           [{"type": "disruption", "targets": [], "start": w[0], "end": w[1]} for w in data.get("disruption_windows", [])],
        "metrics": meta.get("metrics"),
        # [ambulance, start h, end h, from, to, phase]; positions between are interpolated along a straight line.
        "ambulance_legs": data.get("ambulance_legs", []),
    }


@router.get("/simulations/{simulation_id}/events", tags=["simulations"])
def simulation_events(simulation_id: str, offset: int = Query(0, ge=0), limit: int = Query(200, ge=1, le=2000),
                      types: Optional[str] = Query(None, description="Comma-separated event types"),
                      entity: Optional[str] = None, system_only: bool = False):
    _get("simulations", "Simulation", simulation_id)
    data = get_repo().get("simulation_data", simulation_id)
    if not data:
        raise APIError(409, "not_ready", "This simulation has not completed yet.")
    evs = data["event_log"]
    if system_only:
        evs = [e for e in evs if not e["type"].startswith(("patient_", "ambulance_"))]
    if types:
        want = set(types.split(","))
        evs = [e for e in evs if e["type"] in want]
    if entity:
        evs = [e for e in evs if e["entity"] and entity in e["entity"].split(",")]
    from collections import Counter

    return {"total": len(evs), "offset": offset, "limit": limit, "items": evs[offset: offset + limit],
            "type_counts": dict(Counter(e["type"] for e in data["event_log"]))}


@router.get("/simulations/{simulation_id}/propagation", tags=["simulations"])
def simulation_propagation(simulation_id: str):
    _get("simulations", "Simulation", simulation_id)
    data = get_repo().get("simulation_data", simulation_id)
    if not data:
        raise APIError(409, "not_ready", "This simulation has not completed yet.")
    return {"records": data["propagation"], "plans": data.get("plans", [])}


@router.get("/simulations/{simulation_id}/stream", tags=["simulations"])
async def simulation_stream(simulation_id: str, request: Request):
    _get("simulations", "Simulation", simulation_id)
    return StreamingResponse(_sse(simulation_id, request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/simulations/{simulation_id}/reset", tags=["simulations"])
def reset_simulation(simulation_id: str):
    _get("simulations", "Simulation", simulation_id)
    rec = twin.twin_record()
    if rec.get("active_simulation_id") == simulation_id:
        twin.set_active(None)
    return {"status": "reset", "mode": "initial", "simulation_id": simulation_id}


@router.post("/simulations/{simulation_id}/activate", tags=["simulations"])
def activate_simulation(simulation_id: str):
    rec = _get("simulations", "Simulation", simulation_id)
    if rec["status"] != "completed":
        raise APIError(409, "not_ready", "Only completed simulations can be shown on the Digital Twin.")
    twin.set_active(simulation_id)
    return {"status": "active", "simulation_id": simulation_id}


# ----------------------------------------------------------------- jobs (SSE)
async def _sse(job_id: str, request: Request):
    last = None
    for _ in range(3000):
        if await request.is_disconnected():
            return
        p = jobs.get_progress(job_id)
        payload = {k: v for k, v in (p or {}).items() if k != "trail"}
        if p and p.get("trail"):
            payload["trail"] = p["trail"][-100:]
        if p is None:
            payload = {"status": "unknown"}
        msg = json.dumps(payload, default=str)
        if msg != last:
            yield f"data: {msg}\n\n"
            last = msg
        if p is None or p.get("status") in ("completed", "failed"):
            yield "event: end\ndata: {}\n\n"
            return
        await asyncio.sleep(0.4)


@router.get("/jobs/{job_id}", tags=["jobs"])
def job(job_id: str):
    p = jobs.get_progress(job_id)
    if p is None:
        raise not_found("Job", job_id)
    p.pop("trail", None)
    return p


@router.get("/jobs/{job_id}/stream", tags=["jobs"])
async def job_stream(job_id: str, request: Request):
    return StreamingResponse(_sse(job_id, request), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


# ----------------------------------------------------------------- exercises (Red Team / Blue Team)
@router.post("/exercises/red-team", status_code=202, tags=["exercises"])
def red_team(body: RedTeamIn):
    job_id = simulations.new_id("redteam")

    def work():
        sc = arena.red_team_generate(body.random_seed, progress_id=job_id)
        jobs.set_progress(job_id, scenario_id=sc["id"])

    jobs.submit(job_id, work, lambda e: None)
    return {"job_id": job_id, "status": "queued"}


@router.post("/exercises", status_code=202, tags=["exercises"])
def exercise_start(body: ArenaRunIn):
    sc = _get("scenarios", "Scenario", body.scenario_id)
    v = validate_scenario(ScenarioIn(**{k: sc[k] for k in ScenarioIn.model_fields}), twin.base_network())
    if not v.valid:
        raise APIError(422, "invalid_scenario", "The scenario failed validation.", v.errors)
    return arena.start_run(sc, body.random_seed if body.random_seed is not None else sc["random_seed"])


@router.get("/exercises", tags=["exercises"])
def exercises(limit: int = Query(30, ge=1, le=200), scenario_id: Optional[str] = None):
    return [_exercise_brief(r) for r in get_repo().list("arena_runs", ref=scenario_id, limit=limit)]


@router.get("/exercises/{run_id}", tags=["exercises"])
def exercise_detail(run_id: str):
    run = _get("arena_runs", "Exercise", run_id)
    repo = get_repo()
    out = dict(run)
    out["scenario"] = repo.get("scenarios", run["scenario_id"])
    if run.get("attack_simulation_id"):
        out["attack"] = repo.get("simulations", run["attack_simulation_id"])
        data = repo.get("simulation_data", run["attack_simulation_id"])
        out["attack_series"] = _series(data) if data else None
    if run.get("defended_simulation_id"):
        out["defended"] = repo.get("simulations", run["defended_simulation_id"])
        data = repo.get("simulation_data", run["defended_simulation_id"])
        out["defended_series"] = _series(data) if data else None
    out["progress"] = jobs.get_progress(run_id)
    if out["progress"]:
        out["progress"].pop("trail", None)
    return out


@router.post("/exercises/{run_id}/test-fixes", status_code=202, tags=["exercises"])
def exercise_test_fixes(run_id: str, body: FixChoiceIn | None = None):
    _get("arena_runs", "Exercise", run_id)
    try:
        return arena.execute_defence(run_id, body.fix_ids if body else None)
    except ValueError as exc:
        raise APIError(409, "conflict", str(exc)) from exc


# ----------------------------------------------------------------- optimisation
@router.post("/optimisation/run", tags=["optimisation"])
def optimisation_run(body: OptimisationRunIn):
    data = None
    if body.simulation_id:
        rec = _get("simulations", "Simulation", body.simulation_id)
        if rec["status"] != "completed":
            raise APIError(409, "not_ready", "Optimisation needs a completed simulation state.")
        data = get_repo().get("simulation_data", body.simulation_id)
    out = run_optimisation(twin.base_network(), data, simulation_id=body.simulation_id, hour=body.hour, strategies=list(dict.fromkeys(body.strategies)),
                           weights=body.weights.clean(), horizon=body.horizon_hours, require_full_coverage=body.require_full_coverage)
    return get_repo().put("optimisation_runs", out, ref=body.simulation_id)


@router.get("/optimisation", tags=["optimisation"])
def optimisation_list(limit: int = Query(20, ge=1, le=200)):
    return [{k: r.get(k) for k in ("id", "created_at", "source", "simulation_id", "snapshot_hour", "require_full_coverage")}
            | {"strategies": [x["strategy"] for x in r["results"]]} for r in get_repo().list("optimisation_runs", limit=limit)]


@router.get("/optimisation/{run_id}", tags=["optimisation"])
def optimisation_get(run_id: str):
    return _get("optimisation_runs", "Optimisation run", run_id)


# ----------------------------------------------------------------- experiments
@router.post("/experiments/run", status_code=202, tags=["experiments"])
def experiments_run(body: ExperimentRunIn):
    sc = _get("scenarios", "Scenario", body.scenario_id)
    v = validate_scenario(ScenarioIn(**{k: sc[k] for k in ScenarioIn.model_fields}), twin.base_network())
    if not v.valid:
        raise APIError(422, "invalid_scenario", "The scenario failed validation.", v.errors)
    weights = body.weights.clean()
    plan = None
    if body.include_ablation:
        for r in get_repo().list("arena_runs", ref=body.scenario_id, limit=50):
            if r.get("defence_plan"):
                plan = r["defence_plan"]
                break
        if plan is None:
            raise APIError(409, "no_blue_team_plan", "This comparison needs Blue Team fixes for the scenario. Run a Red / Blue exercise on it first.")
    exp_id = simulations.new_id("exp")
    conds = runner.conditions_for(list(dict.fromkeys(body.strategies)), plan, weights)
    exp = {
        "id": exp_id, "name": body.name, "scenario_id": body.scenario_id, "scenario_name": sc["name"],
        "selected_strategies": [c["key"] for c in conds], "conditions": conds, "trial_count": body.trial_count,
        "random_seeds": [body.random_seed + k for k in range(body.trial_count)], "simulation_duration": body.simulation_duration,
        "weights": weights, "hypotheses": body.hypotheses, "status": "running", "results": None, "trials": [],
        "progress": {"done": 0, "total": body.trial_count * len(conds)},
    }
    get_repo().put("experiments", exp, ref=body.scenario_id)

    def fail(err: str):
        e = get_repo().get("experiments", exp_id)
        e["status"], e["error"] = "failed", err
        get_repo().put("experiments", e, ref=body.scenario_id)

    jobs.submit(exp_id, lambda: runner.run_experiment(exp_id), fail)
    return exp


@router.get("/experiments", tags=["experiments"])
def experiments_list(limit: int = Query(50, ge=1, le=500)):
    return [{k: e.get(k) for k in ("id", "name", "scenario_id", "scenario_name", "selected_strategies", "trial_count", "random_seeds",
                                   "simulation_duration", "status", "created_at", "completed_at", "progress", "error")}
            for e in get_repo().list("experiments", limit=limit)]


@router.get("/experiments/{experiment_id}", tags=["experiments"])
def experiments_get(experiment_id: str):
    exp = _get("experiments", "Experiment", experiment_id)
    if exp["status"] == "running":
        p = jobs.get_progress(experiment_id)
        exp["live"] = p and {k: v for k, v in p.items() if k != "trail"}
    return exp


@router.get("/experiments/{experiment_id}/results", tags=["experiments"])
def experiments_results(experiment_id: str):
    exp = _get("experiments", "Experiment", experiment_id)
    if exp["status"] != "completed":
        raise APIError(409, "not_ready", f"Experiment is {exp['status']}.")
    return {"experiment_id": experiment_id, "results": exp["results"], "trials": exp["trials"]}


# ----------------------------------------------------------------- reports
@router.post("/reports", status_code=201, tags=["reports"])
def create_report(body: ReportCreateIn):
    if body.source_kind == "experiment":
        exp = _get("experiments", "Experiment", body.source_id)
        if exp["status"] != "completed":
            raise APIError(409, "not_ready", "Reports can only be generated from completed experiments.")
        rep = builder.build_experiment_report(exp)
    else:
        run = _get("arena_runs", "Exercise", body.source_id)
        if not run.get("attack_simulation_id"):
            raise APIError(409, "not_ready", "This exercise has not finished its emergency run yet.")
        rep = builder.build_arena_report(run)
    return get_repo().put("reports", rep, ref=body.source_id)


@router.get("/reports", tags=["reports"])
def reports_list(limit: int = Query(50, ge=1, le=500)):
    return [_report_brief(r) for r in get_repo().list("reports", limit=limit)]


@router.get("/reports/{report_id}", tags=["reports"])
def reports_get(report_id: str):
    return _get("reports", "Report", report_id)


@router.get("/reports/{report_id}/export", tags=["reports"])
def reports_export(report_id: str, format: str = Query("csv", pattern="^(csv|json)$")):
    rep = _get("reports", "Report", report_id)
    if format == "json":
        return PlainTextResponse(json.dumps(rep, indent=2, default=str), media_type="application/json",
                                 headers={"Content-Disposition": f'attachment; filename="{report_id}.json"'})
    if rep["kind"] == "experiment":
        csv_text = builder.experiment_csv(_get("experiments", "Experiment", rep["source_id"]))
    else:
        csv_text = builder.arena_csv(_get("arena_runs", "Exercise", rep["source_id"]))
    return PlainTextResponse(csv_text, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{report_id}-metrics.csv"'})


# ----------------------------------------------------------------- live weather alerts
@router.get("/weather", tags=["weather"])
def weather_alerts(refresh: bool = False):
    """Live weather alerts for Bengaluru with their 24/48/72-hour risk."""
    try:
        return weather.summary(twin.base_network()["hospitals"], force=refresh) | {"available": True}
    except weather.WeatherUnavailable as e:
        # A normal answer, not 503: the frontend treats 5xx as "server waking up" and retries.
        return {"available": False, "message": str(e), "alerts": []}


@router.post("/weather/alerts/{alert_id}/simulate", status_code=201, tags=["weather"])
def weather_simulate(alert_id: str):
    """Save a scenario that plays this alert in the simulator. The caller then starts it like any scenario."""
    try:
        data = weather.summary(twin.base_network()["hospitals"])
    except weather.WeatherUnavailable as e:
        raise APIError(503, "weather_unavailable", f"Live weather is not available right now: {e}")
    alert = next((a for a in data["alerts"] if a["id"] == alert_id), None)
    if not alert:
        raise APIError(404, "not_found", "This alert is no longer in the forecast. Refresh and try again.")
    net = twin.base_network()
    body = ScenarioIn(**weather.scenario_for(alert, [z["id"] for z in net["zones"]], [h["id"] for h in net["hospitals"]]))
    v, status = _validated(body)
    sc = Scenario(**body.model_dump(), id=simulations.new_id("scn"), status=status, validation=v, origin="weather_alert").model_dump(mode="json")
    return get_repo().put("scenarios", sc)



# ----------------------------------------------------------------- how likely each drill is


class EstimateIn(BaseModel):
    percent: float = Field(ge=0, le=100)
    period: str = Field(pattern="^(month|year|decade)$")
    note: str = Field(default="", max_length=200)


@router.get("/scenario-chances", tags=["weather"])
def scenario_chances():
    """Forecast chance for weather-driven drills, plus the user's own estimates for the others."""
    est = {e["id"]: {k: e[k] for k in ("percent", "period", "note", "updated_at") if k in e} for e in get_repo().list("estimates", limit=100)}
    try:
        fc = weather.scenario_chances() | {"available": True}
    except (weather.WeatherUnavailable, httpx.HTTPError, ValueError) as e:
        fc = {"available": False, "message": str(e), "items": {}}
    return {"forecast": fc, "estimates": est}


@router.put("/scenario-chances/{key}/estimate", tags=["weather"])
def scenario_estimate_put(key: str, body: EstimateIn):
    """Save the user's own planning estimate for a drill that has no forecast."""
    keys = {t["key"] for t in TEMPLATES}
    if key not in keys or key in weather.CHANCE_RULES:
        raise APIError(422, "invalid_key", "Estimates can only be set for drills without a live forecast.")
    return get_repo().put("estimates", {"id": key, **body.model_dump()})


@router.delete("/scenario-chances/{key}/estimate", status_code=204, tags=["weather"])
def scenario_estimate_delete(key: str):
    get_repo().delete("estimates", key)

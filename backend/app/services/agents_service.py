"""Running the agent graph against a stored simulation and persisting decisions."""
from __future__ import annotations

import threading
from typing import Any

from app.agents.graph import run_agents
from app.agents.llm import llm_available, narrate
from app.agents.specialists import AGENTS
from app.database.repository import get_repo, utcnow
from app.services import twin

_state_lock = threading.Lock()
_agent_state: dict[str, dict[str, Any]] = {a["id"]: {"state": "idle", "updated": None, "simulation_id": None} for a in AGENTS}


def set_state(agent_id: str, state: str, sim_id: str | None = None) -> None:
    with _state_lock:
        _agent_state[agent_id] = {"state": state, "updated": utcnow(), "simulation_id": sim_id}


def agent_states() -> dict[str, dict[str, Any]]:
    with _state_lock:
        return {k: dict(v) for k, v in _agent_state.items()}


def analyse(simulation_id: str, use_llm: bool = True) -> dict[str, Any]:
    repo = get_repo()
    meta = repo.get("simulations", simulation_id)
    data = repo.get("simulation_data", simulation_id)
    if not meta or not data:
        raise KeyError(simulation_id)
    for a in AGENTS:
        set_state(a["id"], "waiting", simulation_id)
    ctx = {"sim": data, "network": twin.base_network(), "simulation_id": simulation_id, "scenario_id": meta.get("scenario_id")}
    out = run_agents(ctx, on_state=lambda aid, st: set_state(aid, st, simulation_id))
    narrative = narrate(out["decisions"]) if use_llm else None
    for d in out["decisions"]:
        repo.put("agent_decisions", d, ref=simulation_id)
    run = {
        "simulation_id": simulation_id, "scenario_id": meta.get("scenario_id"), "orchestrator": out["orchestrator"],
        "trace": out["trace"], "decision_ids": [d["id"] for d in out["decisions"]], "decisions": out["decisions"],
        "llm": narrative if narrative else {"status": "disabled" if not llm_available() else "skipped", "text": None},
        "completed_at": utcnow(),
    }
    meta["agent_analysis"] = {k: run[k] for k in ("orchestrator", "trace", "decision_ids", "llm", "completed_at")}
    repo.put("simulations", meta, ref=meta.get("scenario_id"))
    return run


def defence_plan(decisions: list[dict[str, Any]]) -> dict[str, Any] | None:
    for d in decisions:
        if d["agent_id"] == "defence" and d["execution_status"] == "validated":
            return d["proposed_action"]["plan"]
    return None

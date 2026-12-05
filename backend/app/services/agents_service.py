"""Running the agent graph against a stored simulation and persisting decisions."""
from __future__ import annotations

from typing import Any

from app.agents.graph import run_agents
from app.agents.llm import llm_available, narrate
from app.database.repository import get_repo, utcnow
from app.services import twin

def analyse(simulation_id: str, use_llm: bool = True) -> dict[str, Any]:
    repo = get_repo()
    meta = repo.get("simulations", simulation_id)
    data = repo.get("simulation_data", simulation_id)
    if not meta or not data:
        raise KeyError(simulation_id)
    ctx = {"sim": data, "network": twin.base_network(), "simulation_id": simulation_id, "scenario_id": meta.get("scenario_id")}
    out = run_agents(ctx)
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

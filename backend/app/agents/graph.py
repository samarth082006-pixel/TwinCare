"""LangGraph orchestration of the seven agents.

    START -> population, hospital, supply, mobility   (parallel, each sees only its slice)
          -> red_team  (reads topology + specialist observations)
          -> defence   (reads specialist proposals; validates against bounds + OR-Tools)
          -> evaluator (recomputes metrics from raw records; checks claims)
          -> END

If LangGraph is unavailable the same nodes run sequentially in the same order.
"""
from __future__ import annotations

import operator
import time
from typing import Annotated, Any, Callable, TypedDict

from app.agents import specialists as sp

try:
    from langgraph.graph import END, START, StateGraph

    HAVE_LANGGRAPH = True
except Exception:  # pragma: no cover
    HAVE_LANGGRAPH = False


class AgentState(TypedDict, total=False):
    ctx: dict[str, Any]
    decisions: Annotated[list[dict[str, Any]], operator.add]
    trace: Annotated[list[dict[str, Any]], operator.add]


def _node(agent_id: str, fn: Callable[[dict[str, Any]], dict[str, Any]], on_state: Callable[[str, str], None] | None):
    def run(state: AgentState) -> dict[str, Any]:
        t0 = time.perf_counter()
        if on_state:
            on_state(agent_id, "analysing")
        ctx = dict(state["ctx"])
        ctx["decisions"] = list(state.get("decisions", []))
        try:
            d = fn(ctx)
            if on_state:
                on_state(agent_id, "completed" if d["execution_status"] != "failed" else "failed")
            return {"decisions": [d], "trace": [{"agent": agent_id, "ms": round((time.perf_counter() - t0) * 1000, 1), "status": "ok"}]}
        except Exception as exc:  # noqa: BLE001 - one agent failing must not crash the run
            if on_state:
                on_state(agent_id, "failed")
            d = sp.decision(agent_id, ctx, {"error": f"{type(exc).__name__}: {exc}"}, None, [], f"Agent failed: {exc}", "failed", [])
            return {"decisions": [d], "trace": [{"agent": agent_id, "ms": round((time.perf_counter() - t0) * 1000, 1), "status": "error"}]}

    return run


SPECIALISTS = {
    "population": sp.population_agent,
    "hospital": sp.hospital_agent,
    "supply": sp.supply_agent,
    "mobility": sp.mobility_agent,
}


def build_graph(on_state=None):
    g = StateGraph(AgentState)
    for aid, fn in SPECIALISTS.items():
        g.add_node(aid, _node(aid, fn, on_state))
        g.add_edge(START, aid)
    g.add_node("red_team", _node("red_team", sp.red_team_agent, on_state))
    g.add_node("defence", _node("defence", sp.defence_agent, on_state))
    g.add_node("evaluator", _node("evaluator", sp.evaluator_agent, on_state))
    g.add_edge(list(SPECIALISTS), "red_team")
    g.add_edge("red_team", "defence")
    g.add_edge("defence", "evaluator")
    g.add_edge("evaluator", END)
    return g.compile()


def run_agents(ctx: dict[str, Any], on_state=None) -> dict[str, Any]:
    if HAVE_LANGGRAPH:
        out = build_graph(on_state).invoke({"ctx": ctx, "decisions": [], "trace": []})
        engine = "langgraph"
    else:  # pragma: no cover
        state: dict[str, Any] = {"ctx": ctx, "decisions": [], "trace": []}
        for aid, fn in [*SPECIALISTS.items(), ("red_team", sp.red_team_agent), ("defence", sp.defence_agent), ("evaluator", sp.evaluator_agent)]:
            r = _node(aid, fn, on_state)(state)
            state["decisions"] += r["decisions"]
            state["trace"] += r["trace"]
        out, engine = state, "sequential"
    order = [a["id"] for a in sp.AGENTS]
    decisions = sorted(out["decisions"], key=lambda d: order.index(d["agent_id"]))
    return {"decisions": decisions, "trace": out["trace"], "orchestrator": engine}

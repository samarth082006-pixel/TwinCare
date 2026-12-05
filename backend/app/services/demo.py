"""A built-in demo mission.

When the database holds no finished runs (a fresh install, or a host whose disk was wiped on
restart), the server runs one Heatwave mission in the background: the emergency, the Red Team's
findings, and a test of every Blue Team fix. Every number comes from the normal engine; nothing
is precomputed or hardcoded. The emergency run is then shown on the Digital Twin.
"""
from __future__ import annotations

import logging
import threading
import time

from app.database.repository import get_repo
from app.schemas.scenario import ScenarioIn
from app.services import arena, twin
from app.simulation.scenarios import template, validate_scenario

log = logging.getLogger("twincare.demo")
DEMO_NAME = "Heatwave (demo mission)"
DEMO_SEED = 42


def needed() -> bool:
    repo = get_repo()
    if any(s.get("status") == "completed" for s in repo.list("simulations", limit=200)):
        return False
    return not any(sc.get("name") == DEMO_NAME for sc in repo.list("scenarios", limit=500))


def _wait(run_id: str, until: set[str], timeout: float = 900) -> dict:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        run = get_repo().get("arena_runs", run_id) or {}
        if run.get("status") in until | {"failed"}:
            return run
        time.sleep(1)
    raise TimeoutError(f"demo mission {run_id} did not finish")


def run() -> None:
    from app.api.routes import create_scenario  # local import: routes imports services

    t = template("heatwave")
    body = ScenarioIn(name=DEMO_NAME, description=t["description"] + " Started automatically so there is always a run to explore.",
                      category=t["category"], disruption_events=t["disruption_events"], simulation_duration=72, random_seed=DEMO_SEED)
    if not validate_scenario(body, twin.base_network()).valid:
        log.warning("demo scenario failed validation; skipped")
        return
    sc = create_scenario(body)
    run = arena.start_run(sc, DEMO_SEED)
    run = _wait(run["id"], {"awaiting_approval", "completed"})
    if run.get("status") == "awaiting_approval":
        arena.execute_defence(run["id"])
        run = _wait(run["id"], {"completed"})
    if run.get("attack_simulation_id") and not (twin.twin_record() or {}).get("active_simulation_id"):
        twin.set_active(run["attack_simulation_id"])
    log.info("demo mission %s finished with status %s", run["id"], run.get("status"))


def start_if_needed() -> None:
    if not needed():
        return

    def go():
        try:
            run()
        except Exception:  # noqa: BLE001 - the demo must never take the server down
            log.exception("demo mission failed")

    threading.Thread(target=go, name="demo-mission", daemon=True).start()


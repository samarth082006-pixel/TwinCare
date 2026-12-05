"""PRD section 21 end-to-end acceptance journey, through the HTTP API."""
import time

from fastapi.testclient import TestClient

from app.main import app


def wait(client, path, done=lambda d: d["status"] in ("completed", "failed", "awaiting_approval"), timeout=240):
    t0 = time.time()
    while time.time() - t0 < timeout:
        d = client.get(path).json()
        if done(d):
            return d
        time.sleep(0.3)
    raise AssertionError(f"timeout waiting for {path}")


def test_end_to_end_journey():
    with TestClient(app) as c:
        # 1. Initialise the network
        assert c.get("/api/health").json()["solver"] == "ok"
        net = c.get("/api/network?view=initial").json()
        assert len(net["hospitals"]) == 8 and len(net["zones"]) == 15 and len(net["ambulances"]) == 20 and len(net["depots"]) == 2

        # 2-4. Create and validate a compound emergency; invalid configs are rejected
        bad = c.post("/api/scenarios", json={"name": "Bad", "disruption_events": [{"type": "workforce_shortage", "targets": ["Z01"], "severity": 0.3}]}).json()
        assert bad["status"] == "draft" and not bad["validation"]["valid"]
        assert c.post("/api/simulations/run", json={"scenario_id": bad["id"]}).status_code == 422
        tpl = next(t for t in c.get("/api/scenarios/templates").json()["templates"] if t["key"] == "compound")
        sc = c.post("/api/scenarios", json={"name": "E2E compound", "disruption_events": tpl["disruption_events"], "simulation_duration": 48, "random_seed": 3}).json()
        assert sc["status"] == "validated"
        assert c.post(f"/api/scenarios/{sc['id']}/validate").json()["valid"]

        # 5-7. Launch, observe events, view affected facilities
        sim = c.post("/api/simulations/run", json={"scenario_id": sc["id"]}).json()
        sim = wait(c, f"/api/simulations/{sim['id']}")
        assert sim["status"] == "completed", sim.get("error")
        ev = c.get(f"/api/simulations/{sim['id']}/events?system_only=true").json()
        assert any(e["type"] == "disruption_start" for e in ev["items"])
        state = c.get("/api/network").json()
        assert state["view"]["simulation_id"] == sim["id"]
        assert c.get(f"/api/simulations/{sim['id']}/propagation").json()["records"]

        # 8-9. Agent analysis and intervention proposals
        an = c.post("/api/agents/analyse", json={"simulation_id": sim["id"], "use_llm": False}).json()
        ids = [d["agent_id"] for d in an["decisions"]]
        assert ids == ["population", "hospital", "supply", "mobility", "red_team", "defence", "evaluator"]
        defence = next(d for d in an["decisions"] if d["agent_id"] == "defence")
        assert defence["execution_status"] in ("validated", "rejected")
        evaluator = next(d for d in an["decisions"] if d["agent_id"] == "evaluator")
        assert all(ch["passed"] for ch in evaluator["observation"]["integrity_checks"])

        # 10. Optimisation (and infeasibility reporting)
        o = c.post("/api/optimisation/run", json={"simulation_id": sim["id"]}).json()
        assert {r["strategy"] for r in o["results"]} == {"baseline", "coordinated", "equity"}
        assert all(r["constraints_ok"] for r in o["results"])

        # 11-12. Compare strategies with paired trials, metrics by the evaluator
        exp = c.post("/api/experiments/run", json={"name": "E2E experiment", "scenario_id": sc["id"], "trial_count": 2,
                                                   "simulation_duration": 24, "include_ablation": True}).json()
        exp = wait(c, f"/api/experiments/{exp['id']}")
        assert exp["status"] == "completed", exp.get("error")
        assert set(exp["results"]["statistics"]) == {"baseline", "coordinated", "equity", "agents_only", "full_system"}
        seeds = {t["seed"] for t in exp["trials"] if t["trial"] == 1}
        assert len(seeds) == 1  # paired

        # 13-14. Generate a report, then reopen it (persistence)
        rep = c.post("/api/reports", json={"source_kind": "experiment", "source_id": exp["id"]}).json()
        assert len(rep["sections"]) == 15
        csv_text = c.get(f"/api/reports/{rep['id']}/export?format=csv").text
        assert csv_text.startswith("experiment_id,trial,seed")

    with TestClient(app) as c2:  # "refresh": new client, same database
        again = c2.get(f"/api/reports/{rep['id']}").json()
        assert again["id"] == rep["id"] and again["source_id"] == exp["id"]


def test_adversarial_arena_flow():
    with TestClient(app) as c:
        job = c.post("/api/arena/red-team", json={"random_seed": 5}).json()
        p = wait(c, f"/api/jobs/{job['job_id']}", done=lambda d: d["status"] in ("completed", "failed"))
        assert p["status"] == "completed", p
        sc = c.get(f"/api/scenarios/{p['scenario_id']}").json()
        assert sc["origin"] == "red_team" and sc["validation"]["valid"]
        rat = sc["red_team_rationale"]
        assert len(rat["candidates"]) >= 5 and rat["isolated_components"]
        run = c.post("/api/arena/runs", json={"scenario_id": sc["id"]}).json()
        run = wait(c, f"/api/arena/runs/{run['id']}")
        assert run["status"] == "awaiting_approval", run.get("error")
        c.post(f"/api/arena/runs/{run['id']}/execute")
        run = wait(c, f"/api/arena/runs/{run['id']}", done=lambda d: d["status"] in ("completed", "failed"))
        assert run["status"] == "completed", run.get("error")
        assert run["comparison"] and run["defended_simulation_id"]
        rep = c.post("/api/reports", json={"source_kind": "arena", "source_id": run["id"]}).json()
        assert rep["kind"] == "arena"


def test_error_format():
    with TestClient(app) as c:
        r = c.get("/api/scenarios/nope")
        assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
        r = c.post("/api/scenarios", json={"name": "x"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"

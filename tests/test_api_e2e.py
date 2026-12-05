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

        # 8-9. Red Team findings and Blue Team fixes on the same scenario
        ex = c.post("/api/exercises", json={"scenario_id": sc["id"]}).json()
        ex = wait(c, f"/api/exercises/{ex['id']}")
        assert ex["status"] in ("awaiting_approval", "failed", "completed"), ex.get("error")
        assert ex["problems"], "a compound emergency must produce Red Team findings"

        # The agents behind it are still checked by the evaluator
        from app.services import agents_service
        an = agents_service.analyse(sim["id"], use_llm=False)
        ids = [d["agent_id"] for d in an["decisions"]]
        assert ids == ["population", "hospital", "supply", "mobility", "red_team", "defence", "evaluator"]
        evaluator = next(d for d in an["decisions"] if d["agent_id"] == "evaluator")
        assert all(ch["passed"] for ch in evaluator["observation"]["integrity_checks"])
        assert c.get("/api/agents").status_code == 404  # Agent Command Centre removed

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


def test_red_blue_exercise_flow():
    with TestClient(app) as c:
        job = c.post("/api/exercises/red-team", json={"random_seed": 5}).json()
        p = wait(c, f"/api/jobs/{job['job_id']}", done=lambda d: d["status"] in ("completed", "failed"))
        assert p["status"] == "completed", p
        sc = c.get(f"/api/scenarios/{p['scenario_id']}").json()
        assert sc["origin"] == "red_team" and sc["validation"]["valid"]
        rat = sc["red_team_rationale"]
        assert len(rat["candidates"]) >= 5 and rat["isolated_components"]
        ex = c.post("/api/exercises", json={"scenario_id": sc["id"]}).json()
        ex = wait(c, f"/api/exercises/{ex['id']}")
        assert ex["status"] == "awaiting_approval", ex.get("error")

        # Red Team: ranked problems with evidence and a measured value
        problems = ex["problems"]
        assert problems and all(pr["evidence"] and pr["before"] is not None for pr in problems)
        order = {"critical": 0, "serious": 1, "warning": 2}
        assert [order[pr["severity"]] for pr in problems] == sorted(order[pr["severity"]] for pr in problems)

        # Blue Team: fixes linked to problems, all within limits
        fixes = [f for f in ex["fixes"] if f["within_limits"]]
        assert fixes and all(set(f["addresses"]) <= {pr["id"] for pr in problems} for f in fixes)

        assert c.post(f"/api/exercises/{ex['id']}/test-fixes", json={"fix_ids": ["F999"]}).status_code == 409
        assert c.post(f"/api/exercises/{ex['id']}/test-fixes", json={"fix_ids": []}).status_code == 409
        chosen = [fixes[0]["id"]]
        assert c.post(f"/api/exercises/{ex['id']}/test-fixes", json={"fix_ids": chosen}).status_code == 202
        assert c.post(f"/api/exercises/{ex['id']}/test-fixes", json={"fix_ids": chosen}).status_code == 409  # already running
        ex = wait(c, f"/api/exercises/{ex['id']}", done=lambda d: d["status"] in ("completed", "failed"))
        assert ex["status"] == "completed", ex.get("error")
        assert ex["chosen_fixes"] == chosen and ex["comparison"] and ex["defended_simulation_id"]
        assert all(pr["outcome"] in ("solved", "reduced", "unchanged", "worse", "external") and pr["after"] is not None for pr in ex["problems"])

        # Only the chosen fix was applied
        applied = ex["applied_plan"]
        n_applied = (applied["strategy"] != "baseline") + len(applied["surge_beds"]) + len(applied["staff_redeployment"])             + len(applied["ambulance_prepositioning"]) + bool(applied.get("cross_depot_coverage")) + bool(applied.get("supply_rebalancing"))
        assert n_applied == 1

        listed = c.get("/api/exercises").json()
        assert listed[0]["id"] == ex["id"] and listed[0]["problems"] == len(problems)
        assert c.get("/api/overview").json()["latest_exercise"]["id"] == ex["id"]
        rep = c.post("/api/reports", json={"source_kind": "exercise", "source_id": ex["id"]}).json()
        assert rep["kind"] == "arena" and len(rep["sections"]) == 15
        assert c.get(f"/api/reports/{rep['id']}/export?format=csv").text.startswith("exercise_id,metric")

        # Deleting the scenario with include_runs removes everything made from it
        sims = [ex["attack_simulation_id"], ex["defended_simulation_id"]]
        out = c.delete(f"/api/scenarios/{sc['id']}?include_runs=true").json()
        assert out["removed"]["simulations"] == 2 and out["removed"]["arena_runs"] == 1 and out["removed"]["reports"] == 1
        assert c.get(f"/api/exercises/{ex['id']}").status_code == 404
        assert all(c.get(f"/api/simulations/{s}").status_code == 404 for s in sims)
        assert c.get(f"/api/reports/{rep['id']}").status_code == 404
        assert c.get("/api/overview").json()["view"]["simulation_id"] not in sims


def test_error_format():
    with TestClient(app) as c:
        r = c.get("/api/scenarios/nope")
        assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
        r = c.post("/api/scenarios", json={"name": "x"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_demo_mission_runs_once_from_the_engine():
    from app.services import demo
    from app.database.repository import get_repo
    with TestClient(app):
        repo = get_repo()
        had_runs = any(x.get("status") == "completed" for x in repo.list("simulations", limit=200))
        assert demo.needed() is (not had_runs)
        demo.run()
        sc = next(x for x in repo.list("scenarios", limit=500) if x["name"] == demo.DEMO_NAME)
        run = repo.list("arena_runs", ref=sc["id"], limit=5)[0]
        assert run["status"] == "completed" and run["defended_simulation_id"]
        assert repo.get("simulations", run["attack_simulation_id"])["status"] == "completed"
        assert demo.needed() is False  # a second start does not run it again

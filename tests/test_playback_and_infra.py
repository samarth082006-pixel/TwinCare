"""Playback data for the browser simulator, the open-source LLM provider path and the PostgreSQL store."""
import time

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.simulation.network import default_network
from app.simulation.engine import run_simulation
from app.simulation.scenarios import template


def _run(c, name="Playback heatwave", hours=24, seed=5):
    t = template("heatwave")
    sc = c.post("/api/scenarios", json={"name": name, "disruption_events": t["disruption_events"], "simulation_duration": hours, "random_seed": seed}).json()
    sim = c.post("/api/simulations/run", json={"scenario_id": sc["id"], "random_seed": seed}).json()
    t0 = time.time()
    while time.time() - t0 < 180:
        d = c.get(f"/api/simulations/{sim['id']}").json()
        if d["status"] != "running":
            return d
        time.sleep(0.3)
    raise AssertionError("simulation did not finish")


def test_playback_frames_feed_and_legs():
    with TestClient(app) as c:
        sim = _run(c)
        assert sim["status"] == "completed"
        pb = c.get(f"/api/simulations/{sim['id']}/playback").json()
        # one frame per simulated hour, 0..duration, in order
        assert [f["t"] for f in pb["frames"]] == list(range(0, 25))
        f = pb["frames"][10]
        assert set(f["hospitals"]) == {f"H0{i}" for i in range(1, 9)} and len(f["ambulances"]) == 20
        # the feed carries system events and unmet demand, never routine patient traffic
        assert any(e["type"] == "disruption_start" for e in pb["feed"])
        assert all(e["type"] == "patient_unmet" or not e["type"].startswith(("patient_", "ambulance_")) for e in pb["feed"])
        assert pb["disruptions"] and pb["disruptions"][0]["start"] == 6.0
        # hourly counts add up to the logged arrivals
        assert sum(h.get("patient_arrival", 0) for h in pb["hourly"]) == sim["metrics"]["demand_total"]
        # every leg is a well-formed movement between known nodes
        ids = {e["id"] for e in default_network()["hospitals"] + default_network()["zones"]}
        assert pb["ambulance_legs"]
        for amb, t0, t1, frm, to, phase in pb["ambulance_legs"]:
            assert amb.startswith("A") and t0 <= t1 and frm in ids and to in ids and phase in ("dispatched", "transporting", "returning")
        assert c.get("/api/simulations/sim_missing/playback").status_code == 404


def test_leg_log_does_not_change_results():
    net = default_network()
    sc = {"simulation_duration": 24, "disruption_events": template("heatwave")["disruption_events"]}
    a = run_simulation(net, sc, "coordinated", 11)
    b = run_simulation(net, sc, "coordinated", 11)
    assert a["ambulance_legs"] == b["ambulance_legs"]
    assert [p["status"] for p in a["patients"]] == [p["status"] for p in b["patients"]]


def test_openai_compatible_provider(monkeypatch):
    import app.agents.llm as llm
    from app.core import config

    object.__setattr__(config.settings, "llm_enabled", True)
    object.__setattr__(config.settings, "llm_provider", "openai_compatible")
    object.__setattr__(config.settings, "llm_base_url", "http://llm.local/v1")
    object.__setattr__(config.settings, "llm_model_override", "llama3.1:8b")
    sent = {}

    class R:
        def raise_for_status(self):
            pass

        def json(self):
            return {"model": "llama3.1:8b", "choices": [{"message": {"content": "The Defence plan pre-positions two ambulances."}}]}

    def fake_post(url, headers, json, timeout):
        sent.update(url=url, body=json)
        return R()

    monkeypatch.setattr(llm.httpx, "post", fake_post)
    try:
        assert llm.llm_provider() == "openai_compatible"
        out = llm.narrate([{"agent_id": "defence", "proposed_action": {"x": 1}, "explanation": "e", "execution_status": "validated"}])
        assert out["status"] == "ok" and out["provider"] == "openai_compatible" and "ambulances" in out["text"]
        assert sent["url"] == "http://llm.local/v1/chat/completions" and sent["body"]["model"] == "llama3.1:8b"
        # only the four whitelisted fields leave the server
        assert '"agent_id"' in sent["body"]["messages"][1]["content"] and "patients" not in sent["body"]["messages"][1]["content"]

        def boom(*a, **k):
            raise RuntimeError("down")

        monkeypatch.setattr(llm.httpx, "post", boom)
        assert llm.narrate([])["status"] == "error"  # failure never raises
    finally:
        object.__setattr__(config.settings, "llm_enabled", False)
        object.__setattr__(config.settings, "llm_provider", "auto")
        object.__setattr__(config.settings, "llm_base_url", None)
        object.__setattr__(config.settings, "llm_model_override", None)


def test_postgres_repository(tmp_path):
    pgserver = pytest.importorskip("pgserver")
    from app.database.repository import PostgresRepository

    srv = pgserver.get_server(str(tmp_path / "pg"), cleanup_mode="stop")
    try:
        r = PostgresRepository(srv.get_uri())
        r.put("scenarios", {"id": "s1", "status": "draft", "name": "a"})
        r.put("scenarios", {"id": "s2", "status": "validated"}, ref="x")
        r.put("scenarios", {"id": "s1", "status": "validated", "name": "b"})
        assert r.get("scenarios", "s1")["name"] == "b" and r.count("scenarios") == 2
        assert [d["id"] for d in r.list("scenarios", ref="x")] == ["s2"]
        r._conn.close()  # a dropped connection is re-established
        assert r.ping()
        r.delete("scenarios", "s2")
        assert r.count("scenarios") == 1
    finally:
        srv.cleanup()

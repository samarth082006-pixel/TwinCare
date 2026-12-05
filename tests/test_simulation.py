"""Simulation engine: determinism, conservation, cascades."""
from app.experiments.metrics import compute_metrics
from app.simulation.engine import generate_demand, run_simulation
from app.simulation.network import default_network
from app.simulation.scenarios import template

NET = default_network(2026)


def _sc(key, hours=48):
    return {"simulation_duration": hours, "disruption_events": template(key)["disruption_events"]}


def test_same_seed_is_reproducible():
    a = run_simulation(NET, _sc("compound"), "coordinated", seed=11, keep_events=False)
    b = run_simulation(NET, _sc("compound"), "coordinated", seed=11, keep_events=False)
    assert a["patients"] == b["patients"]
    assert compute_metrics(a) == compute_metrics(b)


def test_different_seed_differs():
    a = run_simulation(NET, _sc("heatwave"), "baseline", seed=1, keep_events=False)
    b = run_simulation(NET, _sc("heatwave"), "baseline", seed=2, keep_events=False)
    assert a["patients"] != b["patients"]


def test_demand_is_identical_across_strategies():
    """Common random numbers: strategy must not change the synthetic demand."""
    runs = [run_simulation(NET, _sc("compound"), s, seed=5, keep_events=False) for s in ("baseline", "coordinated", "equity")]
    keys = [[(p["id"], p["zone"], p["urgency"], p["arrival"]) for p in r["patients"]] for r in runs]
    assert keys[0] == keys[1] == keys[2]


def test_demand_conservation_and_inventory_invariants():
    r = run_simulation(NET, _sc("blackout", 72), "baseline", seed=3)
    m = compute_metrics(r)
    assert m["admitted"] + m["unmet_demand"] + m["demand_censored"] == m["demand_total"]
    for s in r["snapshots"]:
        for h in s["hospitals"].values():
            assert all(v >= -1e-6 for v in h["inventory"].values())
            assert 0 <= h["icu_occ"] <= h["icu_cap"] or h["icu_cap"] == 0


def test_no_admission_above_effective_capacity():
    r = run_simulation(NET, _sc("infrastructure", 72), "baseline", seed=4)
    snaps = [s for s in r["snapshots"] if s["t"] < 72]
    for prev, cur in zip(snaps, snaps[1:]):
        for hid, h in cur["hospitals"].items():
            p = prev["hospitals"][hid]
            if h["occupied"] > h["beds_eff"] and p["occupied"] >= p["beds_eff"]:
                assert h["occupied"] <= p["occupied"]


def test_supply_disruption_cascade_emerges():
    r = run_simulation(NET, _sc("supply", 72), "baseline", seed=42)
    mech = {p["mechanism"] for p in r["propagation"]}
    assert "disruption" in mech and "under_delivery" in mech and "supply_shortage" in mech
    depot_links = [p for p in r["propagation"] if p["mechanism"] == "supply_shortage" and p["from"] == "D01"]
    assert depot_links and all(p["depth"] >= 1 for p in depot_links)


def test_normal_operations_has_no_unmet_demand():
    m = compute_metrics(run_simulation(NET, _sc("normal"), "baseline", seed=42, keep_events=False))
    assert m["unmet_demand"] == 0


def test_heatwave_increases_demand():
    calm = generate_demand(NET, [], 48, 9)
    hot = generate_demand(NET, template("heatwave")["disruption_events"], 48, 9)
    assert len(hot) > len(calm) * 1.2

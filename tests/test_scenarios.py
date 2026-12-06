from app.schemas.scenario import DisruptionEvent, ScenarioIn
from app.simulation.network import default_network
from app.simulation.scenarios import TEMPLATES, validate_scenario

NET = default_network(2026)


def test_templates_are_valid():
    for t in TEMPLATES:
        v = validate_scenario(ScenarioIn(name=t["name"], disruption_events=t["disruption_events"]), NET)
        assert v.valid, (t["key"], v.errors)


def test_wrong_target_kind_rejected():
    v = validate_scenario(ScenarioIn(name="bad", disruption_events=[DisruptionEvent(type="workforce_shortage", targets=["Z01"], severity=0.3)]), NET)
    assert not v.valid and "not valid hospitals" in v.errors[0]


def test_overlapping_contradiction_rejected():
    ev = dict(type="supply_disruption", targets=["D01"], severity=0.5, start_hour=0, duration_hours=20)
    v = validate_scenario(ScenarioIn(name="dup", disruption_events=[DisruptionEvent(**ev), DisruptionEvent(**(ev | {"start_hour": 10}))]), NET)
    assert not v.valid and "overlapping" in v.errors[0]


def test_multiplier_required_for_surge_and_start_after_end_rejected():
    v = validate_scenario(ScenarioIn(name="late", simulation_duration=24, disruption_events=[DisruptionEvent(type="demand_surge", targets=["Z01"], start_hour=30)]), NET)
    assert not v.valid and len(v.errors) == 2


def test_all_hospitals_offline_rejected():
    hs = [h["id"] for h in NET["hospitals"]]
    v = validate_scenario(ScenarioIn(name="dark", disruption_events=[DisruptionEvent(type="infrastructure_disruption", targets=hs, severity=1.0)]), NET)
    assert not v.valid


def test_major_accident_adds_exact_casualties_same_for_every_strategy():
    from app.simulation.engine import generate_demand
    from app.simulation.network import build_network
    from app.simulation.scenarios import template

    net = build_network()
    tpl = template("accident")
    base = generate_demand(net, [], 72, 7)
    with_acc = generate_demand(net, tpl["disruption_events"], 72, 7)
    acc = tpl["disruption_events"][0]
    extra = [p for p in with_acc if p.zone == "Z08" and acc["start_hour"] <= p.arrival < acc["start_hour"] + acc["duration_hours"]]
    before = [p for p in base if p.zone == "Z08" and acc["start_hour"] <= p.arrival < acc["start_hour"] + acc["duration_hours"]]
    assert len(with_acc) - len(base) == 40
    assert len(extra) - len(before) == 40
    assert generate_demand(net, tpl["disruption_events"], 72, 7) == with_acc  # deterministic
    crit = sum(1 for p in extra if p.urgency == 1) - sum(1 for p in before if p.urgency == 1)
    assert 5 <= crit <= 25  # about 35% of 40
    assert sum(1 for p in extra if p.urgency == 3) == sum(1 for p in before if p.urgency == 3)  # casualties are class 1 or 2 only


def test_major_accident_validation():
    from app.schemas.scenario import DisruptionEvent, ScenarioIn
    from app.simulation.network import build_network
    from app.simulation.scenarios import template, validate_scenario

    net = build_network()
    ok = ScenarioIn(name="Accident", disruption_events=template("accident")["disruption_events"])
    assert validate_scenario(ok, net).valid
    no_count = ScenarioIn(name="Accident", disruption_events=[DisruptionEvent(type="mass_casualty", targets=["Z08"], start_hour=5, duration_hours=2, severity=0.3)])
    assert not validate_scenario(no_count, net).valid
    two_zones = ScenarioIn(name="Accident", disruption_events=[DisruptionEvent(type="mass_casualty", targets=["Z08", "Z09"], start_hour=5, duration_hours=2, severity=0.3, casualties=30)])
    assert not validate_scenario(two_zones, net).valid
    wrong_type = ScenarioIn(name="Surge", disruption_events=[DisruptionEvent(type="demand_surge", targets=["Z08"], demand_multiplier=2, casualties=30)])
    assert not validate_scenario(wrong_type, net).valid


def test_major_accident_runs_and_logs():
    from app.simulation.engine import run_simulation
    from app.simulation.network import build_network
    from app.simulation.scenarios import template

    tpl = template("accident")
    r = run_simulation(build_network(), {"name": "Accident", "disruption_events": tpl["disruption_events"], "simulation_duration": 36}, "coordinated", 3)
    starts = [e for e in r["event_log"] if e["type"] == "disruption_start"]
    assert any("Major accident (40 injured, 35% critical)" in e["detail"] for e in starts)

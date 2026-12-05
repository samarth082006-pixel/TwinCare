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

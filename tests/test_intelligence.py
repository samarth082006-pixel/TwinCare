"""Live-intelligence layer: parsing, geography, risk, failure handling and the approval workflow.

No test touches the network: providers are fed recorded-shape payloads or replaced by fakes.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.intelligence import engine, http, providers, risk
from app.intelligence.geo import distance_to_polygon_km, exposure_class, haversine_km, point_in_polygon
from app.intelligence.models import Threat, iso, parse_time
from app.main import app
from app.services import twin

client = TestClient(app)
NOW = datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)


# ---------------------------------------------------------------- geography
def test_haversine_known_distance():
    # Bengaluru (12.9716, 77.5946) to Chennai (13.0827, 80.2707) is about 290 km great-circle.
    d = haversine_km(12.9716, 77.5946, 13.0827, 80.2707)
    assert 288 < d < 292
    assert haversine_km(13, 77, 13, 77) == 0


def test_polygon_inside_and_distance():
    ring = [[77.5, 12.9], [77.6, 12.9], [77.6, 13.0], [77.5, 13.0], [77.5, 12.9]]
    assert point_in_polygon(12.95, 77.55, ring)
    assert distance_to_polygon_km(12.95, 77.55, ring) == 0
    d = distance_to_polygon_km(12.95, 77.7, ring)  # 0.1 deg east of the east edge
    assert 10.5 < d < 11.2
    assert exposure_class(0, 0) == "inside" and exposure_class(5, 0) == "near" and exposure_class(50, 0) == "outside"


def test_rejects_out_of_range_coordinates():
    with pytest.raises(ValueError):
        Threat(id="x", category="disaster", subtype="earthquake", title="t", nature="observed",
               geometry={"type": "Point", "coordinates": [200, 13]}, detected_at=iso(NOW))


def test_time_parsing_handles_zones_and_epoch_ms():
    assert parse_time("2026-12-06T05:30:00+05:30") == datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc)
    assert parse_time("2026-12-06T00:00") == NOW  # naive = UTC
    assert parse_time(int(NOW.timestamp() * 1000)) == NOW
    assert parse_time("not a date") is None


# ---------------------------------------------------------------- weather
def _om_payload(zones, feels_peak=41.0, rain=0.0):
    times = [(NOW + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(-48, 96)]
    def series(v):
        return [v(h) for h in range(-48, 96)]
    one = {"hourly": {"time": times, "temperature_2m": series(lambda h: 30.0), "apparent_temperature": series(lambda h: feels_peak if 10 <= h <= 16 else 30.0),
                      "relative_humidity_2m": series(lambda h: 50), "precipitation": series(lambda h: rain if 20 <= h <= 23 else 0.0),
                      "wind_speed_10m": series(lambda h: 10), "wind_gusts_10m": series(lambda h: 20), "wind_direction_10m": series(lambda h: 90)},
           "current": {"time": times[48], "temperature_2m": 30}}
    return [one for _ in zones]


def test_weather_forecast_becomes_labelled_threat_windows():
    zones = twin.base_network()["zones"]
    points = providers.parse_open_meteo(_om_payload(zones, feels_peak=41.0, rain=30.0), zones)
    src = providers.Source(provider="weather", name="test")
    threats, summary = providers.weather_threats(points, lambda p: [p["zone_id"]], src, NOW, single_point=False)
    heat = [t for t in threats if t.subtype == "heat"]
    assert len(heat) == 1 and heat[0].severity == "high"  # 41 °C feels-like: >= 40 high, < 43 severe
    assert heat[0].nature == "forecast" and "not an official warning" in heat[0].disclaimer
    assert parse_time(heat[0].starts_at) == NOW + timedelta(hours=10)
    rain = [t for t in threats if t.subtype == "intense_rain"]
    assert rain and rain[0].severity == "moderate"  # 30 mm/h: >= 20 moderate, < 35 high
    heavy = [t for t in threats if t.subtype == "heavy_rain"]
    assert heavy and heavy[0].magnitude["value"] == 120.0 and heavy[0].severity == "high"  # 4 h x 30 mm in 24 h
    assert summary["horizons"]["24"]["max_feels"] == 41.0
    assert not [t for t in threats if t.subtype == "strong_wind"]  # 20 km/h gusts are calm


def test_quiet_weather_produces_no_threats():
    zones = twin.base_network()["zones"]
    points = providers.parse_open_meteo(_om_payload(zones, feels_peak=28.0), zones)
    threats, _ = providers.weather_threats(points, lambda p: [p["zone_id"]], providers.Source(provider="w", name="t"), NOW, False)
    assert threats == []


def test_open_meteo_location_mismatch_is_an_error():
    zones = twin.base_network()["zones"]
    with pytest.raises(http.ProviderError):
        providers.parse_open_meteo(_om_payload(zones)[:3], zones)


def test_met_norway_fallback_spreads_six_hour_rain():
    p = {"properties": {"timeseries": [
        {"time": "2026-12-06T00:00:00Z", "data": {"instant": {"details": {"air_temperature": 30, "relative_humidity": 60, "wind_speed": 5}},
                                                  "next_1_hours": {"details": {"precipitation_amount": 2}}, "next_6_hours": {"details": {"precipitation_amount": 6}}}},
        {"time": "2026-12-06T01:00:00Z", "data": {"instant": {"details": {"air_temperature": 31, "relative_humidity": 60, "wind_speed": 5}},
                                                  "next_6_hours": {"details": {"precipitation_amount": 12}}}},
        {"time": "2026-12-06T07:00:00Z", "data": {"instant": {"details": {"air_temperature": 25, "relative_humidity": 60, "wind_speed": 5}}}},
    ]}}
    rows = providers.parse_met_norway(p)
    assert rows[0]["precip"] == 2 and rows[0]["wind"] == 18.0
    assert len(rows) == 1 + 6 + 1 and rows[1]["precip"] == 2.0 and rows[6]["precip"] == 2.0  # 12 mm over 6 h


# ---------------------------------------------------------------- disasters
def test_usgs_parse_and_attenuation():
    centroid = (12.97, 77.6)
    p = {"features": [{"id": "us1", "properties": {"mag": 6.0, "place": "near the city", "time": int(NOW.timestamp() * 1000), "updated": int(NOW.timestamp() * 1000),
                                                     "status": "reviewed", "url": "https://example.org"}, "geometry": {"coordinates": [77.7, 12.97, 10]}},
                      {"id": "us2", "properties": {"mag": None}, "geometry": {"coordinates": [0, 0, 0]}}]}
    out = providers.UsgsProvider().parse(p, centroid, NOW)
    assert len(out) == 1  # magnitude missing -> skipped, not guessed
    t = out[0]
    assert t.footprint == "point" and t.impact_radius_km == providers.quake_reach_km(6.0)
    assert t.details["mmi_at_network"] == providers.mmi_estimate(6.0, haversine_km(12.97, 77.6, 12.97, 77.7))
    assert t.severity in ("high", "severe") and t.confidence == "high"
    assert providers.mmi_estimate(6.0, 1000) < 3


def test_gdacs_point_events_carry_assumed_reach_and_polygon_when_available():
    feat = lambda et, eid, lon, lat: {"geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {
        "eventtype": et, "eventid": eid, "name": f"{et} event", "alertlevel": "Orange", "fromdate": "2026-12-05T00:00:00", "todate": "2026-12-07T00:00:00",
        "iscurrent": "true", "datemodified": "2026-12-05T10:00:00", "severitydata": {"severity": 5.5, "severitytext": "x", "severityunit": "M"}, "url": {}}}
    p = {"features": [feat("FL", 1, 77.62, 12.96), feat("TC", 2, 80.0, 13.0), feat("WF", 3, -3.0, 9.0)]}
    ring = [[77.55, 12.9], [77.7, 12.9], [77.7, 13.0], [77.55, 13.0], [77.55, 12.9]]
    out = providers.GdacsProvider().parse(p, (12.97, 77.6), NOW, {"FL:1": ring})
    by = {t.subtype: t for t in out}
    assert set(by) == {"flood", "cyclone"}  # the Côte d'Ivoire fire is beyond 2,500 km
    assert by["flood"].footprint == "polygon" and by["flood"].impact_radius_km is None
    assert by["cyclone"].footprint == "point" and by["cyclone"].impact_radius_km == 300.0 and by["cyclone"].severity == "high"


def test_duplicate_events_from_two_providers_merge():
    a = {"id": "usgs:1", "subtype": "earthquake", "severity": "moderate", "footprint": "point", "starts_at": iso(NOW),
         "geometry": {"type": "Point", "coordinates": [77.6, 12.97]}, "sources": [{"provider": "usgs", "name": "USGS"}], "details": {}}
    b = dict(a, id="gdacs:EQ:9", severity="high", geometry={"type": "Point", "coordinates": [77.65, 12.99]}, sources=[{"provider": "gdacs", "name": "GDACS"}])
    c = dict(a, id="usgs:2", geometry={"type": "Point", "coordinates": [80.2, 13.08]})
    out = engine.dedupe([a, b, c])
    assert len(out) == 2
    merged = next(t for t in out if t.get("merged_ids"))
    assert {s["provider"] for s in merged["sources"]} == {"usgs", "gdacs"} and merged["severity"] == "high"


# ---------------------------------------------------------------- risk
def _threat(**kw):
    base = dict(id="t1", category="environmental", subtype="heat", title="Heat", nature="forecast",
                geometry={"type": "Zones", "zone_ids": ["Z01", "Z06"]}, footprint="zones", detected_at=iso(NOW),
                starts_at=iso(NOW + timedelta(hours=2)), ends_at=iso(NOW + timedelta(hours=8)), severity="high",
                magnitude={"value": 41.0}, confidence="high")
    base.update(kw)
    return Threat(**base).model_dump(mode="json")


def test_exposure_impact_and_horizons_are_deterministic():
    net = twin.base_network()
    a = risk.assess(_threat(), net, NOW)
    assert a["exposure"]["zones_exposed"] == ["Z01", "Z06"]
    assert a["exposure"]["population_exposed"] == sum(z["synthetic_population"] for z in net["zones"] if z["id"] in ("Z01", "Z06"))
    assert a["impact"]["6"]["hours_in_window"] == 4.0 and a["impact"]["24"]["hours_in_window"] == 6.0
    mult = 1 + 0.05 * (41 - 33)
    expected = sum(z["demand_rate"] * (mult - 1) * (0.5 + z["vulnerability_score"]) * 6 for z in net["zones"] if z["id"] in ("Z01", "Z06"))
    assert a["impact"]["24"]["extra_patients"] == round(expected)
    assert a["risk"]["level"] == "high" and a["risk"]["score"] == 0.75
    assert risk.assess(_threat(), net, NOW)["impact"] == a["impact"]


def test_far_event_has_no_effect_and_no_risk():
    net = twin.base_network()
    far = _threat(id="eq", category="disaster", subtype="earthquake", nature="observed", footprint="point", impact_radius_km=40,
                  geometry={"type": "Point", "coordinates": [139.7, 35.7]}, details={"mmi_at_network": 1.0})
    a = risk.assess(far, net, NOW)
    assert a["exposure"]["class"] == "outside" and a["risk"]["level"] == "none"
    assert a["impact"]["72"]["effects"] == [] and "no expected effect" in a["impact"]["72"]["headline"].lower()


def test_point_event_classifies_nearby_facilities_by_distance():
    net = twin.base_network()
    h = net["hospitals"][0]
    t = _threat(id="fire", category="disaster", subtype="wildfire", nature="observed", footprint="point", impact_radius_km=5,
                geometry={"type": "Point", "coordinates": [h["longitude"], h["latitude"]]})
    exp = risk.exposure(t, net)
    row = next(r for r in exp["hospitals"] if r["id"] == h["id"])
    assert row["class"] == "inside" and row["distance_km"] == 0
    assert all(r["class"] in ("inside", "near", "outside") for r in exp["hospitals"])


def test_build_scenario_maps_threat_window_to_simulation_hours():
    net = twin.base_network()
    a = risk.assess(_threat(), net, NOW)
    sc, skipped = risk.build_scenario([a], 24, NOW)
    ev = sc["disruption_events"][0]
    assert ev["type"] == "heatwave" and ev["start_hour"] == 2.0 and ev["duration_hours"] == 6.0 and ev["targets"] == ["Z01", "Z06"]
    sc6, _ = risk.build_scenario([a], 6, NOW)
    assert sc6["disruption_events"][0]["duration_hours"] == 4.0  # clipped to the horizon
    late = risk.assess(_threat(starts_at=iso(NOW + timedelta(hours=30)), ends_at=iso(NOW + timedelta(hours=40))), net, NOW)
    sc_late, skipped = risk.build_scenario([late], 24, NOW)
    assert sc_late["disruption_events"] == [] and skipped


# ---------------------------------------------------------------- provider failure & API
def test_failing_provider_does_not_break_others(monkeypatch):
    class Good(providers.Provider):
        id, name, ttl_minutes = "good", "Good", 30
        def fetch(self, ctx):
            return {"threats": [Threat(**{k: v for k, v in _threat(id="good:1").items() if k in Threat.model_fields})], "data": {}}

    class Bad(providers.Provider):
        id, name, ttl_minutes = "bad", "Bad", 30
        def fetch(self, ctx):
            raise http.ProviderError("Provider returned HTTP 503.")

    class Broken(providers.Provider):
        id, name, ttl_minutes = "broken", "Broken", 30
        def fetch(self, ctx):
            return {"threats": [None]}  # malformed

    monkeypatch.setattr(engine, "PROVIDERS", [Good(), Bad(), Broken()])
    from app.core import config
    object.__setattr__(config.settings, "intel_offline", False)
    try:
        res = engine.refresh(force=True)
    finally:
        object.__setattr__(config.settings, "intel_offline", True)
    st = {p["id"]: p for p in res["providers"]}
    assert st["good"]["status"] == "ok" and st["bad"]["status"] == "error" and st["broken"]["status"] == "error"
    assert "503" in st["bad"]["error"]
    assert any(t["id"] == "good:1" for t in engine.raw_threats())


def test_offline_mode_reports_and_core_api_still_works():
    r = client.get("/api/intelligence/sources")
    assert r.status_code == 200
    assert all(p["status"] in ("offline", "not_configured", "on_demand", "ok", "pending") for p in r.json()["providers"])
    assert client.get("/api/intelligence/threats").status_code == 200
    assert client.get("/api/scenarios/templates").status_code == 200
    assert client.get("/api/overview").status_code == 200


def test_simulated_disruption_to_approved_scenario_flow():
    bad = client.post("/api/intelligence/simulated-threats", json={"subtype": "depot_failure", "targets": ["H01"]})
    assert bad.status_code == 422
    r = client.post("/api/intelligence/simulated-threats", json={"subtype": "depot_failure", "targets": ["D01"], "severity": 0.8, "duration_hours": 24})
    assert r.status_code == 201
    t = r.json()
    assert t["nature"] == "simulated" and "not a detected real-world event" in t["disclaimer"]
    a = client.get(f"/api/intelligence/threats/{t['id']}").json()
    assert a["impact"]["24"]["hospitals_supply_dependent"] == 4 and a["exposure"]["depots"][0]["class"] == "inside"
    p = client.post("/api/intelligence/proposals", json={"threat_ids": [t["id"]], "horizon_hours": 24})
    assert p.status_code == 201 and p.json()["status"] == "awaiting_approval" and p.json()["validation"]["valid"]
    assert client.get("/api/scenarios").json() == [] or all(s.get("origin") != "threat_intelligence" for s in client.get("/api/scenarios").json())
    ap = client.post(f"/api/intelligence/proposals/{p.json()['id']}/approve")
    assert ap.status_code == 200
    sc = ap.json()["scenario"]
    assert sc["origin"] == "threat_intelligence" and sc["status"] == "validated" and sc["source_threats"][0]["id"] == t["id"]
    assert sc["disruption_events"][0] == {"type": "supply_disruption", "targets": ["D01"], "severity": 0.8, "demand_multiplier": None, "start_hour": 0.0, "duration_hours": 24.0}
    assert client.post(f"/api/intelligence/proposals/{p.json()['id']}/approve").status_code == 409
    # The approved scenario runs through the existing simulation engine unchanged.
    run = client.post("/api/simulations/run", json={"scenario_id": sc["id"], "strategy": "baseline"})
    assert run.status_code == 202
    client.delete(f"/api/scenarios/{sc['id']}?include_runs=true")
    client.delete(f"/api/intelligence/simulated-threats/{t['id']}")


def test_proposal_with_no_effect_is_refused():
    r = client.post("/api/intelligence/simulated-threats", json={"subtype": "power_outage", "targets": ["H02"], "starts_in_hours": 60, "duration_hours": 5})
    p = client.post("/api/intelligence/proposals", json={"threat_ids": [r.json()["id"]], "horizon_hours": 12})
    assert p.status_code == 422 and p.json()["error"]["code"] == "nothing_to_simulate"
    assert client.post("/api/intelligence/proposals", json={"threat_ids": ["nope"], "horizon_hours": 12}).status_code == 404
    assert client.post("/api/intelligence/proposals", json={"threat_ids": [r.json()["id"]], "horizon_hours": 7}).status_code == 422
    client.delete(f"/api/intelligence/simulated-threats/{r.json()['id']}")


def test_forecast_horizon_validation_and_network_analysis():
    assert client.get("/api/intelligence/forecast?horizon=72").status_code == 200
    assert client.get("/api/intelligence/forecast?horizon=5").status_code == 422
    n = client.get("/api/intelligence/geo/network").json()
    assert 0.125 <= n["bed_concentration_hhi"] <= 1 and n["synthetic"] is True
    assert len(n["zone_access"]) == 15 and len(n["depot_dependency"]) == 2
    near = client.get("/api/intelligence/geo/nearest?lat=13.033&lon=77.576&kind=hospital&limit=2").json()
    assert near["results"][0]["id"] == "H01" and near["results"][0]["straight_line_km"] < 0.1
    assert client.get("/api/intelligence/geo/nearest?lat=95&lon=0").status_code == 422
    r = client.get("/api/intelligence/geo/route?from=Z01&to=H05").json()  # offline: synthetic fallback, labelled
    assert r["road_km"] is None and r["road_source"] == "synthetic road graph" and r["straight_line_km"] > 0


def test_ai_read_endpoints():
    roster = client.get("/api/ai/agents").json()
    assert {a["id"] for a in roster["agents"]} >= {"population", "hospital", "supply", "mobility", "red_team", "defence", "evaluator"}
    assert isinstance(client.get("/api/ai/decisions?limit=5").json(), list)
    assert client.get("/api/ai/decisions?limit=0").status_code == 422

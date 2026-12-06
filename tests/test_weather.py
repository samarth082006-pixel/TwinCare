"""Live weather alerts: thresholds, risk forecast and alert -> scenario. No network calls."""
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.main import app
from app.services import weather

NOW = datetime(2026, 5, 1, 0, tzinfo=timezone.utc)
ZONES = [f"Z{i:02d}" for i in range(1, 16)]


def rows(feels=30.0, rain=0.0, wind=10.0, hot_from=None, hot_hours=0, wet_from=None, wet_hours=0, wet_mm=0.0):
    out = []
    for h in range(80):
        r = {"t": NOW + timedelta(hours=h), "temp": feels, "feels": feels, "rain": rain, "wind": wind}
        if hot_from is not None and hot_from <= h < hot_from + hot_hours:
            r["feels"] = 41.0
        if wet_from is not None and wet_from <= h < wet_from + wet_hours:
            r["rain"] = wet_mm
        out.append(r)
    return out


def test_calm_weather_has_no_alerts():
    assert weather.find_alerts(rows(), NOW) == []


def test_heat_alert_level_peak_and_timing():
    [a] = weather.find_alerts(rows(hot_from=30, hot_hours=6), NOW)
    assert a["kind"] == "heat" and a["level"] == "high" and a["peak"] == 41.0
    assert a["starts_in_hours"] == 30 and a["hours"] == 6


def test_heavy_rain_uses_24h_total():
    a, flood = weather.find_alerts(rows(wet_from=10, wet_hours=10, wet_mm=7.0), NOW)  # 70 mm
    assert flood["kind"] == "flood" and flood["level"] == "low"  # 70 mm over 3 days
    assert a["kind"] == "rain" and a["level"] == "moderate" and a["peak"] == 70.0
    assert "about 2.0× as long" in weather.risk(a, 24)["text"]  # 1 + 3 x 0.35


def test_risk_by_horizon():
    [a] = weather.find_alerts(rows(hot_from=30, hot_hours=6), NOW)
    assert weather.risk(a, 24)["level"] == "none"
    r48 = weather.risk(a, 48)
    assert r48["level"] == "high"
    # 43/h x (1 + 0.05 x (41 - 33) - 1) x 6 h = 103
    assert "About 103 extra emergency patients" in r48["text"]


def test_alert_becomes_valid_scenario():
    [a] = weather.find_alerts(rows(hot_from=30, hot_hours=6), NOW)
    sc = weather.scenario_for(a, ZONES)
    [ev] = sc["disruption_events"]
    assert ev["type"] == "heatwave" and ev["demand_multiplier"] == 1.4 and ev["start_hour"] == 30 and ev["targets"] == ZONES
    assert sc["simulation_duration"] == 60


def test_met_norway_fallback_parse():
    payload = {"properties": {"timeseries": [
        {"time": "2026-05-01T00:00:00Z", "data": {"instant": {"details": {"air_temperature": 36, "relative_humidity": 50, "wind_speed": 5}},
                                                   "next_1_hours": {"details": {"precipitation_amount": 2}}}},
        {"time": "2026-05-01T01:00:00Z", "data": {"instant": {"details": {"air_temperature": 30, "relative_humidity": 50, "wind_speed": 5}},
                                                   "next_6_hours": {"details": {"precipitation_amount": 6}}}},
        {"time": "2026-05-01T07:00:00Z", "data": {"instant": {"details": {"air_temperature": 28, "relative_humidity": 50, "wind_speed": 5}}}},
    ]}}
    r = weather.parse_met_norway(payload)
    assert len(r) == 8 and r[0]["rain"] == 2 and r[1]["rain"] == 1 and r[0]["wind"] == 18.0 and r[0]["feels"] > 36


def test_api_offline_and_simulate(monkeypatch):
    c = TestClient(app)
    off = c.get("/api/weather").json()  # offline in tests: says so, invents nothing
    assert off["available"] is False and off["alerts"] == []
    monkeypatch.setattr(weather, "fetch_forecast", lambda: {"rows": rows(hot_from=2, hot_hours=8), "source": "test", "source_url": ""})
    monkeypatch.setattr(weather, "_now", lambda: NOW)
    monkeypatch.setattr(weather, "fetch_gdacs", lambda now: weather.parse_gdacs(GDACS, now))
    object.__setattr__(weather.settings, "weather_offline", False)
    try:
        d = c.get("/api/weather?refresh=true").json()
        cyc, a = d["alerts"]  # the high-level cyclone sorts first
        assert cyc["kind"] == "cyclone" and cyc["hospitals"][0]["km"] < cyc["where"]["km_from_city"] + 20
        assert a["hospitals"] is None  # city-wide forecast: no single location
        assert set(a["risk"]) == {"24", "48", "72"}
        sc2 = c.post(f"/api/weather/alerts/{cyc['id']}/simulate").json()
        assert {e["type"] for e in sc2["disruption_events"]} == {"transport_disruption", "infrastructure_disruption", "demand_surge"}
        assert sc2["validation"]["valid"]
        c.delete(f"/api/scenarios/{sc2['id']}")
        sc = c.post(f"/api/weather/alerts/{a['id']}/simulate")
        assert sc.status_code == 201
        body = sc.json()
        assert body["origin"] == "weather_alert" and body["validation"]["valid"]
        assert c.post("/api/weather/alerts/nope/simulate").status_code == 404
        c.delete(f"/api/scenarios/{body['id']}")
    finally:
        object.__setattr__(weather.settings, "weather_offline", True)
        weather._cache.update(at=0.0, data=None)


GDACS = {"features": [
    {"geometry": {"coordinates": [80.8, 13.2]}, "properties": {"eventtype": "TC", "eventid": 1, "name": "Cyclone TEST", "alertlevel": "Orange",
     "iscurrent": "true", "severitydata": {"severity": 120, "severityunit": "km/h", "severitytext": "Tropical Storm (maximum wind speed of 120 km/h)"}}},
    {"geometry": {"coordinates": [140.0, 35.0]}, "properties": {"eventtype": "TC", "eventid": 2, "alertlevel": "Red", "iscurrent": "true"}},
    {"geometry": {"coordinates": [77.6, 13.0]}, "properties": {"eventtype": "FL", "eventid": 3, "alertlevel": "Green", "iscurrent": "false"}},
]}


def test_distance_is_great_circle():
    assert round(weather.haversine_km(12.9716, 77.5946, 13.0827, 80.2707)) == 290  # Bengaluru to Chennai, about 290 km


def test_gdacs_keeps_only_current_nearby_events():
    [c] = weather.parse_gdacs(GDACS, NOW)  # Japan is too far; the flood has ended
    assert c["kind"] == "cyclone" and 340 < c["where"]["km_from_city"] < 360
    assert c["level"] == "severe"  # within 800 km (high), raised one step by the orange alert
    r = weather.risk(c, 24, beds_total=1000)
    assert "If it reaches the city" in r["text"] and "350 hospital beds" in r["text"]


def test_hospital_distances_nearest_first():
    [c] = weather.parse_gdacs(GDACS, NOW)
    hs = [{"id": "A", "name": "Far", "latitude": 12.8, "longitude": 77.4}, {"id": "B", "name": "Near", "latitude": 13.0, "longitude": 77.7}]
    d = weather.distances(c, hs)
    assert [h["id"] for h in d] == ["B", "A"] and d[0]["km"] < d[1]["km"]


def test_ensemble_chance_is_share_of_forecast_runs():
    n = 72
    hourly = {"time": [f"t{i}" for i in range(n)]}
    for m in range(4):  # 4 runs: one hot, one very wet, two calm
        hourly[f"apparent_temperature_member{m:02d}"] = [30.0] * n if m else [30.0] * 40 + [38.0] + [30.0] * 31
        hourly[f"precipitation_member{m:02d}"] = [3.0] * 24 + [0.0] * 48 if m == 1 else [0.0] * n
    runs = weather.parse_ensemble({"hourly": hourly})["runs"]
    c = weather.chances_from_runs(runs)
    assert c["heatwave"]["hits"] == 1 and c["heatwave"]["chance"] == 0.25 and c["heatwave"]["runs"] == 4
    assert c["transport"]["hits"] == 1  # 72 mm in 24 h is IMD 'heavy'


def test_estimates_only_for_drills_without_a_forecast():
    c = TestClient(app)
    assert c.put("/api/scenario-chances/heatwave/estimate", json={"percent": 5, "period": "year"}).status_code == 422
    assert c.put("/api/scenario-chances/nope/estimate", json={"percent": 5, "period": "year"}).status_code == 422
    assert c.put("/api/scenario-chances/workforce/estimate", json={"percent": 150, "period": "year"}).status_code == 422
    assert c.put("/api/scenario-chances/workforce/estimate", json={"percent": 5, "period": "week"}).status_code == 422
    r = c.put("/api/scenario-chances/workforce/estimate", json={"percent": 5, "period": "year", "note": "From last year's rota gaps"})
    assert r.status_code == 200
    got = c.get("/api/scenario-chances").json()
    assert got["estimates"]["workforce"]["percent"] == 5 and got["forecast"]["available"] is False  # offline in tests
    assert c.delete("/api/scenario-chances/workforce/estimate").status_code == 204
    assert "workforce" not in c.get("/api/scenario-chances").json()["estimates"]

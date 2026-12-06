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
    [a] = weather.find_alerts(rows(wet_from=10, wet_hours=10, wet_mm=7.0), NOW)  # 70 mm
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
    object.__setattr__(weather.settings, "weather_offline", False)
    try:
        d = c.get("/api/weather?refresh=true").json()
        [a] = d["alerts"]
        assert set(a["risk"]) == {"24", "48", "72"}
        sc = c.post(f"/api/weather/alerts/{a['id']}/simulate")
        assert sc.status_code == 201
        body = sc.json()
        assert body["origin"] == "weather_alert" and body["validation"]["valid"]
        assert c.post("/api/weather/alerts/nope/simulate").status_code == 404
        c.delete(f"/api/scenarios/{body['id']}")
    finally:
        object.__setattr__(weather.settings, "weather_offline", True)
        weather._cache.update(at=0.0, data=None)

"""Live weather alerts for Bengaluru, a simple risk forecast, and turning an alert into a scenario.

The forecast comes from Open-Meteo, with MET Norway as a fallback, for one point at the city centre.
Alerts use fixed, documented thresholds; every number shown is computed here, never by a language model.
Alerts are TWINCARE's reading of a forecast. They are not official IMD warnings.
"""
from __future__ import annotations

import math
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx

from app.core.config import settings

CITY = (12.9716, 77.5946)  # Bengaluru city centre
CACHE_S = 30 * 60
HORIZONS = (24, 48, 72)
LEVELS = ["low", "moderate", "high", "severe"]
BASE_DEMAND_PER_HOUR = 43  # network-wide emergency demand in the simulator

# (low, moderate, high, severe) thresholds.
RULES = {
    "heat": {"label": "Heatwave", "metric": "feels", "unit": "°C feels-like", "th": (35.0, 37.0, 40.0, 43.0),
             "basis": "Feels-like temperature; informed by IMD heatwave criteria."},
    "rain": {"label": "Heavy rain", "metric": "rain24", "unit": "mm in 24 h", "th": (35.6, 64.5, 115.6, 204.5),
             "basis": "IMD 24-hour rainfall categories (heavy from 64.5 mm)."},
    "wind": {"label": "Strong wind", "metric": "wind", "unit": "km/h", "th": (40.0, 50.0, 62.0, 89.0),
             "basis": "Beaufort scale (gale 62 km/h, storm 89 km/h)."},
}
# Simulation effects by level index (low..severe).
RAIN_SEVERITY = [0.2, 0.35, 0.55, 0.8]
WIND_SEVERITY = [0.1, 0.2, 0.35, 0.5]

_cache: dict[str, Any] = {"at": 0.0, "data": None}
_lock = threading.Lock()


class WeatherUnavailable(Exception):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


def _parse(t: str) -> datetime:
    d = datetime.fromisoformat(t.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def heat_index_c(t: Optional[float], rh: Optional[float]) -> Optional[float]:
    """NOAA heat index, used when the source gives no feels-like temperature."""
    if t is None or rh is None or t < 27:
        return t
    f = t * 9 / 5 + 32
    hi = (-42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 6.83783e-3 * f * f
          - 5.481717e-2 * rh * rh + 1.22874e-3 * f * f * rh + 8.5282e-4 * f * rh * rh - 1.99e-6 * f * f * rh * rh)
    return round((hi - 32) * 5 / 9, 1)


def parse_open_meteo(p: dict[str, Any]) -> list[dict[str, Any]]:
    h = p.get("hourly") or {}
    times = h.get("time") or []
    if not times:
        raise WeatherUnavailable("Open-Meteo returned no hourly data.")

    def g(k: str, i: int):
        v = h.get(k)
        return v[i] if v and i < len(v) else None

    return [{"t": _parse(t), "temp": g("temperature_2m", i), "feels": g("apparent_temperature", i),
             "rain": g("precipitation", i) or 0.0, "wind": g("wind_gusts_10m", i) or g("wind_speed_10m", i)}
            for i, t in enumerate(times)]


def parse_met_norway(p: dict[str, Any]) -> list[dict[str, Any]]:
    ts = (p.get("properties") or {}).get("timeseries") or []
    if not ts:
        raise WeatherUnavailable("MET Norway returned no forecast.")
    rows = []
    for i, s in enumerate(ts):
        t0 = _parse(s["time"])
        d = s["data"]["instant"]["details"]
        step = max(1, round((_parse(ts[i + 1]["time"]) - t0).total_seconds() / 3600)) if i + 1 < len(ts) else 1
        one, six = s["data"].get("next_1_hours"), s["data"].get("next_6_hours")
        if step == 1 and one:
            rain = (one.get("details") or {}).get("precipitation_amount") or 0.0
        elif six:
            rain = ((six.get("details") or {}).get("precipitation_amount") or 0.0) / 6
        else:
            rain = 0.0
        t, rh, w = d.get("air_temperature"), d.get("relative_humidity"), d.get("wind_speed")
        for k in range(step):
            rows.append({"t": t0 + timedelta(hours=k), "temp": t, "feels": heat_index_c(t, rh), "rain": rain,
                         "wind": round(w * 3.6, 1) if w is not None else None})
    return rows


def _get(url: str, params: dict[str, Any]) -> dict[str, Any]:
    headers = {"User-Agent": "TWINCARE-prototype/1.0 (research demo)"}
    with httpx.Client(timeout=15, headers=headers) as c:
        r = c.get(url, params=params)
    if r.status_code == 429:
        raise WeatherUnavailable("rate limit reached")
    if r.status_code >= 400:
        raise WeatherUnavailable(f"HTTP {r.status_code}")
    return r.json()


def fetch_forecast() -> dict[str, Any]:
    """Hourly forecast for the city, from Open-Meteo or else MET Norway."""
    lat, lon = CITY
    try:
        p = _get("https://api.open-meteo.com/v1/forecast", {
            "latitude": lat, "longitude": lon, "forecast_days": 4, "timezone": "UTC", "wind_speed_unit": "kmh",
            "hourly": "temperature_2m,apparent_temperature,precipitation,wind_speed_10m,wind_gusts_10m"})
        return {"rows": parse_open_meteo(p), "source": "Open-Meteo", "source_url": "https://open-meteo.com"}
    except (WeatherUnavailable, httpx.HTTPError, ValueError):
        pass
    try:
        p = _get("https://api.met.no/weatherapi/locationforecast/2.0/compact", {"lat": lat, "lon": lon})
        return {"rows": parse_met_norway(p), "source": "MET Norway", "source_url": "https://api.met.no"}
    except (httpx.HTTPError, ValueError) as e:
        raise WeatherUnavailable("No weather service answered.") from e


def _level(v: Optional[float], th: tuple[float, ...]) -> int:
    return 0 if v is None else sum(v >= t for t in th)


def find_alerts(rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """One alert per hazard: the hours in the next 72 that cross the lowest threshold, and their peak."""
    rows = [r for r in rows if now <= r["t"] < now + timedelta(hours=72)]
    for i, r in enumerate(rows):  # rolling 24-hour rain total ending at this hour
        r["rain24"] = round(sum(x["rain"] or 0 for x in rows[max(0, i - 23): i + 1]), 1)
    alerts = []
    for key, rule in RULES.items():
        hot = [r for r in rows if _level(r.get(rule["metric"]), rule["th"]) >= 1]
        if not hot:
            continue
        peak_row = max(hot, key=lambda r: r[rule["metric"]])
        peak = peak_row[rule["metric"]]
        lvl = _level(peak, rule["th"])
        start, end = hot[0]["t"], hot[-1]["t"] + timedelta(hours=1)
        if key == "rain":  # a 24-hour total describes the day before its last hour
            start = max(now, start - timedelta(hours=23))
        alerts.append({
            "id": f"{key}-{start:%Y%m%d%H}", "kind": key, "title": rule["label"], "level": LEVELS[lvl - 1],
            "peak": round(peak, 1), "unit": rule["unit"], "starts_at": start.isoformat(), "ends_at": end.isoformat(),
            "starts_in_hours": round((start - now).total_seconds() / 3600, 1), "hours": round((end - start).total_seconds() / 3600),
            "basis": rule["basis"],
        })
    return alerts


def _effect(a: dict[str, Any]) -> dict[str, Any]:
    """The simulator disruption an alert maps to (city-wide, all 15 districts)."""
    lvl = LEVELS.index(a["level"])
    if a["kind"] == "heat":
        mult = round(min(1.9, max(1.1, 1 + 0.05 * (a["peak"] - 33))), 2)
        return {"type": "heatwave", "demand_multiplier": mult}
    return {"type": "transport_disruption", "severity": (RAIN_SEVERITY if a["kind"] == "rain" else WIND_SEVERITY)[lvl]}


def risk(a: dict[str, Any], horizon: int) -> dict[str, Any]:
    """Risk within the next `horizon` hours, with one plain sentence and the number behind it."""
    overlap = max(0.0, min(horizon, a["starts_in_hours"] + a["hours"]) - max(0.0, a["starts_in_hours"]))
    if overlap <= 0:
        return {"level": "none", "text": "Not expected in this period."}
    e = _effect(a)
    if e["type"] == "heatwave":
        extra = round(BASE_DEMAND_PER_HOUR * (e["demand_multiplier"] - 1) * overlap)
        text = f"About {extra} extra emergency patients across the city over {round(overlap)} hours."
    else:
        factor = 1 + 3 * e["severity"]  # the simulator's travel-time multiplier
        text = f"Ambulance trips take up to about {factor:.1f}× as long for {round(overlap)} hours."
    return {"level": a["level"], "text": text}


def summary(force: bool = False) -> dict[str, Any]:
    """Alerts with their 24/48/72 h risk. Cached for 30 minutes."""
    with _lock:
        if not force and _cache["data"] and time.time() - _cache["at"] < CACHE_S:
            return _cache["data"]
    now = _now()
    if settings.weather_offline:
        raise WeatherUnavailable("Live weather is switched off (offline mode).")
    fc = fetch_forecast()
    alerts = find_alerts(fc["rows"], now)
    for a in alerts:
        a["risk"] = {str(h): risk(a, h) for h in HORIZONS}
    cur = min(fc["rows"], key=lambda r: abs((r["t"] - now).total_seconds()))
    data = {
        "checked_at": now.isoformat(), "source": fc["source"], "source_url": fc["source_url"],
        "now": {"temp": cur["temp"], "feels": cur["feels"], "wind": cur["wind"]},
        "alerts": alerts,
        "note": "Alerts are worked out by TWINCARE from a weather forecast. They are not official IMD warnings.",
    }
    with _lock:
        _cache.update(at=time.time(), data=data)
    return data


def scenario_for(alert: dict[str, Any], zones: list[str]) -> dict[str, Any]:
    """A ScenarioIn payload that plays the alert in the simulator, starting now."""
    e = _effect(alert)
    start = max(0.0, float(alert["starts_in_hours"]))
    dur = max(1.0, float(alert["hours"]))
    event = {"type": e["type"], "targets": zones, "start_hour": start, "duration_hours": dur,
             "severity": e.get("severity", 0.5), "demand_multiplier": e.get("demand_multiplier")}
    day = _parse(alert["starts_at"]).astimezone(timezone(timedelta(hours=5, minutes=30)))
    return {
        "name": f"{alert['title']} alert, {day:%d %b}"[:80],
        "description": (f"From a live weather alert: {alert['title'].lower()} peaking at {alert['peak']} {alert['unit']} "
                        f"({alert['level']}). Hour 0 is now.")[:600],
        "category": e["type"],
        "disruption_events": [event],
        "simulation_duration": int(min(168, max(48, math.ceil(start + dur) + 24))),
        "random_seed": 42,
    }

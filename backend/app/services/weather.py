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
    "flood": {"label": "Flood risk", "metric": "rain72", "unit": "mm in 72 h", "th": (60.0, 100.0, 150.0, 250.0),
              "basis": "Rain building up over 3 days; low-lying roads and areas may flood. A rain-based estimate, not a flood model."},
}
# Simulation effects by level index (low..severe).
RAIN_SEVERITY = [0.2, 0.35, 0.55, 0.8]
WIND_SEVERITY = [0.1, 0.2, 0.35, 0.5]
FLOOD_ROAD = [0.3, 0.5, 0.7, 0.95]
FLOOD_BEDS = [0.0, 0.05, 0.1, 0.2]
# Cyclone reaching the city, by level: road slowdown, beds lost, extra demand.
CYCLONE = {"road": [0.3, 0.5, 0.7, 0.9], "beds": [0.05, 0.1, 0.2, 0.35], "demand": [1.05, 1.15, 1.25, 1.4]}
GDACS_URL = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH"
WATCH_KM = {"TC": 2500.0, "FL": 500.0}  # how far away a GDACS event is still shown
EARTH_R = 6371.0088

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


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Straight-line (great-circle) distance in km."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * EARTH_R * math.asin(min(1.0, math.sqrt(a)))


def find_alerts(rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """One alert per forecast hazard: the hours in the next 72 that cross the lowest threshold, and their peak."""
    rows = [r for r in rows if now <= r["t"] < now + timedelta(hours=72)]
    for i, r in enumerate(rows):  # rolling rain totals ending at this hour
        r["rain24"] = round(sum(x["rain"] or 0 for x in rows[max(0, i - 23): i + 1]), 1)
        r["rain72"] = round(sum(x["rain"] or 0 for x in rows[: i + 1]), 1)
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
        if key == "flood":  # water stays after the rain; flooding lasts until 24 h after the threshold is crossed
            end = max(end, hot[0]["t"] + timedelta(hours=24))
        alerts.append({
            "id": f"{key}-{start:%Y%m%d%H}", "kind": key, "title": rule["label"], "level": LEVELS[lvl - 1],
            "peak": round(peak, 1), "unit": rule["unit"], "starts_at": start.isoformat(), "ends_at": end.isoformat(),
            "starts_in_hours": round((start - now).total_seconds() / 3600, 1), "hours": round((end - start).total_seconds() / 3600),
            "basis": rule["basis"], "source": "forecast", "where": None,
        })
    return alerts


def parse_gdacs(p: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    """Current tropical cyclones (within 2,500 km) and floods (within 500 km) from GDACS."""
    out = []
    for f in p.get("features") or []:
        pr, c = f.get("properties") or {}, (f.get("geometry") or {}).get("coordinates")
        kind = {"TC": "cyclone", "FL": "flood_event"}.get(pr.get("eventtype"))
        if not kind or not c or str(pr.get("iscurrent")).lower() != "true":
            continue
        lon, lat = float(c[0]), float(c[1])
        dist = haversine_km(CITY[0], CITY[1], lat, lon)
        if dist > WATCH_KM[pr["eventtype"]]:
            continue
        alert = (pr.get("alertlevel") or "Green").lower()
        sd = pr.get("severitydata") or {}
        # Level from distance to the city, raised for orange or red GDACS alerts.
        lvl = 3 if dist <= 300 else 2 if dist <= 800 else 0
        lvl = min(3, lvl + {"green": 0, "orange": 1, "red": 2}.get(alert, 0))
        name = pr.get("name") or ("Tropical cyclone" if kind == "cyclone" else "Flood")
        out.append({
            "id": f"gdacs-{pr.get('eventtype')}-{pr.get('eventid')}", "kind": kind,
            "title": name, "level": LEVELS[lvl], "peak": sd.get("severity"), "unit": sd.get("severityunit") or "",
            "strength": sd.get("severitytext") or "", "gdacs_alert": alert,
            "starts_at": now.isoformat(), "ends_at": (now + timedelta(hours=24)).isoformat(), "starts_in_hours": 0.0, "hours": 24,
            "basis": f"GDACS {alert} alert. Position from the last GDACS update; GDACS gives no arrival time.",
            "source": "GDACS", "source_url": ((pr.get("url") or {}).get("report")) or "https://www.gdacs.org",
            "where": {"lat": lat, "lon": lon, "km_from_city": round(dist)},
        })
    return out


def fetch_gdacs(now: datetime) -> list[dict[str, Any]]:
    p = _get(GDACS_URL, {"eventlist": "TC;FL", "fromdate": (now - timedelta(days=10)).strftime("%Y-%m-%d"),
                         "todate": now.strftime("%Y-%m-%d"), "alertlevel": "green;orange;red"})
    return parse_gdacs(p, now)


def distances(a: dict[str, Any], hospitals: list[dict[str, Any]]) -> Optional[list[dict[str, Any]]]:
    """Straight-line km from the event to every hospital, nearest first. None for city-wide forecasts."""
    if not a.get("where"):
        return None
    w = a["where"]
    rows = [{"id": h["id"], "name": h["name"], "km": round(haversine_km(w["lat"], w["lon"], h["latitude"], h["longitude"]))} for h in hospitals]
    return sorted(rows, key=lambda r: r["km"])


def _effects(a: dict[str, Any]) -> list[dict[str, Any]]:
    """The simulator disruptions an alert maps to, all city-wide. Values are fractions lost or demand multipliers."""
    lvl = LEVELS.index(a["level"])
    k = a["kind"]
    if k == "heat":
        return [{"type": "heatwave", "demand_multiplier": round(min(1.9, max(1.1, 1 + 0.05 * (a["peak"] - 33))), 2)}]
    if k in ("flood", "flood_event"):
        out = [{"type": "transport_disruption", "severity": FLOOD_ROAD[lvl]}]
        if FLOOD_BEDS[lvl]:
            out.append({"type": "infrastructure_disruption", "severity": FLOOD_BEDS[lvl]})
        return out
    if k == "cyclone":
        return [{"type": "transport_disruption", "severity": CYCLONE["road"][lvl]},
                {"type": "infrastructure_disruption", "severity": CYCLONE["beds"][lvl]},
                {"type": "demand_surge", "demand_multiplier": CYCLONE["demand"][lvl]}]
    return [{"type": "transport_disruption", "severity": (RAIN_SEVERITY if k == "rain" else WIND_SEVERITY)[lvl]}]


def _impact_text(effects: list[dict[str, Any]], hours: float, beds_total: int) -> str:
    parts = []
    for e in effects:
        if e["type"] in ("heatwave", "demand_surge"):
            parts.append(f"about {round(BASE_DEMAND_PER_HOUR * (e['demand_multiplier'] - 1) * hours)} extra emergency patients")
        elif e["type"] == "transport_disruption":
            parts.append("roads closed in places" if e["severity"] >= 0.9 else f"ambulance trips up to about {1 + 3 * e['severity']:.1f}× as long")
        elif e["type"] == "infrastructure_disruption" and beds_total:
            parts.append(f"about {round(beds_total * e['severity'])} hospital beds out of use")
    return ", ".join(parts)


def risk(a: dict[str, Any], horizon: int, beds_total: int = 0) -> dict[str, Any]:
    """Risk within the next `horizon` hours, with one plain sentence and the numbers behind it."""
    if a["kind"] == "cyclone":
        km = a["where"]["km_from_city"]
        what = _impact_text(_effects(a), 24, beds_total)
        if a["level"] == "low":
            return {"level": "low", "text": f"{km:,} km away. No effect expected unless it moves towards the city."}
        return {"level": a["level"], "text": f"{km:,} km away. If it reaches the city, over a day: {what}."}
    overlap = max(0.0, min(horizon, a["starts_in_hours"] + a["hours"]) - max(0.0, a["starts_in_hours"]))
    if overlap <= 0:
        return {"level": "none", "text": "Not expected in this period."}
    text = _impact_text(_effects(a), overlap, beds_total)
    return {"level": a["level"], "text": f"{text[0].upper()}{text[1:]} over {round(overlap)} hours."}


def summary(hospitals: list[dict[str, Any]], force: bool = False) -> dict[str, Any]:
    """Alerts with their 24/48/72 h risk and distances to hospitals. Cached for 30 minutes."""
    with _lock:
        if not force and _cache["data"] and time.time() - _cache["at"] < CACHE_S:
            return _cache["data"]
    now = _now()
    if settings.weather_offline:
        raise WeatherUnavailable("Live weather is switched off (offline mode).")
    fc = fetch_forecast()
    alerts = find_alerts(fc["rows"], now)
    notes = []
    try:
        alerts += fetch_gdacs(now)
    except (WeatherUnavailable, httpx.HTTPError, ValueError, KeyError):
        notes.append("The cyclone and flood feed (GDACS) did not answer; only the local forecast is shown.")
    beds = sum(int(h.get("total_beds") or 0) for h in hospitals)
    for a in alerts:
        a["risk"] = {str(h): risk(a, h, beds) for h in HORIZONS}
        a["hospitals"] = distances(a, hospitals)
    order = {"severe": 0, "high": 1, "moderate": 2, "low": 3}
    alerts.sort(key=lambda a: (order[a["level"]], a["starts_in_hours"]))
    cur = min(fc["rows"], key=lambda r: abs((r["t"] - now).total_seconds()))
    data = {
        "checked_at": now.isoformat(), "source": fc["source"], "source_url": fc["source_url"],
        "now": {"temp": cur["temp"], "feels": cur["feels"], "wind": cur["wind"]},
        "alerts": alerts, "notes": notes,
        "note": "Alerts are worked out by TWINCARE from forecasts and GDACS. They are not official IMD warnings.",
    }
    with _lock:
        _cache.update(at=time.time(), data=data)
    return data


def scenario_for(alert: dict[str, Any], zones: list[str], hospital_ids: Optional[list[str]] = None) -> dict[str, Any]:
    """A ScenarioIn payload that plays the alert in the simulator, starting now. City-wide.
    Bed losses hit every hospital; everything else hits every district."""
    start = max(0.0, float(alert["starts_in_hours"]))
    dur = max(1.0, float(alert["hours"]))
    events = [{"type": e["type"], "targets": hospital_ids if e["type"] == "infrastructure_disruption" else zones, "start_hour": start, "duration_hours": dur,
               "severity": e.get("severity", 0.5), "demand_multiplier": e.get("demand_multiplier")} for e in _effects(alert)]
    day = _parse(alert["starts_at"]).astimezone(timezone(timedelta(hours=5, minutes=30)))
    if alert["kind"] == "cyclone":
        name = f"{alert['title']} reaching Bengaluru"
        desc = (f"What if {alert['title']} ({alert.get('strength') or 'cyclone'}, now {alert['where']['km_from_city']:,} km away) "
                f"reached the city. Based on the GDACS alert of {day:%d %b}. Hour 0 is now.")
    else:
        name = f"{alert['title']} alert, {day:%d %b}"
        desc = f"From a live alert: {alert['title'].lower()}, peak {alert['peak']} {alert['unit']} ({alert['level']}). Hour 0 is now."
    return {
        "name": name[:80], "description": desc[:600],
        "category": events[0]["type"] if len(events) == 1 else "compound",
        "disruption_events": events,
        "simulation_duration": int(min(168, max(48, math.ceil(start + dur) + 24))),
        "random_seed": 42,
    }


# ----------------------------------------------------------------- scenario chances
# How likely each weather-driven drill is in the next 3 days, from an ensemble forecast: many
# forecast runs with slightly different starting conditions. The chance is the share of runs in
# which the drill's trigger happens. Only scenarios with a weather trigger get a number.
ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"
CHANCE_RULES = {
    "heatwave": {"metric": "feels", "threshold": 37.0, "text": "Feels-like temperature reaches 37 °C or more"},
    "transport": {"metric": "rain24", "threshold": 64.5, "text": "Heavy rain that floods roads: 64.5 mm or more in 24 hours (IMD 'heavy')"},
}
_ens_cache: dict[str, Any] = {"at": 0.0, "data": None}


def parse_ensemble(p: dict[str, Any]) -> dict[str, list[dict[str, float]]]:
    """Per forecast run: the peak feels-like temperature and the wettest 24 hours in the window."""
    h = p.get("hourly") or {}
    n = len(h.get("time") or [])
    if not n:
        raise WeatherUnavailable("The ensemble forecast returned no data.")
    feels = sorted(k for k in h if k.startswith("apparent_temperature"))
    rain = sorted(k for k in h if k.startswith("precipitation"))
    runs = []
    for fk, rk in zip(feels, rain):
        f = [v for v in h[fk] if v is not None]
        r = [v or 0.0 for v in h[rk]]
        wettest = max((sum(r[i:i + 24]) for i in range(max(1, len(r) - 23))), default=0.0)
        if f:
            runs.append({"feels": max(f), "rain24": round(wettest, 1)})
    if not runs:
        raise WeatherUnavailable("The ensemble forecast returned no runs.")
    return {"runs": runs}


def chances_from_runs(runs: list[dict[str, float]]) -> dict[str, dict[str, Any]]:
    out = {}
    for key, rule in CHANCE_RULES.items():
        hits = sum(1 for r in runs if r[rule["metric"]] >= rule["threshold"])
        out[key] = {"chance": round(hits / len(runs), 3), "hits": hits, "runs": len(runs), "rule": rule["text"]}
    return out


def scenario_chances(force: bool = False) -> dict[str, Any]:
    """Chance of each weather-driven drill in the next 72 hours. Cached for an hour."""
    with _lock:
        if not force and _ens_cache["data"] and time.time() - _ens_cache["at"] < 3600:
            return _ens_cache["data"]
    if settings.weather_offline:
        raise WeatherUnavailable("Live weather is switched off (offline mode).")
    lat, lon = CITY
    p = _get(ENSEMBLE_URL, {"latitude": lat, "longitude": lon, "hourly": "apparent_temperature,precipitation",
                            "models": "icon_seamless", "forecast_days": 3, "timezone": "UTC"})
    runs = parse_ensemble(p)["runs"]
    data = {"horizon_hours": 72, "runs": len(runs), "source": "Open-Meteo ensemble (DWD ICON)",
            "source_url": "https://open-meteo.com/en/docs/ensemble-api", "checked_at": _now().isoformat(),
            "items": chances_from_runs(runs)}
    with _lock:
        _ens_cache.update(at=time.time(), data=data)
    return data

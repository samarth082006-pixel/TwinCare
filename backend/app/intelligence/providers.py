"""Provider adapters. Each one fetches from one external source and returns Threat records plus
any supporting data, already normalised. Parsing is kept separate from fetching so it can be
tested with recorded payloads.

Thresholds below are TWINCARE prototype choices, informed by the cited references. Threats
derived from forecasts are labelled as such and are never presented as official warnings.
"""
from __future__ import annotations

import csv
import io
import math
from datetime import datetime, timedelta
from typing import Any, Callable

from app.core.config import settings
from app.intelligence import http
from app.intelligence.geo import bbox_ring, haversine_km
from app.intelligence.models import Source, Threat, iso, now_utc, parse_time

HORIZON_H = 72
FORECAST_DISCLAIMER = ("Worked out by TWINCARE from a weather forecast using documented thresholds. "
                       "This is not an official warning: check the India Meteorological Department (IMD) for official warnings.")
LEVELS = ["low", "moderate", "high", "severe"]


def _level(value: float | None, thresholds: tuple[float, float, float, float]) -> int:
    """0 = below every threshold; 1..4 = low..severe."""
    if value is None:
        return 0
    return sum(value >= t for t in thresholds)


# Weather hazard thresholds: (low, moderate, high, severe).
WEATHER_RULES: dict[str, dict[str, Any]] = {
    "heat": {"metric": "feels", "unit": "°C feels-like", "th": (35.0, 37.0, 40.0, 43.0),
             "ref": "TWINCARE thresholds on apparent temperature, informed by IMD heatwave criteria (40 °C plains) and heat-index bands."},
    "heavy_rain": {"metric": "rain24", "unit": "mm in 24 h", "th": (35.6, 64.5, 115.6, 204.5),
                   "ref": "IMD 24-hour rainfall categories: heavy 64.5-115.5 mm, very heavy 115.6-204.4 mm, extremely heavy 204.5 mm or more. 35.6 mm marks the upper half of 'moderate'."},
    "intense_rain": {"metric": "precip", "unit": "mm in 1 h", "th": (10.0, 20.0, 35.0, 50.0),
                     "ref": "TWINCARE thresholds for short bursts that cause urban waterlogging and slow road travel."},
    "strong_wind": {"metric": "gust", "unit": "km/h gusts", "th": (40.0, 50.0, 62.0, 89.0),
                    "ref": "Beaufort-based: 62 km/h is gale force, 89 km/h storm force."},
    "flood_indicator": {"metric": "rain72", "unit": "mm in 72 h", "th": (60.0, 100.0, 150.0, 250.0),
                        "ref": "TWINCARE indicator: rain accumulated over 72 hours, a proxy for flood exposure in low-lying areas. Not a flood forecast."},
}


class Provider:
    id = ""
    name = ""
    category = ""
    homepage = ""
    covers = ""
    ttl_minutes = 30
    key_env: str | None = None

    def configured(self) -> bool:
        return True

    def fetch(self, ctx: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError


# --------------------------------------------------------------------------- weather
def heat_index_c(t: float, rh: float) -> float:
    """NOAA Rothfusz heat index, used when a provider gives no apparent temperature."""
    if t < 27 or rh is None:
        return t
    f = t * 9 / 5 + 32
    hi = (-42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 6.83783e-3 * f * f
          - 5.481717e-2 * rh * rh + 1.22874e-3 * f * f * rh + 8.5282e-4 * f * rh * rh - 1.99e-6 * f * f * rh * rh)
    return round((hi - 32) * 5 / 9, 1)


def parse_open_meteo(payload: Any, zones: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items = payload if isinstance(payload, list) else [payload]
    if len(items) != len(zones):
        raise http.ProviderError("Open-Meteo returned a different number of locations than requested.")
    points = []
    for z, it in zip(zones, items):
        h = it.get("hourly") or {}
        times = h.get("time") or []
        if not times:
            raise http.ProviderError("Open-Meteo returned no hourly data.")
        rows = []
        for i, t in enumerate(times):
            def g(k):
                v = h.get(k)
                return v[i] if v and i < len(v) else None
            rows.append({"t": iso(parse_time(t)), "temp": g("temperature_2m"), "feels": g("apparent_temperature"),
                         "rh": g("relative_humidity_2m"), "precip": g("precipitation"), "wind": g("wind_speed_10m"),
                         "gust": g("wind_gusts_10m"), "dir": g("wind_direction_10m")})
        cur = it.get("current") or {}
        points.append({"zone_id": z["id"], "lat": z["latitude"], "lon": z["longitude"], "hourly": rows,
                       "current": {"t": iso(parse_time(cur.get("time"))), "temp": cur.get("temperature_2m"), "feels": cur.get("apparent_temperature"),
                                   "rh": cur.get("relative_humidity_2m"), "precip": cur.get("precipitation"), "wind": cur.get("wind_speed_10m"),
                                   "gust": cur.get("wind_gusts_10m"), "dir": cur.get("wind_direction_10m")}})
    return points


def parse_met_norway(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """MET Norway compact forecast -> hourly rows. Steps of 6 h later in the range are spread evenly."""
    ts = (payload.get("properties") or {}).get("timeseries") or []
    if not ts:
        raise http.ProviderError("MET Norway returned no time series.")
    rows: list[dict[str, Any]] = []
    for i, s in enumerate(ts):
        t0 = parse_time(s["time"])
        d = s["data"]["instant"]["details"]
        nxt = ts[i + 1]["time"] if i + 1 < len(ts) else None
        step = max(1, round((parse_time(nxt) - t0).total_seconds() / 3600)) if nxt else 1
        block = s["data"].get("next_1_hours") if step == 1 else s["data"].get("next_6_hours")
        block = block or s["data"].get("next_1_hours") or s["data"].get("next_6_hours") or {}
        rain = (block.get("details") or {}).get("precipitation_amount")
        if rain is not None and step > 1 and "next_6_hours" in s["data"] and block is s["data"]["next_6_hours"]:
            rain = rain / 6
        t, rh = d.get("air_temperature"), d.get("relative_humidity")
        wind = d.get("wind_speed")
        for k in range(step):
            rows.append({"t": iso(t0 + timedelta(hours=k)), "temp": t, "feels": heat_index_c(t, rh) if t is not None else None,
                         "rh": rh, "precip": rain, "wind": round(wind * 3.6, 1) if wind is not None else None,
                         "gust": None, "dir": d.get("wind_from_direction")})
    return rows


def _windows(hours: list[datetime], levels_by_zone: dict[str, list[int]], values_by_zone: dict[str, list[float | None]],
             max_gap: int = 3) -> list[dict[str, Any]]:
    """Group hours where any zone reaches level >= 1 into windows; record peak level, value and exposed zones."""
    n = len(hours)
    any_level = [max((lv[i] for lv in levels_by_zone.values()), default=0) for i in range(n)]
    out, i = [], 0
    while i < n:
        if any_level[i] == 0:
            i += 1
            continue
        start, end, gap = i, i, 0
        j = i + 1
        while j < n and gap <= max_gap:
            if any_level[j] > 0:
                end, gap = j, 0
            else:
                gap += 1
            j += 1
        zones, peak_zone = [], {}
        for zid, lv in levels_by_zone.items():
            seg = lv[start:end + 1]
            if max(seg) > 0:
                zones.append(zid)
                vals = [v for v in values_by_zone[zid][start:end + 1] if v is not None]
                peak_zone[zid] = round(max(vals), 1) if vals else None
        peak_val = max((v for v in peak_zone.values() if v is not None), default=None)
        out.append({"start": hours[start], "end": hours[end] + timedelta(hours=1), "level": max(any_level[start:end + 1]),
                    "zones": zones, "peak": peak_val, "peak_by_zone": peak_zone})
        i = end + 1
    return out


def weather_threats(points: list[dict[str, Any]], zone_ids_for_point: Callable[[dict[str, Any]], list[str]],
                    source: Source, now: datetime, single_point: bool) -> tuple[list[Threat], dict[str, Any]]:
    """Turn per-point hourly forecasts into threat windows over the next 72 hours."""
    horizon_end = now + timedelta(hours=HORIZON_H)
    series: dict[str, list[dict[str, Any]]] = {}
    for p in points:
        rows = [r for r in p["hourly"] if parse_time(r["t"]) is not None]
        for zid in zone_ids_for_point(p):
            series[zid] = rows
    any_rows = next(iter(series.values()))
    all_times = [parse_time(r["t"]) for r in any_rows]
    # Trailing accumulations use the full series (including hours before now, when the provider gives them).
    for zid, rows in series.items():
        pr = [r["precip"] or 0.0 for r in rows]
        for i, r in enumerate(rows):
            r["rain24"] = round(sum(pr[max(0, i - 23): i + 1]), 1)
            r["rain72"] = round(sum(pr[max(0, i - 71): i + 1]), 1)
    idx = [i for i, t in enumerate(all_times) if now - timedelta(hours=1) < t <= horizon_end]
    hours = [all_times[i] for i in idx]
    threats: list[Threat] = []
    for subtype, rule in WEATHER_RULES.items():
        if rule["metric"] == "gust" and all(series[z][i]["gust"] is None for z in series for i in idx):
            continue  # the fallback provider has no gusts: say nothing rather than guess
        values = {z: [series[z][i][rule["metric"]] for i in idx] for z in series}
        levels = {z: [_level(v, rule["th"]) for v in vals] for z, vals in values.items()}
        for w in _windows(hours, levels, values):
            lead_h = (w["start"] - now).total_seconds() / 3600
            conf = "high" if lead_h <= 24 else "medium" if lead_h <= 48 else "low"
            if single_point:
                conf = {"high": "medium", "medium": "low", "low": "low"}[conf]
            sev = LEVELS[w["level"] - 1]
            threats.append(Threat(
                id=f"wx:{subtype}:{w['start']:%Y%m%d%H}", category="environmental", subtype=subtype,
                title=_weather_title(subtype, sev, w["peak"], rule["unit"]),
                summary=(f"Forecast for {len(w['zones'])} of {len(series)} districts between {w['start']:%d %b %H:%M} and "
                         f"{w['end']:%d %b %H:%M} UTC; peak {w['peak']} {rule['unit']}."),
                nature="forecast", geometry={"type": "Zones", "zone_ids": sorted(w["zones"])}, footprint="zones",
                detected_at=iso(now), starts_at=iso(w["start"]), ends_at=iso(w["end"]), severity=sev,
                magnitude={"value": w["peak"], "unit": rule["unit"], "text": f"peak {w['peak']} {rule['unit']}"},
                confidence=conf, status="active" if w["start"] <= now else "forecast",
                data_quality=("One forecast point for the whole city (fallback provider); district differences are not resolved."
                              if single_point else "Forecast at each district centre (about 2-4 km apart)."),
                sources=[source], disclaimer=FORECAST_DISCLAIMER,
                details={"threshold": dict(zip(LEVELS, rule["th"])), "threshold_note": rule["ref"], "peak_by_zone": w["peak_by_zone"],
                         "lead_time_hours": round(max(0.0, lead_h), 1)},
            ))
    summary = _weather_summary(series, all_times, now)
    return threats, summary


def _weather_title(subtype: str, sev: str, peak: float | None, unit: str) -> str:
    names = {"heat": "heat stress", "heavy_rain": "heavy rainfall", "intense_rain": "intense rain bursts",
             "strong_wind": "strong wind", "flood_indicator": "flood exposure from rain"}
    return f"{sev.capitalize()} {names[subtype]} forecast ({peak} {unit})"


def _weather_summary(series: dict[str, list[dict[str, Any]]], times: list[datetime], now: datetime) -> dict[str, Any]:
    """City-wide current conditions, horizon totals and daily aggregates (mean of districts)."""
    zids = list(series)

    def mean(vals):
        vals = [v for v in vals if v is not None]
        return round(sum(vals) / len(vals), 1) if vals else None

    cur_i = max((i for i, t in enumerate(times) if t <= now), default=0)
    current = {k: mean(series[z][cur_i][k] for z in zids) for k in ("temp", "feels", "rh", "wind", "gust", "precip", "dir")}
    current["t"] = iso(times[cur_i])
    horizons = {}
    for h in (6, 12, 24, 48, 72):
        idx = [i for i, t in enumerate(times) if now < t <= now + timedelta(hours=h)]
        if not idx:
            continue
        horizons[str(h)] = {
            "rain_mm": mean(sum(series[z][i]["precip"] or 0 for i in idx) for z in zids),
            "max_temp": max((series[z][i]["temp"] for z in zids for i in idx if series[z][i]["temp"] is not None), default=None),
            "max_feels": max((series[z][i]["feels"] for z in zids for i in idx if series[z][i]["feels"] is not None), default=None),
            "max_gust": max((series[z][i]["gust"] for z in zids for i in idx if series[z][i]["gust"] is not None), default=None),
        }
    # Daily aggregates in India Standard Time (UTC+05:30), the local day for the network.
    daily: dict[str, dict[str, Any]] = {}
    for i, t in enumerate(times):
        day = (t + timedelta(hours=5, minutes=30)).strftime("%Y-%m-%d")
        d = daily.setdefault(day, {"date": day, "temps": [], "rain": [], "gust": []})
        d["temps"].extend(series[z][i]["temp"] for z in zids if series[z][i]["temp"] is not None)
        d["rain"].append(mean(series[z][i]["precip"] or 0 for z in zids) or 0)
        d["gust"].extend(series[z][i]["gust"] for z in zids if series[z][i]["gust"] is not None)
    days = [{"date": d["date"], "min_temp": min(d["temps"], default=None), "max_temp": max(d["temps"], default=None),
             "rain_mm": round(sum(d["rain"]), 1), "max_gust": max(d["gust"], default=None)} for d in daily.values()]
    hourly = [{"t": iso(t), "temp": mean(series[z][i]["temp"] for z in zids), "feels": mean(series[z][i]["feels"] for z in zids),
               "precip": mean(series[z][i]["precip"] for z in zids), "wind": mean(series[z][i]["wind"] for z in zids),
               "gust": mean(series[z][i]["gust"] for z in zids), "rh": mean(series[z][i]["rh"] for z in zids)}
              for i, t in enumerate(times) if now - timedelta(hours=1) < t <= now + timedelta(hours=HORIZON_H)]
    return {"current": current, "horizons": horizons, "daily": days, "hourly": hourly}


class WeatherProvider(Provider):
    id = "weather"
    name = "Weather forecast (Open-Meteo, fallback MET Norway)"
    category = "environmental"
    homepage = "https://open-meteo.com"
    covers = "Current weather and 72-hour hourly forecast at every district centre: heat, heavy rain, intense bursts, wind, rain-driven flood exposure."
    ttl_minutes = 60

    def fetch(self, ctx):
        zones, now = ctx["zones"], ctx["now"]
        params = {
            "latitude": ",".join(str(z["latitude"]) for z in zones), "longitude": ",".join(str(z["longitude"]) for z in zones),
            "hourly": "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m",
            "current": "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m",
            "past_days": 2, "forecast_days": 4, "timezone": "UTC", "wind_speed_unit": "kmh",
        }
        primary_error = None
        try:
            points = parse_open_meteo(http.get_json("https://api.open-meteo.com/v1/forecast", params, timeout=20), zones)
            src = Source(provider=self.id, name="Open-Meteo forecast API", url="https://open-meteo.com/en/docs", updated_at=iso(now))
            threats, summary = weather_threats(points, lambda p: [p["zone_id"]], src, now, single_point=False)
            return {"threats": threats, "data": summary | {"resolution": "district", "provider_used": "Open-Meteo"}}
        except http.ProviderError as e:
            primary_error = str(e)
        lat, lon = ctx["centroid"]
        payload = http.get_json("https://api.met.no/weatherapi/locationforecast/2.0/compact", {"lat": round(lat, 4), "lon": round(lon, 4)}, timeout=20)
        rows = parse_met_norway(payload)
        updated = ((payload.get("properties") or {}).get("meta") or {}).get("updated_at")
        src = Source(provider=self.id, name="MET Norway Locationforecast", url="https://api.met.no/weatherapi/locationforecast/2.0/documentation", updated_at=updated)
        point = {"zone_id": "city", "lat": lat, "lon": lon, "hourly": rows}
        threats, summary = weather_threats([point], lambda p: [z["id"] for z in zones], src, now, single_point=True)
        return {"threats": threats, "data": summary | {"resolution": "city point", "provider_used": "MET Norway"},
                "fallback": f"Open-Meteo unavailable ({primary_error}); used MET Norway for one city-centre point. Wind gusts are not available from this source."}


class AirQualityProvider(Provider):
    id = "air_quality"
    name = "Air quality forecast (Open-Meteo / CAMS)"
    category = "environmental"
    homepage = "https://open-meteo.com/en/docs/air-quality-api"
    covers = "PM2.5 forecast for the city, compared with India's 24-hour standard (60 µg/m³) and CPCB AQI bands."
    ttl_minutes = 120
    TH = (60.0, 90.0, 120.0, 250.0)

    def fetch(self, ctx):
        lat, lon = ctx["centroid"]
        now = ctx["now"]
        p = http.get_json("https://air-quality-api.open-meteo.com/v1/air-quality",
                          {"latitude": lat, "longitude": lon, "hourly": "pm2_5,pm10", "past_days": 1, "forecast_days": 3, "timezone": "UTC"})
        return self.parse(p, ctx["zones"], now)

    def parse(self, p, zones, now):
        h = p.get("hourly") or {}
        times = [parse_time(t) for t in h.get("time") or []]
        pm = h.get("pm2_5") or []
        if not times or not pm:
            raise http.ProviderError("No PM2.5 data in the response.")
        avg24 = []
        for i in range(len(pm)):
            win = [v for v in pm[max(0, i - 23): i + 1] if v is not None]
            avg24.append(round(sum(win) / len(win), 1) if win else None)
        idx = [i for i, t in enumerate(times) if now - timedelta(hours=1) < t <= now + timedelta(hours=HORIZON_H)]
        hours = [times[i] for i in idx]
        vals = [avg24[i] for i in idx]
        src = Source(provider=self.id, name="Open-Meteo Air Quality (CAMS global)", url=self.homepage, updated_at=iso(now))
        threats = []
        for w in _windows(hours, {"city": [_level(v, self.TH) for v in vals]}, {"city": vals}):
            sev = LEVELS[w["level"] - 1]
            threats.append(Threat(
                id=f"aq:pm25:{w['start']:%Y%m%d%H}", category="environmental", subtype="air_quality",
                title=f"{sev.capitalize()} air pollution forecast (PM2.5 {w['peak']} µg/m³, 24-h mean)",
                summary="City-wide PM2.5 forecast above India's 24-hour standard of 60 µg/m³; respiratory demand tends to rise.",
                nature="forecast", geometry={"type": "Zones", "zone_ids": [z["id"] for z in zones]}, footprint="zones",
                detected_at=iso(now), starts_at=iso(w["start"]), ends_at=iso(w["end"]), severity=sev,
                magnitude={"value": w["peak"], "unit": "µg/m³ (24-h mean PM2.5)"}, confidence="medium",
                status="active" if w["start"] <= now else "forecast",
                data_quality="One global-model grid cell (about 40 km) for the whole city.", sources=[src], disclaimer=FORECAST_DISCLAIMER,
                details={"threshold": dict(zip(LEVELS, self.TH)), "threshold_note": "India NAAQS 24-h PM2.5 standard 60 µg/m³; CPCB AQI poor 91-120, very poor 121-250, severe 250+."},
            ))
        series = [{"t": iso(times[i]), "pm2_5": pm[i], "pm2_5_24h": avg24[i]} for i in idx]
        return {"threats": threats, "data": {"hourly": series, "current_pm2_5": next((pm[i] for i in reversed(range(len(pm))) if times[i] <= now and pm[i] is not None), None)}}


class FloodProvider(Provider):
    id = "river_flood"
    name = "River discharge forecast (GloFAS via Open-Meteo)"
    category = "environmental"
    homepage = "https://open-meteo.com/en/docs/flood-api"
    covers = "Daily river discharge at the grid cell nearest the city, compared with the last 30 days."
    ttl_minutes = 360

    def fetch(self, ctx):
        lat, lon = ctx["centroid"]
        p = http.get_json("https://flood-api.open-meteo.com/v1/flood", {"latitude": lat, "longitude": lon, "daily": "river_discharge", "past_days": 30, "forecast_days": 7})
        return self.parse(p, ctx["zones"], ctx["now"])

    def parse(self, p, zones, now):
        d = p.get("daily") or {}
        days = [parse_time(t) for t in d.get("time") or []]
        q = d.get("river_discharge") or []
        if not days or not q:
            raise http.ProviderError("No river discharge data in the response.")
        today = now.replace(hour=0, minute=0, second=0, microsecond=0)
        past = [v for t, v in zip(days, q) if t < today and v is not None]
        future = [(t, v) for t, v in zip(days, q) if t >= today and v is not None]
        base = sum(past) / len(past) if past else None
        data = {"daily": [{"date": t.strftime("%Y-%m-%d"), "discharge_m3s": v} for t, v in zip(days, q)], "baseline_30d_m3s": round(base, 2) if base else None,
                "grid_point": [p.get("latitude"), p.get("longitude")]}
        threats = []
        if base and future:
            t_peak, peak = max(future, key=lambda x: x[1])
            ratio = peak / base if base > 0 else 0
            lvl = _level(ratio, (2.0, 3.0, 5.0, 8.0)) if peak >= 5 else 0
            if lvl and (t_peak - now).total_seconds() / 3600 <= HORIZON_H:
                sev = LEVELS[lvl - 1]
                src = Source(provider=self.id, name="GloFAS river discharge (Open-Meteo Flood API)", url=self.homepage, updated_at=iso(now))
                threats.append(Threat(
                    id=f"flood:glofas:{t_peak:%Y%m%d}", category="environmental", subtype="flood_indicator",
                    title=f"River discharge {ratio:.1f}x its recent level ({peak:.1f} m³/s)",
                    summary="Forecast river discharge well above the last 30 days near the city. Low-lying areas near drains and lakes may flood.",
                    nature="forecast", geometry={"type": "Point", "coordinates": [p.get("longitude"), p.get("latitude")]}, footprint="point",
                    impact_radius_km=12.0, detected_at=iso(now), starts_at=iso(max(now, t_peak)), ends_at=iso(t_peak + timedelta(days=1)),
                    severity=sev, magnitude={"value": round(ratio, 2), "unit": "x 30-day mean discharge"}, confidence="low",
                    data_quality="GloFAS 5 km grid; urban storm drains and lake overflow are not modelled. Reach (12 km) is a TWINCARE assumption.",
                    sources=[src], disclaimer=FORECAST_DISCLAIMER, status="forecast",
                    details={"peak_m3s": peak, "baseline_m3s": round(base, 2)},
                ))
        return {"threats": threats, "data": data}


# --------------------------------------------------------------------------- disasters
def mmi_estimate(magnitude: float, distance_km: float) -> float:
    """Approximate felt intensity (MMI) from magnitude and epicentral distance.

    Bakun & Wentworth (1997): MMI = 3.67 + 1.17 M - 3.19 log10(D), with D floored at 10 km.
    Calibrated on California data; used here only to rank exposure, not to predict damage.
    """
    return round(3.67 + 1.17 * magnitude - 3.19 * math.log10(max(distance_km, 10.0)), 1)


def quake_reach_km(magnitude: float, mmi: float = 5.0) -> float:
    """Distance at which the estimate above falls to the given MMI (MMI 5: felt by all, small objects move)."""
    return round(10 ** ((3.67 + 1.17 * magnitude - mmi) / 3.19), 1)


def _quake_severity(mmi_at_network: float) -> str:
    return "severe" if mmi_at_network >= 7 else "high" if mmi_at_network >= 6 else "moderate" if mmi_at_network >= 5 else "low"


class UsgsProvider(Provider):
    id = "usgs"
    name = "Earthquakes (USGS)"
    category = "disaster"
    homepage = "https://earthquake.usgs.gov/fdsnws/event/1/"
    covers = "Earthquakes of magnitude 3 or more within 2,000 km in the last 30 days."
    ttl_minutes = 15

    def fetch(self, ctx):
        lat, lon = ctx["centroid"]
        p = http.get_json(self.homepage + "query", {"format": "geojson", "latitude": lat, "longitude": lon, "maxradiuskm": 2000,
                                                    "starttime": (ctx["now"] - timedelta(days=30)).strftime("%Y-%m-%d"), "minmagnitude": 3, "orderby": "time", "limit": 60})
        return {"threats": self.parse(p, ctx["centroid"], ctx["now"]), "data": {"count": len(p.get("features") or [])}}

    def parse(self, p, centroid, now) -> list[Threat]:
        out = []
        for f in p.get("features") or []:
            pr, g = f.get("properties") or {}, f.get("geometry") or {}
            if pr.get("mag") is None or not g.get("coordinates"):
                continue
            lon, lat, depth = (g["coordinates"] + [None])[:3]
            m = float(pr["mag"])
            dist = haversine_km(centroid[0], centroid[1], lat, lon)
            mmi = mmi_estimate(m, dist)
            reach = quake_reach_km(m)
            when = parse_time(pr.get("time"))
            out.append(Threat(
                id=f"usgs:{f.get('id')}", category="disaster", subtype="earthquake",
                title=f"M{m:.1f} earthquake, {pr.get('place') or 'location unnamed'}",
                summary=f"{dist:,.0f} km from the network centre. Estimated shaking there: MMI {max(1.0, mmi)} (approximation).",
                nature="observed", geometry={"type": "Point", "coordinates": [lon, lat]}, footprint="point", impact_radius_km=reach,
                detected_at=iso(now), starts_at=iso(when), ends_at=iso(when + timedelta(hours=72)) if when else None,
                severity=_quake_severity(mmi), magnitude={"value": m, "unit": pr.get("magType") or "M", "depth_km": depth},
                confidence="high" if pr.get("status") == "reviewed" else "medium",
                data_quality=f"Epicentre point from USGS ({pr.get('status')}). Reach of {reach} km is the estimated distance to MMI 5, not a mapped footprint.",
                status="active" if when and now - when < timedelta(hours=72) else "monitoring",
                sources=[Source(provider=self.id, name="USGS Earthquake Hazards Program", url=pr.get("url"), record_id=f.get("id"),
                                updated_at=iso(parse_time(pr.get("updated"))))],
                details={"distance_km": round(dist, 1), "mmi_at_network": max(1.0, mmi), "pager_alert": pr.get("alert"), "tsunami": pr.get("tsunami"),
                         "method": "Bakun & Wentworth (1997) intensity attenuation"},
            ))
        return out


GDACS_TYPES = {"EQ": "earthquake", "TC": "cyclone", "FL": "flood", "WF": "wildfire", "DR": "drought", "VO": "volcano"}
# Documented reach for GDACS point events when no polygon could be fetched (TWINCARE assumptions).
GDACS_REACH_KM = {"cyclone": 300.0, "flood": 50.0, "wildfire": 15.0, "drought": 200.0, "volcano": 30.0}


def largest_ring(fc: dict[str, Any]) -> list[list[float]] | None:
    rings = []
    for f in fc.get("features") or []:
        g = f.get("geometry") or {}
        if g.get("type") == "Polygon":
            rings.append(g["coordinates"][0])
        elif g.get("type") == "MultiPolygon":
            rings.extend(p[0] for p in g["coordinates"])
    if not rings:
        return None

    def area(r):
        return abs(sum(r[i][0] * r[(i + 1) % len(r)][1] - r[(i + 1) % len(r)][0] * r[i][1] for i in range(len(r)))) / 2
    ring = max(rings, key=area)
    step = max(1, len(ring) // 200)  # keep stored footprints small
    out = [[round(c[0], 4), round(c[1], 4)] for c in ring[::step]]
    return out + [out[0]] if out[0] != out[-1] else out


class GdacsProvider(Provider):
    id = "gdacs"
    name = "Global disaster alerts (GDACS)"
    category = "disaster"
    homepage = "https://www.gdacs.org"
    covers = "Earthquakes, tropical cyclones, floods, wildfires, droughts and volcanoes within 2,500 km, last 30 days."
    ttl_minutes = 30

    def fetch(self, ctx):
        now = ctx["now"]
        p = http.get_json("https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH", {
            "eventlist": "EQ;TC;FL;WF;DR;VO", "fromdate": (now - timedelta(days=30)).strftime("%Y-%m-%d"),
            "todate": now.strftime("%Y-%m-%d"), "alertlevel": "green;orange;red"}, timeout=30)
        polygons: dict[str, list[list[float]]] = {}
        near = sorted(self._near(p, ctx["centroid"]), key=lambda x: x[0])[:4]
        for _, f in near:  # footprints only for the closest few events, to keep the call count small
            url = ((f.get("properties") or {}).get("url") or {}).get("geometry")
            if not url:
                continue
            try:
                ring = largest_ring(http.get_json(url, timeout=20))
                if ring:
                    polygons[self._fid(f)] = ring
            except http.ProviderError:
                continue
        return {"threats": self.parse(p, ctx["centroid"], now, polygons), "data": {"events_in_feed": len(p.get("features") or []), "footprints_fetched": len(polygons)}}

    @staticmethod
    def _fid(f):
        pr = f.get("properties") or {}
        return f"{pr.get('eventtype')}:{pr.get('eventid')}"

    @staticmethod
    def _near(p, centroid, limit_km=1500):
        for f in p.get("features") or []:
            c = (f.get("geometry") or {}).get("coordinates")
            if c:
                d = haversine_km(centroid[0], centroid[1], c[1], c[0])
                if d <= limit_km:
                    yield d, f

    def parse(self, p, centroid, now, polygons=None) -> list[Threat]:
        polygons = polygons or {}
        out = []
        for f in p.get("features") or []:
            pr, g = f.get("properties") or {}, f.get("geometry") or {}
            sub = GDACS_TYPES.get(pr.get("eventtype"))
            c = g.get("coordinates")
            if not sub or not c:
                continue
            lon, lat = c[0], c[1]
            dist = haversine_km(centroid[0], centroid[1], lat, lon)
            if dist > 2500:
                continue
            sd = pr.get("severitydata") or {}
            alert = (pr.get("alertlevel") or "Green").lower()
            sev = {"green": "low", "orange": "high", "red": "severe"}.get(alert, "low")
            fid = self._fid(f)
            ring = polygons.get(fid)
            reach = None
            if not ring:
                reach = quake_reach_km(float(sd["severity"])) if sub == "earthquake" and sd.get("severity") else GDACS_REACH_KM.get(sub, 50.0)
            start, end = parse_time(pr.get("fromdate")), parse_time(pr.get("todate"))
            current = str(pr.get("iscurrent")).lower() == "true"
            extra = {}
            if sub == "earthquake" and sd.get("severity"):
                mmi = mmi_estimate(float(sd["severity"]), dist)
                extra = {"mmi_at_network": max(1.0, mmi), "method": "Bakun & Wentworth (1997) intensity attenuation"}
                sev = max(sev, _quake_severity(mmi), key=LEVELS.index)
            out.append(Threat(
                id=f"gdacs:{fid}", category="disaster", subtype=sub, title=f"{pr.get('name') or sub.title()} (GDACS {alert} alert)",
                summary=f"{sd.get('severitytext') or ''}. {dist:,.0f} km from the network centre.".strip(". ").strip() + ".",
                nature="observed", geometry={"type": "Polygon", "coordinates": [ring]} if ring else {"type": "Point", "coordinates": [lon, lat]},
                footprint="polygon" if ring else "point", impact_radius_km=reach,
                detected_at=iso(now), starts_at=iso(start), ends_at=iso(end) if end and end > (start or end) else None,
                severity=sev, magnitude={"value": sd.get("severity"), "unit": sd.get("severityunit"), "text": sd.get("severitytext")},
                confidence="medium", status="active" if current else "monitoring",
                data_quality=("GDACS footprint polygon." if ring else f"Event centre point only; reach of {reach} km is a TWINCARE assumption, not a mapped boundary."),
                sources=[Source(provider=self.id, name="GDACS (UN / European Commission)", url=(pr.get("url") or {}).get("report"), record_id=fid,
                                updated_at=iso(parse_time(pr.get("datemodified"))))],
                details={"distance_km": round(dist, 1), "alert_level": pr.get("alertlevel"), "country": pr.get("country"),
                         "alert_note": "GDACS alert levels estimate humanitarian impact; they are not national government warnings.", **extra},
            ))
        return out


EONET_TYPES = {"wildfires": "wildfire", "severeStorms": "severe_storm", "floods": "flood", "landslides": "landslide", "volcanoes": "volcano"}
EONET_REACH_KM = {"wildfire": 15.0, "severe_storm": 250.0, "flood": 50.0, "landslide": 5.0, "volcano": 30.0}


class EonetProvider(Provider):
    id = "eonet"
    name = "Natural events (NASA EONET)"
    category = "disaster"
    homepage = "https://eonet.gsfc.nasa.gov"
    covers = "Open wildfire, severe storm, flood, landslide and volcano events within about 2,500 km, last 30 days."
    ttl_minutes = 60

    def fetch(self, ctx):
        lat, lon = ctx["centroid"]
        dlat, dlon = 22.0, 23.0
        p = http.get_json("https://eonet.gsfc.nasa.gov/api/v3/events", {
            "status": "open", "days": 30, "category": ",".join(EONET_TYPES),
            "bbox": f"{lon - dlon},{lat + dlat},{lon + dlon},{lat - dlat}"}, timeout=25)
        return {"threats": self.parse(p, ctx["centroid"], ctx["now"]), "data": {"events": len(p.get("events") or [])}}

    def parse(self, p, centroid, now) -> list[Threat]:
        out = []
        for e in p.get("events") or []:
            cat = ((e.get("categories") or [{}])[0]).get("id")
            sub = EONET_TYPES.get(cat)
            geoms = e.get("geometry") or []
            if not sub or not geoms:
                continue
            g = geoms[-1]
            if g.get("type") == "Point":
                lon, lat = g["coordinates"][:2]
                geometry, footprint, reach = {"type": "Point", "coordinates": [lon, lat]}, "point", EONET_REACH_KM[sub]
            elif g.get("type") == "Polygon":
                ring = g["coordinates"][0]
                lon, lat = sum(c[0] for c in ring) / len(ring), sum(c[1] for c in ring) / len(ring)
                geometry, footprint, reach = {"type": "Polygon", "coordinates": [ring]}, "polygon", None
            else:
                continue
            dist = haversine_km(centroid[0], centroid[1], lat, lon)
            if dist > 2500:
                continue
            when = parse_time(g.get("date"))
            mv = g.get("magnitudeValue")
            out.append(Threat(
                id=f"eonet:{e.get('id')}", category="disaster", subtype=sub, title=e.get("title") or sub.title(),
                summary=f"{dist:,.0f} km from the network centre. Last position reported {when:%d %b %Y}." if when else f"{dist:,.0f} km from the network centre.",
                nature="observed", geometry=geometry, footprint=footprint, impact_radius_km=reach, detected_at=iso(now),
                starts_at=iso(parse_time(geoms[0].get("date"))), ends_at=iso(parse_time(e.get("closed"))) if e.get("closed") else None,
                severity="moderate" if dist < 300 else "low",
                magnitude={"value": mv, "unit": g.get("magnitudeUnit")} if mv is not None else None, confidence="medium",
                data_quality="Curated event location from NASA EONET." + (f" Reach of {reach} km is a TWINCARE assumption." if reach else ""),
                status="active" if e.get("closed") is None else "ended",
                sources=[Source(provider=self.id, name="NASA EONET", url=e.get("link"), record_id=e.get("id"), updated_at=iso(when))],
                details={"distance_km": round(dist, 1), "eonet_sources": [s.get("id") for s in e.get("sources") or []]},
            ))
        return out


class FirmsProvider(Provider):
    id = "firms"
    name = "Fire hotspots (NASA FIRMS)"
    category = "disaster"
    homepage = "https://firms.modaps.eosdis.nasa.gov/api/"
    covers = "Satellite thermal anomalies (VIIRS) within about 55 km of the network in the last 2 days."
    ttl_minutes = 60
    key_env = "TWINCARE_FIRMS_MAP_KEY"

    def configured(self):
        return bool(settings.firms_map_key)

    def fetch(self, ctx):
        w, s, e, n = ctx["bbox"]
        area = f"{w - 0.5:.2f},{s - 0.5:.2f},{e + 0.5:.2f},{n + 0.5:.2f}"
        text = http.request("GET", f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{settings.firms_map_key}/VIIRS_SNPP_NRT/{area}/2", expect="text", timeout=25)
        return {"threats": self.parse(text, ctx["now"]), "data": {}}

    def parse(self, text: str, now: datetime) -> list[Threat]:
        if not text.strip() or text.lstrip().startswith(("<", "Invalid")):
            raise http.ProviderError("FIRMS did not return CSV (check the MAP_KEY).")
        rows = list(csv.DictReader(io.StringIO(text)))
        clusters: list[list[dict[str, Any]]] = []
        for r in rows:
            try:
                r["_lat"], r["_lon"] = float(r["latitude"]), float(r["longitude"])
            except (KeyError, ValueError):
                continue
            for c in clusters:
                if haversine_km(c[0]["_lat"], c[0]["_lon"], r["_lat"], r["_lon"]) <= 3.0:
                    c.append(r)
                    break
            else:
                clusters.append([r])
        out = []
        for c in clusters:
            lat, lon = sum(r["_lat"] for r in c) / len(c), sum(r["_lon"] for r in c) / len(c)
            frp = sum(float(r.get("frp") or 0) for r in c)
            last = max(f"{r.get('acq_date')} {str(r.get('acq_time', '0000')).zfill(4)}" for r in c)
            when = datetime.strptime(last, "%Y-%m-%d %H%M").replace(tzinfo=now.tzinfo)
            sev = "high" if len(c) >= 10 or frp >= 200 else "moderate" if len(c) >= 3 else "low"
            out.append(Threat(
                id=f"firms:{lat:.3f},{lon:.3f}:{when:%Y%m%d}", category="disaster", subtype="wildfire",
                title=f"{len(c)} fire hotspot{'s' if len(c) > 1 else ''} detected by satellite",
                summary=f"Thermal anomalies within 3 km of each other, total radiative power {frp:.0f} MW.", nature="observed",
                geometry={"type": "Point", "coordinates": [round(lon, 4), round(lat, 4)]}, footprint="point", impact_radius_km=5.0,
                detected_at=iso(now), starts_at=iso(when), ends_at=iso(when + timedelta(hours=24)), severity=sev,
                magnitude={"value": round(frp, 1), "unit": "MW fire radiative power", "hotspots": len(c)},
                confidence="medium", data_quality="375 m VIIRS pixels; a hotspot can also be an industrial heat source. Reach of 5 km for smoke is a TWINCARE assumption.",
                status="active", sources=[Source(provider=self.id, name="NASA FIRMS VIIRS S-NPP NRT", url="https://firms.modaps.eosdis.nasa.gov", updated_at=iso(when))],
            ))
        return out


# --------------------------------------------------------------------------- transport
TOMTOM_CATEGORY = {1: "Accident", 2: "Fog", 3: "Dangerous conditions", 4: "Rain", 5: "Ice", 6: "Traffic jam", 7: "Lane closed",
                   8: "Road closed", 9: "Road works", 10: "Wind", 11: "Flooding", 14: "Broken-down vehicle"}


class TomTomIncidentsProvider(Provider):
    id = "tomtom_incidents"
    name = "Live road incidents (TomTom)"
    category = "transport"
    homepage = "https://developer.tomtom.com/traffic-api/documentation/traffic-incidents/incident-details"
    covers = "Current road closures, accidents and flooding on roads inside the network area."
    ttl_minutes = 10
    key_env = "TWINCARE_TOMTOM_API_KEY"

    def configured(self):
        return bool(settings.tomtom_api_key)

    def fetch(self, ctx):
        w, s, e, n = ctx["bbox"]
        fields = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description},startTime,endTime,from,to,length,delay}}}"
        p = http.get_json("https://api.tomtom.com/traffic/services/5/incidentDetails", {
            "key": settings.tomtom_api_key, "bbox": f"{w},{s},{e},{n}", "fields": fields, "language": "en-GB", "timeValidityFilter": "present"}, timeout=20)
        return {"threats": self.parse(p, ctx["now"]), "data": {"incidents": len(p.get("incidents") or [])}}

    def parse(self, p, now) -> list[Threat]:
        out = []
        for inc in p.get("incidents") or []:
            pr, g = inc.get("properties") or {}, inc.get("geometry") or {}
            cat = pr.get("iconCategory")
            if cat not in (1, 3, 4, 7, 8, 9, 11):
                continue  # ordinary congestion is not a disruption
            coords = g.get("coordinates") or []
            pts = coords if g.get("type") == "LineString" else [coords]
            pts = [c[:2] for c in pts if c][:: max(1, len(pts) // 20)]
            if not pts:
                continue
            closed = cat in (8, 11)
            out.append(Threat(
                id=f"tomtom:{pr.get('id')}", category="transport", subtype="road_closure" if closed else "road_incident",
                title=f"{TOMTOM_CATEGORY.get(cat, 'Incident')}: {pr.get('from') or ''} to {pr.get('to') or ''}".strip(": "),
                summary="; ".join(ev.get("description", "") for ev in pr.get("events") or [])[:300], nature="observed",
                geometry={"type": "MultiPoint", "coordinates": pts}, footprint="point", impact_radius_km=0.5, detected_at=iso(now),
                starts_at=pr.get("startTime"), ends_at=pr.get("endTime"), severity="high" if closed else "moderate" if (pr.get("magnitudeOfDelay") or 0) >= 3 else "low",
                magnitude={"value": pr.get("delay"), "unit": "seconds of delay"}, confidence="high", status="active",
                data_quality="Live incident feed.", sources=[Source(provider=self.id, name="TomTom Traffic Incidents", url=self.homepage, updated_at=iso(now))],
            ))
        return out


# --------------------------------------------------------------------------- real facilities (reference layer)
OVERPASS_MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"]


class OsmFacilitiesProvider(Provider):
    id = "osm_facilities"
    name = "Real hospitals and clinics (OpenStreetMap)"
    category = "infrastructure"
    homepage = "https://wiki.openstreetmap.org/wiki/Overpass_API"
    covers = "Hospitals and clinics mapped in OpenStreetMap inside the network area. A reference layer only: the simulation keeps its synthetic facilities."
    ttl_minutes = 24 * 60

    def fetch(self, ctx):
        w, s, e, n = ctx["bbox"]
        q = f'[out:json][timeout:25];(nwr["amenity"="hospital"]({s},{w},{n},{e});nwr["healthcare"="hospital"]({s},{w},{n},{e}););out center tags;'
        last = None
        for url in OVERPASS_MIRRORS:
            try:
                p = http.request("POST", url, data={"data": q}, timeout=40, retries=0)
                return {"threats": [], "data": {"facilities": self.parse(p), "mirror": url}}
            except http.Offline:
                raise
            except http.ProviderError as ex:
                last = ex
        raise http.ProviderError(f"Every Overpass mirror failed ({last}).")

    def parse(self, p) -> list[dict[str, Any]]:
        out, seen = [], set()
        for el in p.get("elements") or []:
            lat = el.get("lat") or (el.get("center") or {}).get("lat")
            lon = el.get("lon") or (el.get("center") or {}).get("lon")
            tags = el.get("tags") or {}
            key = f"{el.get('type')}/{el.get('id')}"
            if lat is None or lon is None or key in seen:
                continue
            seen.add(key)
            out.append({"osm_id": key, "name": tags.get("name") or tags.get("name:en") or "Unnamed hospital", "lat": lat, "lon": lon,
                        "emergency": tags.get("emergency"), "beds": tags.get("beds"), "operator": tags.get("operator")})
        return out


PROVIDERS: list[Provider] = [WeatherProvider(), AirQualityProvider(), FloodProvider(), UsgsProvider(), GdacsProvider(), EonetProvider(),
                             FirmsProvider(), TomTomIncidentsProvider(), OsmFacilitiesProvider()]


def region_bbox(network: dict[str, Any], pad_deg: float = 0.03) -> tuple[float, float, float, float]:
    lats = [e["latitude"] for k in ("hospitals", "zones", "depots") for e in network[k]]
    lons = [e["longitude"] for k in ("hospitals", "zones", "depots") for e in network[k]]
    return round(min(lons) - pad_deg, 3), round(min(lats) - pad_deg, 3), round(max(lons) + pad_deg, 3), round(max(lats) + pad_deg, 3)


def region_ring(network: dict[str, Any]) -> list[list[float]]:
    return bbox_ring(*region_bbox(network))


def context(network: dict[str, Any]) -> dict[str, Any]:
    from app.intelligence.geo import network_centroid
    return {"zones": network["zones"], "centroid": network_centroid(network), "bbox": region_bbox(network), "now": now_utc()}

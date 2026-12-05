"""Road distance, travel time and route alternatives.

Road figures come from OSRM over OpenStreetMap roads (free-flow driving speeds, no live traffic).
When OSRM cannot be reached, the network's own synthetic road graph is used and labelled as such.
Straight-line distance is always reported separately and never presented as road distance.
"""
from __future__ import annotations

import threading
import time
from typing import Any

from app.core.config import settings
from app.database.repository import get_repo, utcnow
from app.intelligence import http
from app.intelligence.geo import distance_to_geometry_km, haversine_km

_lock = threading.Lock()
_last_call = 0.0
ROUTE_CACHE_DAYS = 7

TRAVEL_NOTE = ("Road distance and time from OSRM over OpenStreetMap roads at free-flow speeds. No live traffic is included, "
               "so real travel in Bengaluru is usually slower.")
SYNTH_NOTE = "OSRM could not be reached: road time is the network's synthetic road graph (36 km/h plus 3 minutes per trip)."


def _throttle() -> None:
    """The public OSRM server asks for at most one request per second."""
    global _last_call
    with _lock:
        wait = 1.05 - (time.monotonic() - _last_call)
        if wait > 0:
            time.sleep(wait)
        _last_call = time.monotonic()


def _cache_get(key: str) -> dict[str, Any] | None:
    doc = get_repo().get("intelligence", key)
    return doc.get("value") if doc else None


def _cache_put(key: str, value: dict[str, Any]) -> None:
    get_repo().put("intelligence", {"id": key, "kind": "route_cache", "value": value, "cached_at": utcnow()})


def osrm_route(a: tuple[float, float], b: tuple[float, float], alternatives: bool = True) -> dict[str, Any]:
    """Route between two (lat, lon) points. Cached; returns distance (km), duration (min) and geometry."""
    key = f"route:{a[0]:.4f},{a[1]:.4f}:{b[0]:.4f},{b[1]:.4f}:{int(alternatives)}"
    cached = _cache_get(key)
    if cached:
        return cached | {"cached": True}
    _throttle()
    url = f"{settings.osrm_url}/route/v1/driving/{a[1]},{a[0]};{b[1]},{b[0]}"
    p = http.get_json(url, {"overview": "simplified", "geometries": "geojson", "alternatives": "true" if alternatives else "false"}, timeout=15)
    if p.get("code") != "Ok" or not p.get("routes"):
        raise http.ProviderError(f"OSRM could not route ({p.get('code')}).")
    routes = [{"distance_km": round(r["distance"] / 1000, 2), "duration_min": round(r["duration"] / 60, 1),
               "geometry": [[round(c[0], 5), round(c[1], 5)] for c in r["geometry"]["coordinates"]]} for r in p["routes"]]
    out = {"routes": routes, "source": "OSRM", "fetched_at": utcnow()}
    _cache_put(key, out)
    return out


def route_between(network: dict[str, Any], from_id: str, to_id: str, threats: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    from app.simulation.network import TravelModel
    ents = {e["id"]: e for k in ("hospitals", "zones", "depots") for e in network[k]}
    if from_id not in ents or to_id not in ents:
        raise KeyError(from_id if from_id not in ents else to_id)
    A, B = ents[from_id], ents[to_id]
    straight = haversine_km(A["latitude"], A["longitude"], B["latitude"], B["longitude"])
    tm = TravelModel(network)
    m = tm.minutes(from_id, to_id)
    if m == float("inf"):
        d, h = (from_id, to_id) if from_id.startswith("D") else (to_id, from_id)
        m = tm.supply_minutes(d, h)
    synth = round(float(m), 1) if m != float("inf") else None
    result: dict[str, Any] = {
        "from": {"id": from_id, "name": A["name"], "lat": A["latitude"], "lon": A["longitude"]},
        "to": {"id": to_id, "name": B["name"], "lat": B["latitude"], "lon": B["longitude"]},
        "straight_line_km": round(straight, 2), "synthetic_graph_minutes": synth,
        "method": {"straight_line": "Haversine great-circle distance between the two coordinates.", "road": TRAVEL_NOTE},
        "coordinates_note": "Facility coordinates are synthetic placements in real neighbourhoods; the roads between them are real.",
    }
    try:
        r = osrm_route((A["latitude"], A["longitude"]), (B["latitude"], B["longitude"]))
        best = r["routes"][0]
        result.update({
            "road_km": best["distance_km"], "road_minutes_estimate": best["duration_min"], "travel_time_is_estimate": True,
            "detour_ratio": round(best["distance_km"] / straight, 2) if straight > 0 else None,
            "road_minus_straight_km": round(best["distance_km"] - straight, 2),
            "routes": r["routes"], "road_source": "OSRM (OpenStreetMap)",
        })
    except http.ProviderError as e:
        result.update({"road_km": None, "road_minutes_estimate": synth, "travel_time_is_estimate": True, "routes": [],
                       "road_source": "synthetic road graph", "road_note": SYNTH_NOTE, "road_error": str(e)})
    if threats:
        result["hazards_on_route"] = route_exposure(result.get("routes") or [], threats, network)
    return result


def route_exposure(routes: list[dict[str, Any]], threats: list[dict[str, Any]], network: dict[str, Any]) -> list[dict[str, Any]]:
    """For each route, the closest approach to each threat footprint (sampled along the line)."""
    zones = {z["id"]: z for z in network["zones"]}
    out = []
    for i, r in enumerate(routes):
        pts = r["geometry"][:: max(1, len(r["geometry"]) // 60)]
        for t in threats:
            geom = t["geometry"]
            if geom["type"] == "Entities":
                # A disruption tied to districts: treat each district centre as the footprint, 2 km reach.
                zs = [zones[i] for i in geom["ids"] if i in zones]
                if not zs:
                    continue
                geom = {"type": "MultiPoint", "coordinates": [[z["longitude"], z["latitude"]] for z in zs]}
                reach = 2.0
            else:
                reach = t.get("impact_radius_km") or (3.0 if geom["type"] == "Zones" else 0.0)
            d = min(distance_to_geometry_km(p[1], p[0], geom, zones) for p in pts)
            if d <= reach + 5:
                out.append({"route": i, "threat_id": t["id"], "threat": t["title"], "closest_km": round(max(0.0, d - reach), 2),
                            "crosses_footprint": d <= reach})
    return out


def nearest(network: dict[str, Any], lat: float, lon: float, kind: str, limit: int = 5, road: bool = False) -> dict[str, Any]:
    from app.intelligence.geo import entities
    cands = [e for e in entities(network) if e["kind"] == kind]
    for e in cands:
        e["straight_line_km"] = round(haversine_km(lat, lon, e["lat"], e["lon"]), 2)
    cands.sort(key=lambda e: e["straight_line_km"])
    cands = cands[:limit]
    note = None
    if road and cands:
        try:
            table = osrm_table((lat, lon), [(e["lat"], e["lon"]) for e in cands])
            for e, (km, mins) in zip(cands, table):
                e["road_km"], e["road_minutes_estimate"] = km, mins
            cands.sort(key=lambda e: (e.get("road_minutes_estimate") is None, e.get("road_minutes_estimate") or 0))
            note = TRAVEL_NOTE
        except http.ProviderError as ex:
            note = f"Road distances unavailable ({ex}); ranked by straight-line distance."
    return {"origin": {"lat": lat, "lon": lon}, "kind": kind, "results": cands, "road_note": note,
            "method": "Ranked by straight-line (haversine) distance" + (", then by OSRM road time." if road else ".")}


def osrm_table(origin: tuple[float, float], dests: list[tuple[float, float]]) -> list[tuple[float | None, float | None]]:
    key = f"table:{origin[0]:.4f},{origin[1]:.4f}:" + ";".join(f"{d[0]:.4f},{d[1]:.4f}" for d in dests)
    cached = _cache_get(key)
    if cached:
        return [tuple(x) for x in cached["rows"]]
    _throttle()
    coords = ";".join(f"{p[1]},{p[0]}" for p in [origin, *dests])
    p = http.get_json(f"{settings.osrm_url}/table/v1/driving/{coords}", {"sources": "0", "annotations": "distance,duration"}, timeout=15)
    if p.get("code") != "Ok":
        raise http.ProviderError(f"OSRM table failed ({p.get('code')}).")
    dist, dur = p["distances"][0][1:], p["durations"][0][1:]
    rows = [(round(d / 1000, 2) if d is not None else None, round(t / 60, 1) if t is not None else None) for d, t in zip(dist, dur)]
    _cache_put(key, {"rows": rows})
    return rows

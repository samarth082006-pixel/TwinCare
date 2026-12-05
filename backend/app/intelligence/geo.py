"""Geographic calculations: great-circle distance, polygon tests and exposure classes.

Straight-line distances use the haversine formula on a sphere of radius 6371.0088 km (the
IUGG mean Earth radius). Road distances never come from here: see transport.py.
"""
from __future__ import annotations

import math
from typing import Any, Iterable

EARTH_RADIUS_KM = 6371.0088
NEAR_KM = 10.0  # outside a footprint but within this distance of it counts as "near"


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def point_in_polygon(lat: float, lon: float, ring: list[list[float]]) -> bool:
    """Ray casting on a [lon, lat] ring. Adequate for footprints far smaller than a hemisphere."""
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        if (y1 > lat) != (y2 > lat):
            x = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
            if lon < x:
                inside = not inside
    return inside


def _seg_distance_km(lat: float, lon: float, a: list[float], b: list[float]) -> float:
    """Distance from a point to a segment, in a local equirectangular frame (fine below ~500 km)."""
    k = math.cos(math.radians(lat))
    ax, ay = (a[0] - lon) * k * 111.32, (a[1] - lat) * 110.57
    bx, by = (b[0] - lon) * k * 111.32, (b[1] - lat) * 110.57
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    t = 0.0 if L == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L))
    px, py = ax + t * dx, ay + t * dy
    return math.hypot(px, py)


def distance_to_polygon_km(lat: float, lon: float, ring: list[list[float]]) -> float:
    if point_in_polygon(lat, lon, ring):
        return 0.0
    return min(_seg_distance_km(lat, lon, ring[i], ring[(i + 1) % len(ring)]) for i in range(len(ring)))


def bbox_ring(west: float, south: float, east: float, north: float) -> list[list[float]]:
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


def entities(network: dict[str, Any]) -> list[dict[str, Any]]:
    """Every located entity of the synthetic network, with its kind."""
    out = []
    for kind, key in (("hospital", "hospitals"), ("zone", "zones"), ("depot", "depots")):
        for e in network[key]:
            out.append({"id": e["id"], "kind": kind, "name": e["name"], "lat": e["latitude"], "lon": e["longitude"]})
    zones = {z["id"]: z for z in network["zones"]}
    for a in network.get("ambulances", []):
        z = zones.get(a.get("current_zone") or a.get("base_zone"))
        if z:
            out.append({"id": a["id"], "kind": "ambulance", "name": f"Ambulance {a['id']}", "lat": z["latitude"], "lon": z["longitude"],
                        "position_note": f"at or near {z['name']} (zone centroid)"})
    return out


def centroid(points: Iterable[tuple[float, float]]) -> tuple[float, float]:
    pts = list(points)
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def network_centroid(network: dict[str, Any]) -> tuple[float, float]:
    return centroid((z["latitude"], z["longitude"]) for z in network["zones"])


def distance_to_geometry_km(lat: float, lon: float, geometry: dict[str, Any], zone_lookup: dict[str, dict[str, Any]] | None = None) -> float:
    """Distance from a point to a threat footprint (0 when inside it)."""
    t = geometry["type"]
    if t == "Point":
        glon, glat = geometry["coordinates"][:2]
        return haversine_km(lat, lon, glat, glon)
    if t == "MultiPoint":
        return min(haversine_km(lat, lon, c[1], c[0]) for c in geometry["coordinates"])
    if t == "Polygon":
        return distance_to_polygon_km(lat, lon, geometry["coordinates"][0])
    if t == "Zones" and zone_lookup:
        zs = [zone_lookup[z] for z in geometry["zone_ids"] if z in zone_lookup]
        return min((haversine_km(lat, lon, z["latitude"], z["longitude"]) for z in zs), default=float("inf"))
    return float("inf")


def exposure_class(distance_km: float, reach_km: float) -> str:
    """inside: within the footprint (or the documented reach of a point event); near: within NEAR_KM beyond it."""
    if distance_km <= reach_km:
        return "inside"
    if distance_km <= reach_km + NEAR_KM:
        return "near"
    return "outside"

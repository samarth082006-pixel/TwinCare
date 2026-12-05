"""Synthetic healthcare network: entities, connections and travel times.

All values here are prototype configuration, not real-world statistics. Locations
are real Bengaluru neighbourhoods so the map reads naturally, but every facility,
capacity, population and demand figure is synthetic and describes no real hospital.
"""
from __future__ import annotations

import copy
import math
from functools import lru_cache
from typing import Any

import networkx as nx
import numpy as np

from app.models.domain import (
    Ambulance,
    Connection,
    FacilityType,
    Hospital,
    PopulationZone,
    SupplyDepot,
)

# South-west corner of a ~20 x 20 km box over central Bengaluru. Positions are kept in
# kilometres from here; latitude/longitude are derived from them.
ORIGIN_LAT, ORIGIN_LON = 12.88, 77.50
ROAD_SPEED_KMH = 36.0
ROAD_OVERHEAD_MIN = 3.0
KM_PER_DEG_LAT = 110.57
KM_PER_DEG_LON = 111.32 * math.cos(math.radians(ORIGIN_LAT))

# Facility parameters by type (prototype assumptions).
FACILITY_PROFILES = {
    FacilityType.tertiary: dict(beds=260, icu=40, staff=110, ratio=2.6, emergency=16, consumables=620, kits=50),
    FacilityType.secondary: dict(beds=150, icu=18, staff=64, ratio=2.6, emergency=10, consumables=360, kits=26),
    FacilityType.primary: dict(beds=70, icu=0, staff=30, ratio=2.6, emergency=5, consumables=160, kits=4),
}


def _km(lat: float, lon: float) -> tuple[float, float]:
    return round((lon - ORIGIN_LON) * KM_PER_DEG_LON, 2), round((lat - ORIGIN_LAT) * KM_PER_DEG_LAT, 2)


# Synthetic facilities, placed in real neighbourhoods. (id, name, type, lat, lon, depot)
HOSPITALS = [
    ("H01", "Sanjaynagar General Hospital", FacilityType.tertiary, 13.0330, 77.5760, "D01"),
    ("H02", "Rajajinagar Medical Centre", FacilityType.secondary, 12.9930, 77.5530, "D01"),
    ("H03", "Banaswadi Community Hospital", FacilityType.primary, 13.0130, 77.6500, "D01"),
    ("H04", "Richmond Town City Hospital", FacilityType.tertiary, 12.9600, 77.6000, "D02"),
    ("H05", "RR Nagar District Hospital", FacilityType.secondary, 12.9230, 77.5200, "D02"),
    ("H06", "Bellandur Clinic", FacilityType.primary, 12.9320, 77.6720, "D02"),
    ("H07", "JP Nagar Regional Hospital", FacilityType.secondary, 12.9000, 77.5900, "D02"),
    ("H08", "Yeshwanthpur Health Centre", FacilityType.primary, 13.0250, 77.5400, "D01"),
]

# Service zones on a 5 x 3 grid, west to east, south to north (Z01 is south-west, Z15 north-east).
# Scenarios refer to zones by grid position, so the order matters. (name, lat, lon)
ZONES = [
    ("Rajarajeshwari Nagar", 12.9270, 77.5160), ("Banashankari", 12.9180, 77.5600), ("JP Nagar", 12.9060, 77.6050),
    ("HSR Layout", 12.9120, 77.6390), ("Bellandur", 12.9260, 77.6760),
    ("Vijayanagar", 12.9720, 77.5360), ("Basavanagudi", 12.9420, 77.5740), ("Koramangala", 12.9350, 77.6240),
    ("Indiranagar", 12.9780, 77.6410), ("Marathahalli", 12.9570, 77.7010),
    ("Peenya", 13.0300, 77.5200), ("Malleshwaram", 13.0030, 77.5700), ("Hebbal", 13.0420, 77.5970),
    ("Kalyan Nagar", 13.0260, 77.6400), ("KR Puram", 13.0080, 77.6950),
]

DEPOTS = [
    ("D01", "Peenya Medical Supply Depot", 13.0150, 77.5250),
    ("D02", "Bommanahalli Medical Supply Depot", 12.9050, 77.6230),
]

N_AMBULANCES = 20
BASE_TOTAL_DEMAND = 43.0  # synthetic demand units per hour across the network


def _to_latlon(x_km: float, y_km: float) -> tuple[float, float]:
    lat = ORIGIN_LAT + y_km / KM_PER_DEG_LAT
    lon = ORIGIN_LON + x_km / KM_PER_DEG_LON
    return round(lat, 5), round(lon, 5)


def _xy(entity: dict[str, Any]) -> tuple[float, float]:
    return entity["_x"], entity["_y"]


def build_network(seed: int = 2026) -> dict[str, Any]:
    """Build the default synthetic network deterministically from a seed."""
    rng = np.random.default_rng(seed)
    hospitals: list[dict[str, Any]] = []
    for hid, name, ftype, hlat, hlon, depot in HOSPITALS:
        x, y = _km(hlat, hlon)
        p = FACILITY_PROFILES[ftype]
        lat, lon = _to_latlon(x, y)
        occ = int(round(p["beds"] * rng.uniform(0.58, 0.70)))
        h = Hospital(
            id=hid, name=name, facility_type=ftype, latitude=lat, longitude=lon,
            total_beds=p["beds"], occupied_beds=occ, icu_capacity=p["icu"],
            icu_occupied=int(round(p["icu"] * rng.uniform(0.5, 0.65))),
            available_staff=p["staff"], staff_capacity=p["staff"], patients_per_staff=p["ratio"],
            emergency_capacity=p["emergency"],
            inventory={"consumables": float(p["consumables"]), "critical_kits": float(p["kits"])},
            inventory_par={"consumables": float(p["consumables"]), "critical_kits": float(p["kits"])},
            depot_id=depot,
        ).model_dump(mode="json")
        h["_x"], h["_y"] = x, y
        hospitals.append(h)

    zones: list[dict[str, Any]] = []
    pops = rng.integers(28_000, 95_000, size=15)
    vuln = np.clip(rng.beta(2.2, 3.0, size=15), 0.05, 0.95)
    # Outer zones are made more vulnerable and further from tertiary care on purpose.
    for k in range(15):
        col, row = k % 5, k // 5
        rng.uniform(-1.2, 1.2), rng.uniform(-1.5, 1.5)  # former grid jitter; kept so later draws are unchanged
        zname, zlat, zlon = ZONES[k]
        x, y = _km(zlat, zlon)
        edge_bonus = 0.12 if col in (0, 4) else 0.0
        v = float(min(0.95, vuln[k] + edge_bonus))
        lat, lon = _to_latlon(x, y)
        zones.append({
            "id": f"Z{k + 1:02d}", "name": zname, "latitude": lat, "longitude": lon,
            "synthetic_population": int(pops[k]), "demand_rate": 0.0,
            "vulnerability_score": round(v, 3), "access_priority": round(1.0 + v, 3),
            "_x": round(x, 2), "_y": round(y, 2),
        })
    total_pop = sum(z["synthetic_population"] for z in zones)
    for z in zones:
        # Demand scales with population and, mildly, with vulnerability.
        z["demand_rate"] = round(BASE_TOTAL_DEMAND * z["synthetic_population"] / total_pop * (0.85 + 0.3 * z["vulnerability_score"]), 3)
        PopulationZone(**{k: v for k, v in z.items() if not k.startswith("_")})

    depots: list[dict[str, Any]] = []
    for did, name, dlat, dlon in DEPOTS:
        x, y = _km(dlat, dlon)
        lat, lon = _to_latlon(x, y)
        d = SupplyDepot(
            id=did, name=name, latitude=lat, longitude=lon,
            inventory={"consumables": 12000.0, "critical_kits": 900.0},
            storage_capacity={"consumables": 15000.0, "critical_kits": 1200.0},
            distribution_capacity={"consumables": 1000.0, "critical_kits": 55.0},
        ).model_dump(mode="json")
        d["_x"], d["_y"] = x, y
        depots.append(d)

    # Ambulances are based in the most populous zones (more than one per zone allowed).
    order = sorted(zones, key=lambda z: -z["synthetic_population"])
    ambulances = []
    for a in range(N_AMBULANCES):
        base = order[a % len(order)]["id"]
        ambulances.append(Ambulance(id=f"A{a + 1:02d}", base_zone=base, current_zone=base).model_dump(mode="json"))

    connections = _build_connections(hospitals, zones, depots)
    return {
        "name": "Synthetic Bengaluru Healthcare Network",
        "seed": seed,
        "synthetic": True,
        "hospitals": hospitals,
        "zones": zones,
        "ambulances": ambulances,
        "depots": depots,
        "connections": connections,
        "assumptions": NETWORK_ASSUMPTIONS,
    }


NETWORK_ASSUMPTIONS = [
    "All entities, populations, demand rates and vulnerability scores are synthetic model parameters.",
    "Locations are real Bengaluru neighbourhoods, used for illustration only; facility names, capacities and populations are synthetic and describe no real hospital.",
    f"Road travel time = straight-line distance at {ROAD_SPEED_KMH:.0f} km/h plus {ROAD_OVERHEAD_MIN:.0f} min overhead per link.",
    "Staff constraint: occupied beds may not exceed available staff x patients-per-staff ratio.",
    "Emergency capacity limits the number of admissions a facility can process per simulated hour.",
]


def _dist(a: dict[str, Any], b: dict[str, Any]) -> float:
    ax, ay = _xy(a)
    bx, by = _xy(b)
    return math.hypot(ax - bx, ay - by)


def _minutes(km: float) -> float:
    return round(km / ROAD_SPEED_KMH * 60.0 + ROAD_OVERHEAD_MIN, 2)


def _build_connections(hospitals, zones, depots) -> list[dict[str, Any]]:
    conns: dict[str, dict[str, Any]] = {}

    def add(a, b, kind):
        key = "-".join(sorted([a["id"], b["id"]]))
        if key in conns:
            return
        km = _dist(a, b)
        conns[key] = Connection(
            id=key, source=a["id"], target=b["id"], kind=kind,
            travel_minutes=_minutes(km), distance_km=round(km, 2),
        ).model_dump()

    # Road network: each zone links to its 3 nearest hospitals and 2 nearest zones.
    for z in zones:
        for h in sorted(hospitals, key=lambda h: _dist(z, h))[:3]:
            add(z, h, "road")
        for z2 in sorted((o for o in zones if o["id"] != z["id"]), key=lambda o: _dist(z, o))[:2]:
            add(z, z2, "road")
    # Referral links: each hospital to its 2 nearest hospitals.
    for h in hospitals:
        for h2 in sorted((o for o in hospitals if o["id"] != h["id"]), key=lambda o: _dist(h, o))[:2]:
            add(h, h2, "referral")
    # Supply links: depot to its assigned hospitals, plus the other depot (cross-depot route).
    by_id = {d["id"]: d for d in depots}
    for h in hospitals:
        add(by_id[h["depot_id"]], h, "supply")
    add(depots[0], depots[1], "supply")
    # Secondary supply routes from each depot to the nearest hospitals of the other depot.
    for d in depots:
        others = [h for h in hospitals if h["depot_id"] != d["id"]]
        for h in sorted(others, key=lambda h: _dist(d, h))[:2]:
            add(d, h, "supply")
    return list(conns.values())


def public_view(network: dict[str, Any]) -> dict[str, Any]:
    """Strip internal layout fields and add derived values for API output."""
    out = copy.deepcopy(network)
    for key in ("hospitals", "zones", "depots"):
        for e in out[key]:
            e["x_km"], e["y_km"] = e.pop("_x", None), e.pop("_y", None)
    for h in out["hospitals"]:
        h["available_beds"] = max(0, h["total_beds"] - h["occupied_beds"])
    return out


class TravelModel:
    """Shortest-path travel times over the connection graph, with disruptions."""

    def __init__(self, network: dict[str, Any]):
        self.network = network
        self.base = nx.Graph()
        for c in network["connections"]:
            self.base.add_edge(c["source"], c["target"], id=c["id"], kind=c["kind"], minutes=c["travel_minutes"])
        self.modifiers: dict[str, float] = {}  # connection id -> multiplier (inf = closed)
        self._cache: dict[str, dict[str, float]] | None = None

    def set_modifiers(self, modifiers: dict[str, float]) -> None:
        if modifiers != self.modifiers:
            self.modifiers = dict(modifiers)
            self._cache = None

    def graph(self, include_supply: bool = True) -> nx.Graph:
        g = nx.Graph()
        for u, v, d in self.base.edges(data=True):
            m = self.modifiers.get(d["id"], 1.0)
            if math.isinf(m):
                continue
            if not include_supply and d["kind"] == "supply":
                continue
            g.add_edge(u, v, id=d["id"], kind=d["kind"], minutes=d["minutes"] * m)
        return g

    def matrix(self) -> dict[str, dict[str, float]]:
        """All-pairs shortest travel minutes on the road + referral network."""
        if self._cache is None:
            g = self.graph(include_supply=False)
            self._cache = {s: dict(d) for s, d in nx.all_pairs_dijkstra_path_length(g, weight="minutes")}
        return self._cache

    def minutes(self, a: str, b: str) -> float:
        return self.matrix().get(a, {}).get(b, math.inf)

    def supply_minutes(self, depot: str, hospital: str) -> float:
        g = self.graph(include_supply=True)
        try:
            return nx.dijkstra_path_length(g, depot, hospital, weight="minutes")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            return math.inf


@lru_cache(maxsize=4)
def _cached_network(seed: int) -> str:
    import json

    return json.dumps(build_network(seed))


def default_network(seed: int = 2026) -> dict[str, Any]:
    import json

    return json.loads(_cached_network(seed))


def criticality(network: dict[str, Any]) -> dict[str, float]:
    """Betweenness centrality on the road/referral graph (used by Red Team and Mobility agents)."""
    tm = TravelModel(network)
    g = tm.graph(include_supply=False)
    return nx.betweenness_centrality(g, weight="minutes", normalized=True)

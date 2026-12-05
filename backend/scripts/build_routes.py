"""Precompute real road geometry between every pair of network locations, for the map only.

Run once (about 5 minutes; the public OSRM demo server allows ~1 request per second):
    python scripts/build_routes.py ../frontend/public/geo/routes.json

The simulation never reads this file: travel times still come from the synthetic road graph.
The geometry only lets the replay draw ambulances on real streets instead of straight lines.
Road data (c) OpenStreetMap contributors, ODbL; routes computed with OSRM.
"""
import json
import sys
import time
import urllib.request
from itertools import combinations
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.simulation.network import default_network  # noqa: E402

OSRM = "https://router.project-osrm.org/route/v1/driving/{a};{b}?overview=full&geometries=geojson"


def simplify(pts, tol=0.00004):
    """Douglas-Peucker in degrees (~4 m); keeps the file small without visible change."""
    if len(pts) < 3:
        return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    n = (dx * dx + dy * dy) ** 0.5 or 1e-12
    i, dmax = 0, 0.0
    for k in range(1, len(pts) - 1):
        x, y = pts[k]
        d = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / n
        if d > dmax:
            i, dmax = k, d
    if dmax <= tol:
        return [pts[0], pts[-1]]
    return simplify(pts[: i + 1], tol)[:-1] + simplify(pts[i:], tol)


def main(out: str) -> None:
    net = default_network()
    nodes = {e["id"]: (e["longitude"], e["latitude"]) for e in net["zones"] + net["hospitals"] + net["depots"]}
    routes = {}
    for a, b in combinations(sorted(nodes), 2):
        url = OSRM.format(a=f"{nodes[a][0]},{nodes[a][1]}", b=f"{nodes[b][0]},{nodes[b][1]}")
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "twincare-route-builder"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    d = json.load(r)
                break
            except Exception as exc:  # noqa: BLE001
                print("retry", a, b, exc)
                time.sleep(3 * (attempt + 1))
        else:
            continue
        rt = d["routes"][0]
        pts = [[round(x, 5), round(y, 5)] for x, y in rt["geometry"]["coordinates"]]
        # anchor both ends on the node itself so markers and route ends meet
        pts = [list(nodes[a])] + simplify(pts) + [list(nodes[b])]
        routes[f"{a}|{b}"] = {"km": round(rt["distance"] / 1000, 2), "c": pts}
        print(a, b, len(pts))
        time.sleep(1.05)
    Path(out).write_text(json.dumps({"attribution": "Road geometry (c) OpenStreetMap contributors, routed with OSRM", "routes": routes}, separators=(",", ":")))
    print("wrote", out, len(routes))


if __name__ == "__main__":
    main(sys.argv[1])

/* Geography for the real-world map.

   The synthetic network is laid out in kilometres and projected onto real coordinates by the
   backend. Here we turn it into map geometry: service districts (Voronoi cells around zone
   centres, clipped to the region) and real road routes between locations, precomputed from
   OpenStreetMap with OSRM (public/geo/routes.json). Routes are for drawing only; travel times in
   the simulation come from the synthetic road graph. */

import { Delaunay } from "d3-delaunay";
import { Leg, VehicleState } from "./playback";
import type { NetworkView } from "./types";

export type LngLat = [number, number];
type RouteRec = { km: number; c: LngLat[] };
export type Route = { pts: LngLat[]; cum: number[]; len: number };

let routesPromise: Promise<Record<string, RouteRec>> | null = null;
export function loadRoutes() {
  routesPromise ??= fetch("/geo/routes.json")
    .then((r) => (r.ok ? r.json() : { routes: {} }))
    .then((d) => d.routes as Record<string, RouteRec>)
    .catch(() => ({}));
  return routesPromise;
}

const R = 6371; // km
function hav(a: LngLat, b: LngLat) {
  const dLat = ((b[1] - a[1]) * Math.PI) / 180, dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function prep(pts: LngLat[]): Route {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hav(pts[i - 1], pts[i]));
  return { pts, cum, len: cum[cum.length - 1] || 1e-9 };
}

/** Road route between two node ids, or a straight segment if none was precomputed. */
export class RouteBook {
  private cache = new Map<string, Route>();
  constructor(private raw: Record<string, RouteRec>, private at: (id: string) => LngLat | undefined) {}
  get(a: string, b: string): Route | null {
    const key = `${a}>${b}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const A = this.at(a), B = this.at(b);
    if (!A || !B) return null;
    let pts: LngLat[];
    if (a === b) pts = [A, B];
    else {
      const fwd = this.raw[`${a}|${b}`], rev = this.raw[`${b}|${a}`];
      pts = fwd ? fwd.c : rev ? [...rev.c].reverse() : [A, B];
    }
    const r = prep(pts);
    this.cache.set(key, r);
    return r;
  }
}

export function along(r: Route, f: number): { p: LngLat; bearing: number; i: number } {
  const d = Math.max(0, Math.min(1, f)) * r.len;
  let lo = 0, hi = r.cum.length - 1;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; if (r.cum[m] <= d) lo = m; else hi = m; }
  const a = r.pts[lo], b = r.pts[Math.min(lo + 1, r.pts.length - 1)];
  const seg = r.cum[lo + 1] - r.cum[lo] || 1e-9;
  const t = Math.max(0, Math.min(1, (d - r.cum[lo]) / seg));
  const p: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const bearing = (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
  return { p, bearing, i: lo };
}

/** The remaining part of a route from fraction f to the end. */
export function remaining(r: Route, f: number): LngLat[] {
  const { p, i } = along(r, f);
  return [p, ...r.pts.slice(i + 1)];
}

/* ------------------------------------------------------------------ vehicles on roads */

export type GeoVehicle = { id: string; p: LngLat; bearing: number; state: VehicleState; from: string; to: string; legEnd: number | null; path: LngLat[] | null; base: string };

const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

export function vehiclesOnRoads(time: number, legsBy: Map<string, Leg[]>, ambulances: NetworkView["ambulances"], book: RouteBook, at: (id: string) => LngLat | undefined): GeoVehicle[] {
  const out: GeoVehicle[] = [];
  const parked = new Map<string, number>();
  for (const a of ambulances) {
    const legs = legsBy.get(a.id) || [];
    let lo = 0, hi = legs.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (legs[mid][1] <= time) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    let state: VehicleState = "available", from = a.base_zone, to = a.base_zone, p = 1, legEnd: number | null = null;
    if (idx >= 0) {
      const [, t0, t1, f, tgt, phase] = legs[idx];
      from = f; to = tgt;
      if (time < t1) { p = t1 > t0 ? (time - t0) / (t1 - t0) : 1; state = phase; legEnd = t1; }
      else { state = phase === "returning" ? "available" : "on_scene"; from = tgt; p = 1; }
    }
    if (state === "available" || state === "on_scene") {
      const c = at(to);
      if (!c) continue;
      // parked vehicles at one place fan out ~250 m apart, so each stays visible when zoomed out
      const n = parked.get(to) || 0;
      parked.set(to, n + 1);
      const ang = (n * 137.5 * Math.PI) / 180, rad = 0.0006 + 0.0022 * Math.sqrt(n);
      out.push({ id: a.id, p: [c[0] + Math.cos(ang) * rad / Math.cos((c[1] * Math.PI) / 180), c[1] + Math.sin(ang) * rad], bearing: 0, state, from, to, legEnd, path: null, base: a.base_zone });
      continue;
    }
    const r = book.get(from, to);
    if (!r) continue;
    const f = ease(p);
    const { p: pos, bearing } = along(r, f);
    out.push({ id: a.id, p: pos, bearing, state, from, to, legEnd, path: remaining(r, f), base: a.base_zone });
  }
  return out;
}

/* ------------------------------------------------------------------ districts */

type XY = [number, number];

function hull(points: XY[]): XY[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: XY[] = [], upper: XY[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Sutherland-Hodgman: clip a polygon by a convex counter-clockwise polygon. */
function clip(subject: XY[], by: XY[]): XY[] {
  let out = subject;
  for (let i = 0; i < by.length && out.length; i++) {
    const A = by[i], B = by[(i + 1) % by.length];
    const inside = (p: XY) => (B[0] - A[0]) * (p[1] - A[1]) - (B[1] - A[1]) * (p[0] - A[0]) >= 0;
    const cut = (p: XY, q: XY): XY => {
      const a1 = q[1] - p[1], b1 = p[0] - q[0], c1 = a1 * p[0] + b1 * p[1];
      const a2 = B[1] - A[1], b2 = A[0] - B[0], c2 = a2 * A[0] + b2 * A[1];
      const det = a1 * b2 - a2 * b1 || 1e-12;
      return [(b2 * c1 - b1 * c2) / det, (a1 * c2 - a2 * c1) / det];
    };
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const P = input[j], Q = input[(j + 1) % input.length];
      if (inside(Q)) { if (!inside(P)) out.push(cut(P, Q)); out.push(Q); }
      else if (inside(P)) out.push(cut(P, Q));
    }
  }
  return out;
}

/** Projection from the network's kilometre grid to longitude/latitude, recovered from any entity. */
export function kmToLngLat(view: NetworkView) {
  const e = view.hospitals[0];
  const lat0 = e.latitude - e.y_km / 110.57;
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180);
  const lon0 = e.longitude - e.x_km / kx;
  return (x: number, y: number): LngLat => [lon0 + x / kx, lat0 + y / 110.57];
}

/** Service districts: Voronoi cells around zone centres, clipped to the region outline. */
export function districts(view: NetworkView): { id: string; ring: LngLat[] }[] {
  const toLL = kmToLngLat(view);
  const all: XY[] = [...view.zones, ...view.hospitals, ...view.depots].map((e) => [e.x_km, e.y_km]);
  const cx = all.reduce((s, p) => s + p[0], 0) / all.length, cy = all.reduce((s, p) => s + p[1], 0) / all.length;
  const grown = hull(all).map(([x, y]): XY => { const d = Math.hypot(x - cx, y - cy) || 1; return [x + ((x - cx) / d) * 1.6, y + ((y - cy) / d) * 1.6]; });
  const outline = hull(grown);
  const xs = grown.map((p) => p[0]), ys = grown.map((p) => p[1]);
  const vor = Delaunay.from(view.zones.map((z): XY => [z.x_km, z.y_km])).voronoi([Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1]);
  return view.zones.map((z, i) => {
    const cell = (vor.cellPolygon(i) || []).slice(0, -1) as XY[];
    const ring = clip(cell, outline).map(([x, y]) => toLL(x, y));
    return { id: z.id, ring: ring.length ? [...ring, ring[0]] : [] };
  });
}

export function regionOutline(view: NetworkView): LngLat[] {
  const toLL = kmToLngLat(view);
  const all: XY[] = [...view.zones, ...view.hospitals, ...view.depots].map((e) => [e.x_km, e.y_km]);
  const cx = all.reduce((s, p) => s + p[0], 0) / all.length, cy = all.reduce((s, p) => s + p[1], 0) / all.length;
  const ring = hull(hull(all).map(([x, y]): XY => { const d = Math.hypot(x - cx, y - cy) || 1; return [x + ((x - cx) / d) * 1.6, y + ((y - cy) / d) * 1.6]; })).map(([x, y]) => toLL(x, y));
  return [...ring, ring[0]];
}

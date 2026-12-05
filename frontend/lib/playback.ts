/* Replay of a recorded simulation in the browser.

   The backend returns one frame per simulated hour (the engine's own snapshots) and the list of
   ambulance legs it logged. Facility and zone state change on the hour, exactly as recorded.
   Vehicle positions between a leg's start and end are interpolated along a straight line;
   that interpolation is the only thing drawn that the engine did not record directly. */

import type { Alert, NetworkView, Summary } from "./types";

export type Frame = {
  t: number;
  network_status: string;
  waiting: number;
  hospitals: Record<string, {
    occupied: number; beds_eff: number; occ_ratio: number; staff: number; staff_limit: number; icu_occ: number; icu_cap: number;
    inventory: Record<string, number>; inventory_ratio: Record<string, number | null>; shortage: string[]; overloaded: boolean;
    status: string; admissions: number; rejections: number; intake_cap: number;
  }>;
  zones: Record<string, { arrivals: number; served: number; unmet: number; demand_rate: number; multiplier: number }>;
  ambulances: Record<string, { status: string; location: string; destination: string | null }>;
  depots: Record<string, { capacity_factor: number; status: string; inventory: Record<string, number> }>;
  closed_links: string[];
  slowed_links: string[];
};

export type Leg = [amb: string, t0: number, t1: number, from: string, to: string, phase: "dispatched" | "transporting" | "returning"];
export type FeedEvent = { t: number; type: string; entity: string | null; detail: string };
export type Disruption = { type: string; targets: string[]; start: number; end: number; severity?: number | null; demand_multiplier?: number | null };

export type Playback = {
  simulation_id: string; scenario_name: string; strategy: string; seed: number; duration: number;
  frames: Frame[]; feed: FeedEvent[]; hourly: ({ t: number } & Record<string, number>)[];
  disruptions: Disruption[]; metrics: Record<string, number> | null; ambulance_legs: Leg[];
};

export function frameAt(pb: Playback, time: number): Frame {
  const i = Math.max(0, Math.min(pb.frames.length - 1, Math.floor(time + 1e-9)));
  return pb.frames[i];
}

/** The network view as it stood at a recorded hour: the same overlay the backend applies. */
export function viewAt(base: NetworkView, f: Frame): NetworkView {
  const closed = new Set(f.closed_links), slowed = new Set(f.slowed_links);
  return {
    ...base,
    hour: f.t,
    waiting: f.waiting,
    network_status: f.network_status,
    hospitals: base.hospitals.map((h) => {
      const s = f.hospitals[h.id];
      if (!s) return h;
      return {
        ...h, occupied_beds: s.occupied, effective_beds: s.beds_eff, available_beds: Math.max(0, s.beds_eff - s.occupied),
        available_staff: s.staff, staff_limit: s.staff_limit, icu_occupied: s.icu_occ, inventory: s.inventory, inventory_ratio: s.inventory_ratio,
        operational_status: s.status, occupancy_ratio: s.occ_ratio, shortage: s.shortage, overloaded: s.overloaded, intake_capacity: s.intake_cap,
        admissions_last_hour: s.admissions, rejections_last_hour: s.rejections,
      };
    }),
    zones: base.zones.map((z) => {
      const s = f.zones[z.id];
      return s ? { ...z, current_demand_rate: s.demand_rate, demand_multiplier: s.multiplier, arrivals_last_hour: s.arrivals, unmet_last_hour: s.unmet, served_last_hour: s.served } : z;
    }),
    ambulances: base.ambulances.map((a) => {
      const s = f.ambulances[a.id];
      return s ? { ...a, availability_status: s.status, current_zone: s.location, destination: s.destination } : a;
    }),
    depots: base.depots.map((d) => {
      const s = f.depots[d.id];
      return s ? { ...d, operational_status: s.status, capacity_factor: s.capacity_factor, inventory: s.inventory } : d;
    }),
    connections: base.connections.map((c) => ({ ...c, status: closed.has(c.id) ? "closed" : slowed.has(c.id) ? "slowed" : "open" })),
    summary: base.summary,
    alerts: [],
  };
}

/** Same definitions as the backend's twin.summary and twin.alerts. */
export function withDerived(v: NetworkView): NetworkView {
  const hs = v.hospitals, zs = v.zones;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const summary: Summary = {
    hospitals: hs.length, zones: zs.length, ambulances: v.ambulances.length, depots: v.depots.length,
    total_beds: sum(hs.map((h) => h.effective_beds ?? h.total_beds)), available_beds: sum(hs.map((h) => h.available_beds)),
    occupied_beds: sum(hs.map((h) => h.occupied_beds)),
    active_ambulances: v.ambulances.filter((a) => a.availability_status !== "available").length,
    available_ambulances: v.ambulances.filter((a) => a.availability_status === "available").length,
    hospital_inventory: Object.fromEntries(["consumables", "critical_kits"].map((r) => [r, Math.round(sum(hs.map((h) => h.inventory[r] || 0)))])),
    depot_inventory: Object.fromEntries(["consumables", "critical_kits"].map((r) => [r, Math.round(sum(v.depots.map((d) => d.inventory[r] || 0)))])),
    demand_rate: Math.round(sum(zs.map((z) => z.current_demand_rate ?? z.demand_rate)) * 100) / 100,
    overloaded_hospitals: hs.filter((h) => h.overloaded).map((h) => h.id), short_hospitals: hs.filter((h) => h.shortage?.length).map((h) => h.id),
    closed_links: v.connections.filter((c) => c.status === "closed").length, network_status: v.network_status,
  };
  const alerts: Alert[] = [];
  for (const h of hs) {
    if (h.operational_status === "critical" || h.operational_status === "offline") alerts.push({ severity: "critical", entity: h.id, kind: "capacity", message: `${h.name} is ${h.operational_status} (${h.occupied_beds}/${h.effective_beds ?? h.total_beds} beds).` });
    else if (h.overloaded) alerts.push({ severity: "warning", entity: h.id, kind: "capacity", message: `${h.name} above 90% safe occupancy (${Math.round((h.occupancy_ratio ?? 0) * 100)}%).` });
    for (const r of h.shortage || []) alerts.push({ severity: "warning", entity: h.id, kind: "supply", message: `${h.name}: ${r.replace("_", " ")} below 25% of par level.` });
  }
  for (const z of zs) if (z.unmet_last_hour) alerts.push({ severity: "warning", entity: z.id, kind: "access", message: `${z.name}: ${z.unmet_last_hour} demand units went unmet in the last simulated hour.` });
  if (summary.active_ambulances >= 0.8 * v.ambulances.length) alerts.push({ severity: "warning", entity: null, kind: "mobility", message: `Ambulance availability reduced: ${summary.active_ambulances} of ${v.ambulances.length} busy.` });
  for (const d of v.depots) if (d.operational_status !== "operational") alerts.push({ severity: "warning", entity: d.id, kind: "supply", message: `${d.name} running at ${Math.round((d.capacity_factor ?? 1) * 100)}% distribution capacity.` });
  const closed = v.connections.filter((c) => c.status === "closed").map((c) => c.id);
  if (closed.length) alerts.push({ severity: "warning", entity: null, kind: "transport", message: `${closed.length} transport links disrupted: ${closed.slice(0, 6).join(", ")}${closed.length > 6 ? "..." : ""}.` });
  alerts.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "critical" ? -1 : 1));
  return { ...v, summary, alerts };
}

export type VehicleState = "available" | "dispatched" | "on_scene" | "transporting" | "returning";
export type Vehicle = { id: string; x: number; y: number; state: VehicleState; from: string; to: string; progress: number; base: string; legEnd: number | null };

export const VEHICLE_LABEL: Record<VehicleState, string> = {
  available: "Available at base", dispatched: "Driving to patient", on_scene: "On scene / waiting for a bed", transporting: "Carrying a patient", returning: "Returning to base",
};

/** Index legs per ambulance once; positions are then looked up per animation frame. */
/** Ambulances not free at `time`, read from the trip log (same rule as the engine: driving out,
    on scene, carrying a patient or returning all count as busy). Changes minute by minute. */
export function busyAt(time: number, legsBy: Map<string, Leg[]>): number {
  let busy = 0;
  for (const legs of legsBy.values()) {
    let lo = 0, hi = legs.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (legs[mid][1] <= time) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx < 0) continue;
    const [, , t1, , , phase] = legs[idx];
    if (time < t1 || phase !== "returning") busy += 1;
  }
  return busy;
}

export function indexLegs(legs: Leg[]): Map<string, Leg[]> {
  const by = new Map<string, Leg[]>();
  for (const l of legs) {
    const arr = by.get(l[0]) || [];
    arr.push(l);
    by.set(l[0], arr);
  }
  for (const arr of by.values()) arr.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  return by;
}

export function vehiclesAt(
  time: number,
  legsBy: Map<string, Leg[]>,
  ambulances: NetworkView["ambulances"],
  coord: (id: string) => [number, number] | undefined,
): Vehicle[] {
  const out: Vehicle[] = [];
  for (const a of ambulances) {
    const legs = legsBy.get(a.id) || [];
    // last leg that started at or before `time`
    let lo = 0, hi = legs.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (legs[mid][1] <= time) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    let state: VehicleState = "available", at = a.base_zone, from = a.base_zone, to = a.base_zone, p = 1, legEnd: number | null = null;
    if (idx >= 0) {
      const [, t0, t1, f, tgt, phase] = legs[idx];
      from = f; to = tgt;
      if (time < t1) {
        p = t1 > t0 ? (time - t0) / (t1 - t0) : 1;
        state = phase;
        legEnd = t1;
      } else {
        at = tgt;
        state = phase === "returning" ? "available" : "on_scene";
        // a returning leg that ended means the vehicle is parked at base
        from = to = tgt;
        p = 1;
      }
    }
    const A = coord(from), B = coord(to) || coord(at);
    if (!A || !B) continue;
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // ease in-out, a vehicle accelerating and braking
    out.push({ id: a.id, x: A[0] + (B[0] - A[0]) * e, y: A[1] + (B[1] - A[1]) * e, state, from, to, progress: p, base: a.base_zone, legEnd });
  }
  return out;
}

/** Simulated time as an operations clock: day 1 starts at 00:00. */
export function clock(time: number) {
  const totalMin = Math.max(0, Math.floor(time * 60 + 1e-6));
  const day = Math.floor(totalMin / 1440) + 1;
  const hh = Math.floor((totalMin % 1440) / 60), mm = totalMin % 60;
  return { day, hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`, tplus: `T+${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}` };
}

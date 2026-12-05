import { describe, expect, it } from "vitest";
import { busyAt, clock, indexLegs, Leg, vehiclesAt, viewAt, withDerived, type Frame } from "@/lib/playback";
import type { NetworkView } from "@/lib/types";

const base = {
  hospitals: [{ id: "H01", name: "Central", total_beds: 100, effective_beds: 100, occupied_beds: 10, available_beds: 90, inventory: { consumables: 50, critical_kits: 5 }, operational_status: "operational", shortage: [], overloaded: false }],
  zones: [{ id: "Z01", name: "North", demand_rate: 2, x_km: 0, y_km: 0 }, { id: "Z02", name: "South", demand_rate: 1, x_km: 10, y_km: 0 }],
  ambulances: [{ id: "A01", base_zone: "Z01", current_zone: "Z01", destination: null, availability_status: "available", capacity: 1 }],
  depots: [{ id: "D01", name: "Depot", operational_status: "operational", capacity_factor: 1, inventory: { consumables: 500, critical_kits: 50 } }],
  connections: [{ id: "C1", source: "Z01", target: "H01", kind: "road", status: "open" }],
  network_status: "normal", hour: 0, waiting: 0, summary: {}, alerts: [],
} as unknown as NetworkView;

const frame: Frame = {
  t: 5, network_status: "critical", waiting: 3,
  hospitals: { H01: { occupied: 95, beds_eff: 100, occ_ratio: 0.95, staff: 10, staff_limit: 40, icu_occ: 2, icu_cap: 4, inventory: { consumables: 5, critical_kits: 1 }, inventory_ratio: { consumables: 0.1 }, shortage: ["consumables"], overloaded: true, status: "critical", admissions: 4, rejections: 2, intake_cap: 6 } },
  zones: { Z01: { arrivals: 7, served: 5, unmet: 2, demand_rate: 3.4, multiplier: 1.7 } },
  ambulances: { A01: { status: "transporting", location: "Z01", destination: "H01" } },
  depots: { D01: { capacity_factor: 0.2, status: "degraded", inventory: { consumables: 100, critical_kits: 10 } } },
  closed_links: ["C1"], slowed_links: [],
};

describe("viewAt / withDerived", () => {
  it("overlays the recorded frame and derives the same alerts the backend would", () => {
    const v = withDerived(viewAt(base, frame));
    expect(v.hour).toBe(5);
    expect(v.hospitals[0].occupied_beds).toBe(95);
    expect(v.hospitals[0].available_beds).toBe(5);
    expect(v.zones[0].unmet_last_hour).toBe(2);
    expect(v.zones[1].unmet_last_hour).toBeUndefined(); // zones without a record keep base values
    expect(v.connections[0].status).toBe("closed");
    expect(v.summary.overloaded_hospitals).toEqual(["H01"]);
    expect(v.summary.closed_links).toBe(1);
    expect(v.alerts[0].severity).toBe("critical"); // critical sorts first
    expect(v.alerts.map((a) => a.kind)).toEqual(expect.arrayContaining(["capacity", "supply", "access", "transport"]));
  });
});

describe("vehiclesAt", () => {
  const coord = (id: string) => ({ Z01: [0, 0], Z02: [100, 0], H01: [50, 50] } as Record<string, [number, number]>)[id];
  const legs: Leg[] = [["A01", 1, 2, "Z01", "Z02", "dispatched"], ["A01", 2, 3, "Z02", "H01", "transporting"], ["A01", 3.5, 4, "H01", "Z01", "returning"]];
  const by = indexLegs(legs);

  it("parks a vehicle at base before its first leg", () => {
    const [v] = vehiclesAt(0.5, by, base.ambulances, coord);
    expect(v.state).toBe("available");
    expect([v.x, v.y]).toEqual([0, 0]);
  });
  it("interpolates along a leg, symmetric at the midpoint", () => {
    const [v] = vehiclesAt(1.5, by, base.ambulances, coord);
    expect(v.state).toBe("dispatched");
    expect(v.x).toBeCloseTo(50);
    expect(v.legEnd).toBe(2);
  });
  it("waits at the hospital between transport and return", () => {
    const [v] = vehiclesAt(3.2, by, base.ambulances, coord);
    expect(v.state).toBe("on_scene");
    expect([v.x, v.y]).toEqual([50, 50]);
  });
  it("is available again after the return leg", () => {
    const [v] = vehiclesAt(5, by, base.ambulances, coord);
    expect(v.state).toBe("available");
    expect([v.x, v.y]).toEqual([0, 0]);
  });
});

describe("clock", () => {
  it("formats simulated time as day and wall time", () => {
    expect(clock(0)).toEqual({ day: 1, hhmm: "00:00", tplus: "T+00:00" });
    expect(clock(35.5)).toEqual({ day: 2, hhmm: "11:30", tplus: "T+35:30" });
  });
});

describe("busyAt", () => {
  it("counts ambulances out from the trip log, minute by minute", () => {
    const legs: Leg[] = [
      ["A1", 1, 1.5, "Z1", "Z2", "dispatched"], ["A1", 1.5, 2, "Z2", "H1", "transporting"], ["A1", 2.2, 2.8, "H1", "Z1", "returning"],
      ["A2", 1.2, 1.4, "Z3", "Z3", "dispatched"],
    ];
    const by = indexLegs(legs);
    expect(busyAt(0.5, by)).toBe(0); // nobody sent yet
    expect(busyAt(1.3, by)).toBe(2); // both driving out
    expect(busyAt(2.1, by)).toBe(2); // A1 handing over at the hospital, A2 on scene
    expect(busyAt(2.5, by)).toBe(2); // A1 returning still counts as out
    expect(busyAt(3, by)).toBe(1); // A1 back at base
  });
});

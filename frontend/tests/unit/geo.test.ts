import { describe, expect, it } from "vitest";
import { along, RouteBook, vehiclesOnRoads, type LngLat } from "@/lib/geo";
import type { Leg } from "@/lib/playback";

const pts: Record<string, LngLat> = { A: [77.6, 12.95], B: [77.62, 12.95], C: [77.62, 12.97] };
const raw = { "A|B": { km: 2.2, c: [pts.A, [77.61, 12.951] as LngLat, pts.B] } };
const book = new RouteBook(raw, (id) => pts[id]);

describe("RouteBook", () => {
  it("returns the stored road route and its reverse", () => {
    const fwd = book.get("A", "B")!, rev = book.get("B", "A")!;
    expect(fwd.pts).toHaveLength(3);
    expect(rev.pts[0]).toEqual(pts.B);
    expect(rev.len).toBeCloseTo(fwd.len, 9);
  });
  it("falls back to a straight segment when no route was precomputed", () => {
    expect(book.get("A", "C")!.pts).toEqual([pts.A, pts.C]);
  });
});

describe("along", () => {
  it("interpolates by distance and clamps to the ends", () => {
    const r = book.get("A", "B")!;
    expect(along(r, 0).p).toEqual(pts.A);
    expect(along(r, 1.5).p).toEqual(pts.B);
    const mid = along(r, 0.5).p;
    expect(mid[0]).toBeGreaterThan(77.605);
    expect(mid[0]).toBeLessThan(77.615);
  });
});

describe("vehiclesOnRoads", () => {
  const legsBy = new Map<string, Leg[]>([["A01", [["A01", 1, 2, "A", "B", "dispatched"]]]]);
  const ambs = [{ id: "A01", base_zone: "A" }] as never;
  it("parks a vehicle before its first leg and drives it along the road during the leg", () => {
    expect(vehiclesOnRoads(0.5, legsBy, ambs, book, (id) => pts[id])[0].state).toBe("available");
    const v = vehiclesOnRoads(1.5, legsBy, ambs, book, (id) => pts[id])[0];
    expect(v.state).toBe("dispatched");
    expect(v.legEnd).toBe(2);
    expect(v.path![v.path!.length - 1]).toEqual(pts.B);
  });
  it("is on scene at the destination once the leg ends", () => {
    const v = vehiclesOnRoads(2.5, legsBy, ambs, book, (id) => pts[id])[0];
    expect(v.state).toBe("on_scene");
    expect(Math.abs(v.p[0] - pts.B[0])).toBeLessThan(0.001);
  });
});

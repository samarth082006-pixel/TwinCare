import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { age, minutesSince, type Threat, threatFeatures } from "@/lib/intel";
import type { NetworkView } from "@/lib/types";
import { Advanced, SimpleOnly, useViewMode, ViewModeProvider } from "@/lib/view-mode";

// Three zones, one hospital and one depot on a small grid near Bengaluru.
const place = (id: string, x: number, y: number) => ({ id, name: id, x_km: x, y_km: y, latitude: 12.9 + y / 110.57, longitude: 77.5 + x / 108.5 });
const view = {
  zones: [place("Z01", 0, 0), place("Z02", 6, 0), place("Z03", 3, 6)],
  hospitals: [place("H01", 2, 2)],
  depots: [place("D01", 5, 4)],
  ambulances: [],
} as unknown as NetworkView;

function threat(geometry: Threat["geometry"], extra: Partial<Threat> = {}): Threat {
  return { id: "t", title: "Test", label: "Test", severity: "high", geometry, impact_radius_km: null, ...extra } as Threat;
}

describe("threatFeatures", () => {
  it("keeps a mapped polygon as an exact area with a label point at its centre", () => {
    const ring = [[77.5, 12.9], [77.6, 12.9], [77.6, 13.0], [77.5, 13.0], [77.5, 12.9]];
    const f = threatFeatures([threat({ type: "Polygon", coordinates: [ring] })], view);
    expect(f.areas.features).toHaveLength(1);
    expect(f.areas.features[0].properties!.est).toBe(0);
    expect(f.points.features).toHaveLength(1);
  });
  it("draws a point with a radius as an estimated circle, never as a mapped boundary", () => {
    const f = threatFeatures([threat({ type: "Point", coordinates: [77.55, 12.95] }, { impact_radius_km: 5 })], view);
    expect(f.areas.features).toHaveLength(1);
    expect(f.areas.features[0].properties!.est).toBe(1);
    const ring = (f.areas.features[0].geometry as GeoJSON.Polygon).coordinates[0];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });
  it("a point without a radius gets no area", () => {
    const f = threatFeatures([threat({ type: "Point", coordinates: [77.55, 12.95] })], view);
    expect(f.areas.features).toHaveLength(0);
    expect(f.points.features).toHaveLength(1);
  });
  it("shades district cells for zone threats and rings facilities for entity threats", () => {
    const z = threatFeatures([threat({ type: "Zones", zone_ids: ["Z01", "Z02"] } as Threat["geometry"])], view);
    expect(z.areas.features).toHaveLength(2);
    const e = threatFeatures([threat({ type: "Entities", ids: ["H01", "NOPE"] } as Threat["geometry"])], view);
    expect(e.areas.features).toHaveLength(1);
    expect(e.points.features).toHaveLength(1);
  });
});

describe("time helpers", () => {
  it("minutesSince returns null without a time", () => {
    expect(minutesSince(null)).toBeNull();
    expect(minutesSince(new Date(Date.now() - 30 * 60000).toISOString())).toBeCloseTo(30, 0);
  });
  it("age gives plain wording", () => {
    expect(typeof age(5)).toBe("string");
    expect(age(null)).toBeTruthy();
  });
});

function Probe() {
  const { setMode } = useViewMode();
  return (
    <>
      <button onClick={() => setMode("advanced")}>adv</button>
      <SimpleOnly><span>simple-only</span></SimpleOnly>
      <Advanced><span>advanced-only</span></Advanced>
    </>
  );
}

describe("view mode", () => {
  beforeEach(() => window.localStorage.clear());
  it("defaults to Simple and remembers Advanced", () => {
    const { unmount } = render(<ViewModeProvider><Probe /></ViewModeProvider>);
    expect(screen.getByText("simple-only")).toBeTruthy();
    expect(screen.queryByText("advanced-only")).toBeNull();
    act(() => screen.getByText("adv").click());
    expect(screen.getByText("advanced-only")).toBeTruthy();
    expect(window.localStorage.getItem("twincare.view")).toBe("advanced");
    unmount();
    render(<ViewModeProvider><Probe /></ViewModeProvider>);
    expect(screen.getByText("advanced-only")).toBeTruthy();
  });
});

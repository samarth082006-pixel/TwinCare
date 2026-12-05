/* Types and helpers for the live-intelligence API (/api/intelligence). */
import type { LngLat } from "./geo";
import { districts } from "./geo";
import type { NetworkView } from "./types";

export type Severity = "low" | "moderate" | "high" | "severe";
export type RiskLevel = "none" | "low" | "moderate" | "high";
export type ExposureClass = "inside" | "near" | "outside";
export type Source = { provider: string; name: string; url?: string | null; record_id?: string | null; updated_at?: string | null };
export type ExposedEntity = { id: string; kind: string; name: string; lat: number; lon: number; distance_km: number | null; distance_to_footprint_km?: number; class: ExposureClass };
export type Effect = { type: string; targets: string[]; severity?: number; demand_multiplier?: number; note?: string };
export type Figure = { label: string; value: number | string; unit: string; how: string };
export type Impact = {
  horizon_hours: number; hours_in_window: number; effects: Effect[]; figures: Figure[]; assumptions: string[]; headline: string;
  extra_patients?: number; beds_lost?: number; added_trip_minutes?: number | null; roads_closed?: boolean; hospitals_supply_dependent?: number; first_shortage_hours?: number | null;
};
export type Exposure = {
  class: ExposureClass; in_region: boolean; distance_to_network_km: number | null; population_exposed: number; zones_exposed: string[];
  summary: Record<string, { inside: number; near: number; total: number }>;
  hospitals: ExposedEntity[]; zones: ExposedEntity[]; depots: ExposedEntity[]; ambulances: ExposedEntity[]; method: string; coordinates_note: string;
};
export type Geometry =
  | { type: "Point"; coordinates: number[] } | { type: "MultiPoint"; coordinates: number[][] } | { type: "Polygon"; coordinates: number[][][] }
  | { type: "Zones"; zone_ids: string[] } | { type: "Entities"; ids: string[] };
export type Threat = {
  id: string; category: "environmental" | "disaster" | "transport" | "infrastructure" | "resource"; subtype: string; label: string;
  title: string; summary: string; nature: "observed" | "forecast" | "official_alert" | "simulated" | "derived";
  geometry: Geometry; footprint: string; impact_radius_km: number | null; detected_at: string; starts_at: string | null; ends_at: string | null;
  severity: Severity; magnitude: { value?: number | null; unit?: string | null; text?: string | null } | null; confidence: "low" | "medium" | "high";
  data_quality: string; status: "active" | "forecast" | "ended" | "monitoring"; sources: Source[]; details: Record<string, unknown>;
  disclaimer?: string | null; merged_ids?: string[];
  freshness?: { state: "fresh" | "stale" | "expired"; fetched_at: string | null; age_minutes: number | null };
  exposure: Exposure; risk: { score: number; level: RiskLevel; lead_time_hours: number; factors: Record<string, number>; formula: string };
  impact: Record<string, Impact>; actions: string[];
};
export type ProviderStatus = {
  id: string; name: string; category: string; homepage: string | null; covers: string; requires_key: string | null; configured: boolean;
  ttl_minutes: number | null; status: string; message?: string | null; error?: string | null; last_attempt?: string | null; last_success?: string | null;
  latency_ms?: number | null; records?: number | null; data_age_minutes?: number | null; freshness?: string | null; fallback?: string | null;
};
export type Sources = { providers: ProviderStatus[]; last_refresh: string | null; offline: boolean; refresh_minutes: number };
export type Projection = {
  threat_id: string; title: string; label: string; subtype: string; category: Threat["category"]; nature: Threat["nature"]; severity: Severity; risk: Threat["risk"];
  confidence: Threat["confidence"]; period: { from: string; to: string }; area: { zones: string[]; population: number; class: ExposureClass };
  facilities: { id: string; name: string; class: ExposureClass; distance_km: number | null }[]; impact: Impact; risk_factors: Record<string, number>;
  sources: Source[]; data_quality: string; assumptions: string[]; actions: string[]; disclaimer?: string | null;
};
export type Forecast = { horizon_hours: number; generated_at: string; projections: Projection[];
  compound: null | { threat_ids: string[]; titles: string[]; extra_patients: number; beds_lost: number; max_added_trip_minutes: number; note: string } };
export type Proposal = {
  id: string; status: "awaiting_approval" | "approved" | "rejected"; created_at: string; horizon_hours: number; name: string;
  threat_ids: string[]; threat_titles: string[]; scenario: { name: string; description: string; category: string; simulation_duration: number;
    disruption_events: { type: string; targets: string[]; severity?: number | null; demand_multiplier?: number | null; start_hour: number; duration_hours: number }[] };
  validation: { valid: boolean; errors: string[]; warnings: string[] }; skipped: string[]; impact: Record<string, Impact>; actions: string[];
  scenario_id?: string; approved_at?: string;
};
export type CommandSummary = {
  generated_at: string; threats_now: number; threats_next: number; highest: Threat | null;
  top_threats: Pick<Threat, "id" | "title" | "label" | "category" | "severity" | "status" | "nature" | "starts_at" | "ends_at" | "risk">[];
  hospitals_at_risk: { id: string; name: string; threats: string[]; score: number }[];
  areas_at_risk: { id: string; name: string; population: number; vulnerability: number; threats: string[] }[];
  resources: Record<string, unknown> & { total_beds: number; available_beds: number; ambulances: number; available_ambulances: number;
    hospital_inventory: Record<string, number>; depot_inventory: Record<string, number>; network_status: string;
    stock_cover: { hospital_id: string; name: string; depot_id: string; resources: Record<string, { stock: number; par: number; hours_of_cover: number | null; hours_to_shortage: number | null }> }[] };
  actions: { action: string; threat: string; threat_id: string }[];
  pending_proposals: { id: string; name: string; created_at: string; horizon_hours: number; threat_titles: string[] }[];
  sources: { id: string; name: string; status: string; freshness?: string | null }[];
};
export type WeatherSummary = {
  current: { t: string; temp: number | null; feels: number | null; rh: number | null; wind: number | null; gust: number | null; precip: number | null; dir: number | null };
  horizons: Record<string, { rain_mm: number | null; max_temp: number | null; max_feels: number | null; max_gust: number | null }>;
  daily: { date: string; min_temp: number | null; max_temp: number | null; rain_mm: number; max_gust: number | null }[];
  hourly: { t: string; temp: number | null; feels: number | null; precip: number | null; wind: number | null; gust: number | null; rh: number | null }[];
  resolution: string; provider_used: string;
};
export type Environment = Record<"weather" | "air_quality" | "river_flood", null | { data: Record<string, unknown>; fetched_at: string; fallback: string | null }>;

export const HORIZONS = [6, 12, 24, 48, 72] as const;

export const SEVERITY: Record<Severity, { label: string; ink: string; bar: string; hex: string }> = {
  low: { label: "Low", ink: "text-ink-2", bar: "bg-ink-3", hex: "#94a3b8" },
  moderate: { label: "Moderate", ink: "text-warn-ink", bar: "bg-warn", hex: "#f2a900" },
  high: { label: "High", ink: "text-serious", bar: "bg-serious", hex: "#f2884a" },
  severe: { label: "Severe", ink: "text-crit-ink", bar: "bg-crit", hex: "#f2545b" },
};
export const RISK: Record<RiskLevel, { label: string; ink: string }> = {
  none: { label: "No expected effect", ink: "text-ink-3" }, low: { label: "Low risk", ink: "text-ink-2" },
  moderate: { label: "Moderate risk", ink: "text-warn-ink" }, high: { label: "High risk", ink: "text-crit-ink" },
};
export const CATEGORY: Record<Threat["category"], string> = {
  environmental: "Weather and environment", disaster: "Disasters", transport: "Roads and transport", infrastructure: "Utilities and facilities", resource: "Supplies",
};
export const NATURE: Record<Threat["nature"], { label: string; note: string }> = {
  observed: { label: "Reported event", note: "Reported by an external monitoring source." },
  forecast: { label: "Forecast", note: "Worked out from a forecast. Not an official warning." },
  official_alert: { label: "Official alert", note: "Issued by an official body." },
  simulated: { label: "Simulated", note: "Entered in TWINCARE to test a what-if. Not a real event." },
  derived: { label: "From network data", note: "Calculated from the synthetic network's own data." },
};
export const EXPOSURE: Record<ExposureClass, { label: string; ink: string }> = {
  inside: { label: "In the affected area", ink: "text-crit-ink" }, near: { label: "Nearby", ink: "text-warn-ink" }, outside: { label: "Outside", ink: "text-ink-3" },
};
export const EFFECT_LABEL: Record<string, string> = {
  heatwave: "More patients (heat)", demand_surge: "More patients", transport_disruption: "Slower or blocked roads",
  infrastructure_disruption: "Fewer usable beds", supply_disruption: "Fewer supply deliveries", workforce_shortage: "Fewer staff",
};

export function when(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "time not given";
  const t = new Date(iso).getTime();
  const h = (t - now) / 3.6e6;
  const abs = Math.abs(h);
  const span = abs < 1 ? `${Math.round(abs * 60)} min` : abs < 48 ? `${Math.round(abs)} h` : `${Math.round(abs / 24)} days`;
  return h >= 0 ? `in ${span}` : `${span} ago`;
}

export function clock(iso: string | null | undefined) {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST";
}

export function age(minutes: number | null | undefined) {
  if (minutes == null) return "never fetched";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.round(minutes)} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

/** A circle as a polygon ring (for point events with an estimated reach). */
function circle(lon: number, lat: number, km: number, n = 64): LngLat[] {
  const out: LngLat[] = [];
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    out.push([lon + (km * Math.cos(a)) / kx, lat + (km * Math.sin(a)) / 110.57]);
  }
  return out;
}

/** Map overlay for threats: footprints (fill + outline) and markers. */
export function threatFeatures(threats: Threat[], view: NetworkView) {
  const cells = new Map(districts(view).map((d) => [d.id, d.ring]));
  const where = new Map<string, LngLat>([...view.zones, ...view.hospitals, ...view.depots].map((e) => [e.id, [e.longitude, e.latitude]]));
  const areas: GeoJSON.Feature[] = [];
  const points: GeoJSON.Feature[] = [];
  for (const t of threats) {
    const props = { id: t.id, c: SEVERITY[t.severity].hex, est: 0, title: t.title, label: t.label };
    const g = t.geometry;
    if (g.type === "Polygon") {
      areas.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: g.coordinates } });
      const ring = g.coordinates[0];
      points.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [ring.reduce((a, c) => a + c[0], 0) / ring.length, ring.reduce((a, c) => a + c[1], 0) / ring.length] } });
    } else if (g.type === "Point" || g.type === "MultiPoint") {
      const pts = g.type === "Point" ? [g.coordinates] : g.coordinates;
      for (const p of pts) {
        if (t.impact_radius_km) areas.push({ type: "Feature", properties: { ...props, est: 1 }, geometry: { type: "Polygon", coordinates: [circle(p[0], p[1], t.impact_radius_km)] } });
        points.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [p[0], p[1]] } });
      }
    } else {
      const ids = g.type === "Zones" ? g.zone_ids : g.ids;
      for (const id of ids) {
        const ring = cells.get(id);
        if (ring) areas.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [ring] } });
        else if (where.get(id)) {
          const [lon, lat] = where.get(id)!;
          areas.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [circle(lon, lat, 0.7)] } });
          points.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [lon, lat] } });
        }
      }
    }
  }
  return { areas: { type: "FeatureCollection" as const, features: areas }, points: { type: "FeatureCollection" as const, features: points } };
}

/** Minutes since an ISO time, or null. Kept outside components so render stays pure. */
export function minutesSince(iso?: string | null): number | null {
  return iso ? (Date.now() - new Date(iso).getTime()) / 60000 : null;
}

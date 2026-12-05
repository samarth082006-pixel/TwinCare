"use client";

/* The digital twin on a real street map.

   Basemap: OpenStreetMap vector tiles from OpenFreeMap (no key), with 3D buildings when zoomed in.
   Over it: service districts shaded by pressure, hospitals with live occupancy rings, supply
   depots, disrupted road links drawn along the actual streets, and every ambulance driving its
   logged trips along real roads. Vehicles are redrawn from the shared replay clock outside React,
   so playback stays smooth. */

import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoJSONSource, Map as MLMap, Marker } from "maplibre-gl";
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Filters, Selection } from "@/components/network-graph";
import type { threatFeatures } from "@/lib/intel";
import { shortName } from "@/components/network-graph";
import { districts, GeoVehicle, LngLat, loadRoutes, regionOutline, RouteBook, vehiclesOnRoads } from "@/lib/geo";
import type { Leg, VehicleState } from "@/lib/playback";
import type { NetworkView } from "@/lib/types";
import type { Clock } from "@/lib/use-playback";

export type Basemap = "day" | "night";
const STYLE: Record<Basemap, string> = {
  day: "https://tiles.openfreemap.org/styles/liberty",
  night: "https://tiles.openfreemap.org/styles/dark",
};

export const VEHICLE_HEX: Record<VehicleState, string> = {
  available: "#64748b", dispatched: "#f2a900", on_scene: "#f97316", transporting: "#e5484d", returning: "#3b82f6",
};
const STATUS_HEX: Record<string, string> = { operational: "#16a34a", strained: "#f2a900", degraded: "#f97316", critical: "#e5484d", offline: "#e5484d" };

const FONT = ["Noto Sans Regular"];
const FONT_B = ["Noto Sans Bold"];

type Props = {
  view: NetworkView;
  selection?: Selection;
  onSelect?: (s: Selection) => void;
  filters: Filters;
  focus?: { id: string; n: number } | null;
  clock?: Clock;
  legsBy?: Map<string, Leg[]>;
  basemap?: Basemap;
  tilt?: boolean;
  follow?: boolean;
  compact?: boolean;
  /** Fixed camera tilt in degrees for compact maps (a static 3D view). */
  pitch?: number;
  /** Threat footprints and markers (see lib/intel threatFeatures). */
  hazards?: ReturnType<typeof threatFeatures> | null;
  /** Road routes to draw, as [lon, lat] lines. */
  routes?: { coordinates: number[][]; color: string; dashed?: boolean }[];
  /** Extra reference points (e.g. a chosen location, real facilities). */
  marks?: { lon: number; lat: number; color: string; label?: string; r?: number }[];
  className?: string;
  children?: ReactNode;
};

export function TwinMap({ view, selection = null, onSelect, filters, focus, clock, legsBy, basemap = "night", tilt = true, follow = false, compact = false, pitch, hazards, routes, marks, className, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markers = useRef(new Map<string, Marker>());
  const [styleRev, setStyleRev] = useState(0);
  const [raw, setRaw] = useState<Record<string, { km: number; c: LngLat[] }> | null>(null);
  const onSelectRef = useRef(onSelect);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  const basemapRef = useRef(basemap);
  useEffect(() => { basemapRef.current = basemap; }, [basemap]);

  const at = useMemo(() => {
    const m = new Map<string, LngLat>();
    for (const e of [...view.zones, ...view.hospitals, ...view.depots]) m.set(e.id, [e.longitude, e.latitude]);
    return (id: string) => m.get(id);
  }, [view.zones, view.hospitals, view.depots]);
  const book = useMemo(() => (raw ? new RouteBook(raw, at) : null), [raw, at]);
  const cells = useMemo(() => districts(view), [view]);
  const outline = useMemo(() => regionOutline(view), [view]);

  useEffect(() => { let live = true; loadRoutes().then((r) => { if (live) setRaw(r); }); return () => { live = false; }; }, []);

  // ---- create the map once
  useEffect(() => {
    let disposed = false;
    let map: MLMap | null = null;
    (async () => {
      const ml = await import("maplibre-gl");
      if (disposed || !box.current) return;
      ml.setWorkerUrl("/vendor/maplibre-gl-worker.mjs");
      const pts = [...view.zones, ...view.hospitals, ...view.depots].map((e) => [e.longitude, e.latitude] as LngLat);
      const lngs = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
      const m0 = new ml.Map({
        container: box.current, style: STYLE[basemap], attributionControl: { compact: true },
        bounds: [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
        fitBoundsOptions: { padding: compact ? 20 : { top: 90, bottom: 200, left: 370, right: 410 } },
        pitch: pitch ?? (tilt && !compact ? 40 : 0), maxPitch: 70, interactive: true, dragRotate: !compact, cooperativeGestures: compact,
      });
      map = m0;
      if (!compact) m0.addControl(new ml.NavigationControl({ visualizePitch: true }), "bottom-right");
      m0.on("style.load", () => { installLayers(m0, basemapRef); setStyleRev((n) => n + 1); });
      const pick = (e: { point: { x: number; y: number }; originalEvent: Event }) => {
        const m = map!;
        const layers = ["tw-vehicles", "tw-zone-fill"].filter((l) => m.getLayer(l));
        const f = m.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers });
        const v = f.find((x) => x.layer.id === "tw-vehicles"), z = f.find((x) => x.layer.id === "tw-zone-fill");
        if (v) onSelectRef.current?.({ kind: "ambulance", id: String(v.properties.id) });
        else if (z) onSelectRef.current?.({ kind: "zone", id: String(z.properties.id) });
        else onSelectRef.current?.(null);
      };
      // Zoomed out, facility labels would collide: show them only on hover, selection or trouble.
      const far = () => box.current?.classList.toggle("tw-far", m0.getZoom() < 12.4);
      m0.on("zoom", far);
      m0.on("load", far);
      m0.once("idle", far);
      far();
      m0.on("click", pick);
      m0.on("mousemove", (e) => {
        const m = map!;
        const layers = ["tw-vehicles", "tw-zone-fill"].filter((l) => m.getLayer(l));
        m.getCanvas().style.cursor = m.queryRenderedFeatures(e.point, { layers }).length ? "pointer" : "";
      });
      mapRef.current = m0;
    })();
    const mk = markers.current;
    return () => {
      disposed = true;
      mk.forEach((m) => m.remove());
      mk.clear();
      map?.remove();
      mapRef.current = null;
    };
    // the map is created once; later prop changes are applied by the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- basemap and tilt
  const appliedStyle = useRef<Basemap>(basemap); // the style the map was created with
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedStyle.current === basemap) return;
    appliedStyle.current = basemap;
    map.setStyle(STYLE[basemap]);
  }, [basemap, styleRev]);
  useEffect(() => { mapRef.current?.easeTo({ pitch: pitch ?? (tilt && !compact ? 50 : 0), duration: 600 }); }, [tilt, compact, pitch]);


  // ---- hourly state: districts, links, facility markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleRev || !map.getSource("tw-zones")) return;
    const zoneById = new Map(view.zones.map((z) => [z.id, z]));
    const vis = filters.kinds.zone;
    (map.getSource("tw-zones") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: vis ? cells.filter((c) => c.ring.length).map((c) => {
        const z = zoneById.get(c.id)!;
        const mult = z.demand_multiplier ?? 1, unmet = z.unmet_last_hour ?? 0;
        const p = filters.shade === "vulnerability" ? z.vulnerability_score : Math.min(1, Math.max(0, (mult - 1) / 1.2) * 0.7 + Math.min(1, unmet / 3) * 0.6);
        const sub = [mult > 1.01 ? `×${mult.toFixed(1)} demand` : "", unmet ? `${unmet} unmet` : ""].filter(Boolean).join(" · ");
        return { type: "Feature" as const, properties: { id: c.id, name: z.name, sub: sub ? `\n${sub}` : "", p, sel: selection?.kind === "zone" && selection.id === c.id }, geometry: { type: "Polygon" as const, coordinates: [c.ring] } };
      }) : [],
    });
    (map.getSource("tw-outline") as GeoJSONSource).setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: outline } });

    // links: disruptions always; supply/referral if asked; the selected facility's road links
    const feats: GeoJSON.Feature[] = [];
    if (book) {
      const selId = selection && selection.kind !== "ambulance" ? selection.id : null;
      for (const c of view.connections) {
        const k = c.status === "closed" ? "closed" : c.status === "slowed" ? "slowed" : c.kind === "supply" && filters.links.supply ? "supply" : c.kind === "referral" && filters.links.referral ? "referral"
          : c.kind === "road" && selId && (c.source === selId || c.target === selId) ? "sel" : null;
        if (!k) continue;
        const r = book.get(c.source, c.target);
        if (r) feats.push({ type: "Feature", properties: { k }, geometry: { type: "LineString", coordinates: r.pts } });
      }
    }
    (map.getSource("tw-links") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });

    // facility markers (DOM, so they can carry the occupancy ring and stay crisp)
    void (async () => {
      const ml = await import("maplibre-gl");
      const seen = new Set<string>();
      const place = (id: string, ll: LngLat, html: string, label: string, kind: "hospital" | "depot", show: boolean, alert = false) => {
        if (!show) return;
        seen.add(id);
        let m = markers.current.get(id);
        if (!m) {
          const el = document.createElement("button");
          el.type = "button";
          el.addEventListener("click", (e) => { e.stopPropagation(); onSelectRef.current?.({ kind, id }); });
          m = new ml.Marker({ element: el, anchor: "center" }).setLngLat(ll).addTo(map);
          markers.current.set(id, m);
        }
        const el = m!.getElement();
        // keep MapLibre's own marker classes; only toggle ours
        el.classList.add("tw-marker", `tw-${kind}`);
        el.classList.toggle("is-selected", selection?.id === id && selection.kind === kind);
        el.classList.toggle("is-compact", compact);
        el.classList.toggle("is-alert", alert);
        el.setAttribute("aria-label", label);
        el.innerHTML = html;
      };
      for (const h of view.hospitals) {
        const beds = h.effective_beds ?? h.total_beds, occ = Math.min(1, h.occupied_beds / Math.max(1, beds));
        const col = STATUS_HEX[h.operational_status] || "#16a34a";
        const show = filters.kinds.hospital && (filters.status === "all" || h.operational_status !== "operational") && (filters.capacity === "all" || occ >= 0.85);
        const r = 15, C = 2 * Math.PI * r;
        const ring = `<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}" fill="#fff" stroke="#e2e8f0" stroke-width="4"/><circle cx="20" cy="20" r="${r}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(occ * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 20 20)"/><path d="M17.5 12h5v5.5H28v5h-5.5V28h-5v-5.5H12v-5h5.5z" fill="${h.operational_status === "operational" ? "#dc2626" : col}"/></svg>`;
        const crit = h.operational_status === "critical" || h.operational_status === "offline";
        place(h.id, [h.longitude, h.latitude], `${crit ? '<span class="tw-pulse"></span>' : ""}${ring}${compact ? "" : `<span class="tw-tag"><b class="tw-full">${esc(h.name)}</b><b class="tw-short">${esc(shortName(h.name))}</b><span><i style="background:${col}"></i>${Math.round(occ * 100)}% · ${h.occupied_beds}/${beds} beds${h.operational_status !== "operational" ? ` · ${h.operational_status}` : ""}</span></span>`}`,
          `${h.name}, ${Math.round(occ * 100)}% occupied, ${h.operational_status}`, "hospital", show, h.operational_status !== "operational");
      }
      for (const d of view.depots) {
        const bad = d.operational_status !== "operational";
        place(d.id, [d.longitude, d.latitude], `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><rect x="3" y="3" width="24" height="24" rx="6" fill="#fff" stroke="${bad ? "#f97316" : "#8b5cf6"}" stroke-width="3"/><path d="M9 12.5 15 9l6 3.5v6L15 22l-6-3.5z M9 12.5l6 3.5 6-3.5 M15 16v6" fill="none" stroke="${bad ? "#f97316" : "#8b5cf6"}" stroke-width="1.6" stroke-linejoin="round"/></svg>${compact ? "" : `<span class="tw-tag"><b class="tw-full">${esc(d.name.replace(" Medical Supply", ""))}</b><b class="tw-short">${esc(d.name.replace(" Medical Supply", ""))}</b><span>${bad ? `<i style="background:#f97316"></i>${Math.round((d.capacity_factor ?? 1) * 100)}% capacity` : "Supply depot"}</span></span>`}`,
          `${d.name}${bad ? `, ${Math.round((d.capacity_factor ?? 1) * 100)}% capacity` : ""}`, "depot", filters.kinds.depot, bad);
      }
      for (const [id, m] of markers.current) if (!seen.has(id)) { m.remove(); markers.current.delete(id); }
    })();
  }, [view, filters, selection, cells, outline, book, styleRev, compact]);

  // ---- vehicles, redrawn from the clock
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleRev || !book || !map.getSource("tw-vehicles")) return;
    const vsrc = map.getSource("tw-vehicles") as GeoJSONSource, psrc = map.getSource("tw-paths") as GeoJSONSource;
    const selId = selection?.kind === "ambulance" ? selection.id : null;
    const show = filters.kinds.ambulance;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const vs: GeoVehicle[] = show && clock && legsBy
        ? vehiclesOnRoads(clock.time, legsBy, view.ambulances, book, at)
        : show ? view.ambulances.map((a) => ({ id: a.id, p: at(a.current_zone) || [0, 0], bearing: 0, state: (a.availability_status === "available" ? "available" : "dispatched") as VehicleState, from: a.current_zone, to: a.destination || a.current_zone, legEnd: null, path: null, base: a.base_zone })) : [];
      if (!(clock && legsBy)) spreadStacked(vs);
      vsrc.setData({ type: "FeatureCollection", features: vs.map((v) => ({ type: "Feature", properties: { id: v.id, s: v.state, c: VEHICLE_HEX[v.state], sel: v.id === selId }, geometry: { type: "Point", coordinates: v.p } })) });
      psrc.setData({ type: "FeatureCollection", features: vs.filter((v) => v.path && v.path.length > 1).map((v) => ({ type: "Feature", properties: { c: VEHICLE_HEX[v.state], sel: v.id === selId }, geometry: { type: "LineString", coordinates: v.path! } })) });
      if (follow && selId) { const me = vs.find((v) => v.id === selId); if (me) map.jumpTo({ center: me.p }); }
    };
    draw();
    const unsub = clock?.subscribe(() => { if (!raf) raf = requestAnimationFrame(draw); });
    return () => { unsub?.(); cancelAnimationFrame(raf); };
  }, [clock, legsBy, view.ambulances, book, at, selection, filters.kinds.ambulance, follow, styleRev]);

  // ---- fly to a searched entity
  const lastFocus = useRef<number | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus || focus.n === lastFocus.current) return;
    lastFocus.current = focus.n;
    let target = at(focus.id);
    if (!target && /^A\d/.test(focus.id)) {
      const src = map.getSource("tw-vehicles") as GeoJSONSource | undefined;
      const a = view.ambulances.find((x) => x.id === focus.id);
      target = a ? at(a.current_zone) : undefined;
      void src;
    }
    if (target) map.flyTo({ center: target, zoom: Math.max(map.getZoom(), 14), duration: 900, essential: true });
  }, [focus, at, view.ambulances]);

  // ---- overlays: threats, routes, reference points
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleRev || !map.getSource("tw-hz-area")) return;
    const empty = { type: "FeatureCollection" as const, features: [] };
    (map.getSource("tw-hz-area") as GeoJSONSource).setData(hazards?.areas || empty);
    (map.getSource("tw-hz-pt") as GeoJSONSource).setData(hazards?.points || empty);
    (map.getSource("tw-routes") as GeoJSONSource).setData({ type: "FeatureCollection", features: (routes || []).map((r, i) => ({
      type: "Feature", properties: { c: r.color, d: r.dashed ? 1 : 0, i }, geometry: { type: "LineString", coordinates: r.coordinates } })) });
    (map.getSource("tw-marks") as GeoJSONSource).setData({ type: "FeatureCollection", features: (marks || []).map((m) => ({
      type: "Feature", properties: { c: m.color, l: m.label || "", r: m.r ?? 6 }, geometry: { type: "Point", coordinates: [m.lon, m.lat] } })) });
  }, [hazards, routes, marks, styleRev]);

  return (
    <div className={`overflow-hidden ${className || "relative"}`}>
      <div ref={box} className="h-full w-full" />
      {children}
    </div>
  );
}

function installLayers(map: MLMap, basemapRef: { current: Basemap }) {
    const night = basemapRef.current === "night";
  const empty = { type: "FeatureCollection" as const, features: [] };
  const beforeLabels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  const add = (id: string) => { if (!map.getSource(id)) map.addSource(id, { type: "geojson", data: empty }); };
  ["tw-zones", "tw-outline", "tw-links", "tw-vehicles", "tw-paths", "tw-hz-area", "tw-hz-pt", "tw-routes", "tw-marks"].forEach(add);
  if (!map.getLayer("tw-zone-fill")) {
    map.addLayer({ id: "tw-zone-fill", type: "fill", source: "tw-zones", paint: {
      "fill-color": ["interpolate", ["linear"], ["get", "p"], 0, night ? "#64748b" : "#94a3b8", 0.3, "#f2a900", 1, "#e5484d"],
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 11, ["interpolate", ["linear"], ["get", "p"], 0, 0.03, 0.3, 0.1, 1, 0.26], 14, ["*", 0.3, ["interpolate", ["linear"], ["get", "p"], 0, 0.03, 0.3, 0.1, 1, 0.26]]],
    } }, beforeLabels);
    map.addLayer({ id: "tw-zone-line", type: "line", source: "tw-zones", paint: {
      "line-color": night ? "#cbd5e1" : "#334155", "line-opacity": ["case", ["get", "sel"], 0.9, 0.28], "line-width": ["case", ["get", "sel"], 2.5, 1],
    } }, beforeLabels);
    map.addLayer({ id: "tw-outline", type: "line", source: "tw-outline", paint: { "line-color": night ? "#e2e8f0" : "#0f172a", "line-opacity": 0.5, "line-width": 1.5, "line-dasharray": [3, 2] } }, beforeLabels);
    map.addLayer({ id: "tw-links", type: "line", source: "tw-links", layout: { "line-cap": "round", "line-join": "round" }, paint: {
      "line-color": ["match", ["get", "k"], "closed", "#e5484d", "slowed", "#f2a900", "supply", "#8b5cf6", "referral", "#0ea5b7", "#2563eb"],
      "line-width": ["match", ["get", "k"], "closed", 5, "slowed", 4, 2.5],
      "line-opacity": ["match", ["get", "k"], "sel", 0.75, 0.9],
      "line-dasharray": ["match", ["get", "k"], "closed", ["literal", [1, 1.2]], ["literal", [1, 0]]],
    } });
    map.addLayer({ id: "tw-paths", type: "line", source: "tw-paths", layout: { "line-cap": "round", "line-join": "round" }, paint: {
      "line-color": ["get", "c"], "line-width": ["case", ["get", "sel"], 4, 2], "line-opacity": ["case", ["get", "sel"], 0.95, 0.45],
    } });
    map.addLayer({ id: "tw-hz-fill", type: "fill", source: "tw-hz-area", paint: { "fill-color": ["get", "c"], "fill-opacity": ["case", ["==", ["get", "est"], 1], 0.08, 0.16] } }, beforeLabels);
    map.addLayer({ id: "tw-hz-line", type: "line", source: "tw-hz-area", paint: {
      "line-color": ["get", "c"], "line-width": 2, "line-opacity": 0.85, "line-dasharray": ["case", ["==", ["get", "est"], 1], ["literal", [2, 2]], ["literal", [1, 0]]] } });
    map.addLayer({ id: "tw-routes", type: "line", source: "tw-routes", layout: { "line-cap": "round", "line-join": "round" }, paint: {
      "line-color": ["get", "c"], "line-width": 4, "line-opacity": 0.9, "line-dasharray": ["case", ["==", ["get", "d"], 1], ["literal", [1.5, 1.5]], ["literal", [1, 0]]] } });
    map.addLayer({ id: "tw-hz-pt", type: "circle", source: "tw-hz-pt", paint: {
      "circle-radius": 7, "circle-color": ["get", "c"], "circle-stroke-color": night ? "#0b1017" : "#ffffff", "circle-stroke-width": 2.5 } });
    map.addLayer({ id: "tw-marks", type: "circle", source: "tw-marks", paint: {
      "circle-radius": ["get", "r"], "circle-color": ["get", "c"], "circle-stroke-color": night ? "#0b1017" : "#ffffff", "circle-stroke-width": 2 } });
    map.addLayer({ id: "tw-marks-label", type: "symbol", source: "tw-marks", filter: ["!=", ["get", "l"], ""], layout: {
      "text-field": ["get", "l"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.2], "text-anchor": "top", "text-optional": true,
    }, paint: { "text-color": night ? "#e2e8f0" : "#1e293b", "text-halo-color": night ? "#0b1017" : "#ffffff", "text-halo-width": 1.4 } });
    map.addLayer({ id: "tw-zone-label", type: "symbol", source: "tw-zones", layout: {
      "text-field": ["format", ["get", "name"], { "text-font": ["literal", FONT_B], "font-scale": 1 }, ["get", "sub"], { "text-font": ["literal", FONT], "font-scale": 0.85 }],
      "text-size": 12, "text-anchor": "center", "text-allow-overlap": false, "text-variable-anchor": ["center", "top", "bottom"], "symbol-placement": "point",
    }, paint: { "text-color": night ? "#e2e8f0" : "#1e293b", "text-halo-color": night ? "#0b1017" : "#ffffff", "text-halo-width": 1.6, "text-opacity": 0.9 } });
    map.addLayer({ id: "tw-vehicles-halo", type: "circle", source: "tw-vehicles", filter: ["any", ["get", "sel"], ["==", ["get", "s"], "transporting"]], paint: {
      "circle-radius": ["case", ["get", "sel"], 16, 11], "circle-color": ["get", "c"], "circle-opacity": 0.22, "circle-blur": 0.4,
    } });
    map.addLayer({ id: "tw-vehicles", type: "circle", source: "tw-vehicles", paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, ["case", ["get", "sel"], 7, 5], 13, ["case", ["get", "sel"], 9, 6.5], 16, ["case", ["get", "sel"], 12, 9]],
      "circle-color": ["get", "c"], "circle-stroke-color": "#ffffff", "circle-stroke-width": ["case", ["get", "sel"], 3, 2],
    } });
    map.addLayer({ id: "tw-vehicle-label", type: "symbol", source: "tw-vehicles", filter: ["any", ["get", "sel"], [">=", ["zoom"], 14]], layout: {
      "text-field": ["get", "id"], "text-font": FONT_B, "text-size": 11, "text-offset": [0, 1.3], "text-anchor": "top", "text-allow-overlap": true,
    }, paint: { "text-color": night ? "#f8fafc" : "#0f172a", "text-halo-color": night ? "#0b1017" : "#ffffff", "text-halo-width": 1.5 } });
  }
}

/** Without a replay, ambulances at the same base would draw as one dot: set them side by side (~250 m apart). */
function spreadStacked(vs: { p: [number, number] | number[] }[]) {
  const groups = new Map<string, number[]>();
  vs.forEach((v, i) => {
    const k = `${v.p[0].toFixed(5)},${v.p[1].toFixed(5)}`;
    groups.set(k, [...(groups.get(k) || []), i]);
  });
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    idx.forEach((i, n) => {
      const off = (n - (idx.length - 1) / 2) * 0.0024;
      vs[i].p = [vs[i].p[0] + off, vs[i].p[1]];
    });
  }
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

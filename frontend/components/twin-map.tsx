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
  available: "#16a34a", dispatched: "#f2a900", on_scene: "#f97316", transporting: "#e5484d", returning: "#3b82f6",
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
  className?: string;
  children?: ReactNode;
};

export function TwinMap({ view, selection = null, onSelect, filters, focus, clock, legsBy, basemap = "night", tilt = true, follow = false, compact = false, pitch, className, children }: Props) {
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
        fitBoundsOptions: { padding: compact || box.current.clientWidth < 1024 ? 20 : { top: 90, bottom: 200, left: 370, right: 410 } },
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
        // A small hospital building with a badge on top: patients in beds, coloured by how full it is.
        const crit0 = h.operational_status === "critical" || h.operational_status === "offline";
        const badge = crit0 ? "#e5484d" : occ >= 0.9 ? "#f97316" : occ >= 0.75 ? "#e0a100" : "#16a34a";
        const lit = Math.round(occ * 6); // windows lit by occupancy, out of 6
        const win = [0, 1, 2, 3, 4, 5].map((i) => `<rect x="${12.5 + (i % 3) * 7}" y="${i < 3 ? 22 : 29}" width="4" height="4" rx="0.8" fill="${i < lit ? "#fcd34d" : "#cbd5e1"}"/>`).join("");
        const building = `<span class="tw-bldg"><span class="tw-count" style="background:${badge}">${h.occupied_beds}</span><svg width="44" height="46" viewBox="0 0 44 46" aria-hidden="true">`
          + `<ellipse cx="22" cy="43" rx="17" ry="2.6" fill="rgb(2 6 16 / 0.45)"/>`
          + `<rect x="8" y="17" width="28" height="25" rx="2" fill="#f8fafc" stroke="#1e293b" stroke-width="1.2"/>`
          + `<rect x="8" y="17" width="28" height="3.2" rx="1.2" fill="${col}"/>`
          + `<rect x="15" y="6" width="14" height="12" rx="1.6" fill="#f8fafc" stroke="#1e293b" stroke-width="1.2"/>`
          + `<path d="M20.6 8.4h2.8v2.6H26v2.8h-2.6v2.6h-2.8v-2.6H18v-2.8h2.6z" fill="#dc2626"/>`
          + win + `<rect x="19" y="35" width="6" height="7" rx="1" fill="#334155"/></svg></span>`;
        const crit = h.operational_status === "critical" || h.operational_status === "offline";
        // A soft glow under busy hospitals: amber when nearly full, red when critical or offline.
        const glow = crit ? "#f2545b" : occ >= 0.9 ? "#f2884a" : occ >= 0.75 ? "#f0b13c" : null;
        place(h.id, [h.longitude, h.latitude], `${glow ? `<span class="tw-glow" style="--g:${glow}"></span>` : ""}${crit ? '<span class="tw-pulse"></span>' : ""}${building}${compact ? "" : `<span class="tw-tag"><b class="tw-full">${esc(h.name)}</b><b class="tw-short">${esc(shortName(h.name))}</b><span><i style="background:${col}"></i>${Math.round(occ * 100)}% · ${h.occupied_beds}/${beds} beds${h.operational_status !== "operational" ? ` · ${h.operational_status}` : ""}</span></span>`}`,
          `${h.name}: ${h.occupied_beds} patients in ${beds} beds, ${Math.round(occ * 100)}% full, ${h.operational_status}`, "hospital", show, h.operational_status !== "operational");
      }
      for (const d of view.depots) {
        const bad = d.operational_status !== "operational";
        place(d.id, [d.longitude, d.latitude], `<span class="tw-bldg"><svg width="48" height="38" viewBox="0 0 48 38" aria-hidden="true">`
          + `<ellipse cx="24" cy="35" rx="20" ry="2.4" fill="rgb(2 6 16 / 0.45)"/>`
          + `<path d="M5 14 24 5l19 9v20H5z" fill="#f1f5f9" stroke="#1e293b" stroke-width="1.2" stroke-linejoin="round"/>`
          + `<path d="M5 14 24 5l19 9" fill="none" stroke="${bad ? "#f97316" : "#8b5cf6"}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"/>`
          + `<rect x="15" y="18" width="18" height="16" rx="1" fill="#64748b"/>`
          + `<path d="M15 21.5h18M15 25h18M15 28.5h18" stroke="#94a3b8" stroke-width="1"/>`
          + `<rect x="7.5" y="26" width="5.5" height="5" rx="0.6" fill="#d97706" stroke="#78350f" stroke-width="0.6"/>`
          + `<rect x="35" y="26" width="5.5" height="5" rx="0.6" fill="#d97706" stroke="#78350f" stroke-width="0.6"/>`
          + `<rect x="35.8" y="21.4" width="4" height="4.6" rx="0.6" fill="#f59e0b" stroke="#78350f" stroke-width="0.6"/>`
          + `</svg></span>${compact ? "" : `<span class="tw-tag"><b class="tw-full">${esc(d.name.replace(" Medical Supply", ""))}</b><b class="tw-short">${esc(d.name.replace(" Medical Supply", ""))}</b><span>${bad ? `<i style="background:#f97316"></i>${Math.round((d.capacity_factor ?? 1) * 100)}% capacity` : "Supply depot"}</span></span>`}`,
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
      vsrc.setData({ type: "FeatureCollection", features: vs.map((v) => ({ type: "Feature", properties: { id: v.id, s: v.state, c: VEHICLE_HEX[v.state], w: VEHICLE_WORD[v.state], sel: v.id === selId }, geometry: { type: "Point", coordinates: v.p } })) });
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

  return (
    <div className={`overflow-hidden ${className || "relative"}`}>
      <div ref={box} className="h-full w-full" />
      {children}
    </div>
  );
}

const VEHICLE_WORD: Record<VehicleState, string> = { available: "Free", dispatched: "To patient", on_scene: "On scene", transporting: "With patient", returning: "Returning" };

/** Ambulance sprites, one per state: a white van with a red stripe and cross, and a roof light in
    the state's colour (green = free). Drawn on a canvas so they are ready before the layer uses them. */
function addAmbulanceImages(map: MLMap) {
  const S = 2, W = 34, H = 26; // logical px, drawn at 2x
  for (const [state, hex] of Object.entries(VEHICLE_HEX)) {
    const id = `amb-${state}`;
    if (map.hasImage(id)) continue;
    const c = document.createElement("canvas");
    c.width = W * S; c.height = H * S;
    const g = c.getContext("2d");
    if (!g) continue;
    g.scale(S, S);
    // ground shadow
    g.fillStyle = "rgba(2,6,16,0.45)"; g.beginPath(); g.ellipse(17, 23.5, 14, 2, 0, 0, Math.PI * 2); g.fill();
    g.translate(0, 2);
    // body and cab
    g.lineWidth = 1.2; g.strokeStyle = "#1e293b"; g.fillStyle = "#f8fafc";
    g.beginPath(); g.roundRect(2, 7, 21, 12, 2); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(23, 9); g.lineTo(28.5, 9); g.lineTo(32, 13.5); g.lineTo(32, 19); g.lineTo(23, 19); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = "#93c5fd"; g.beginPath(); g.moveTo(24.5, 10.3); g.lineTo(28, 10.3); g.lineTo(30.4, 13.4); g.lineTo(24.5, 13.4); g.closePath(); g.fill();
    // stripe and cross
    g.fillStyle = "#dc2626"; g.fillRect(2.6, 15, 29, 1.8);
    g.fillRect(10.6, 9, 2.8, 7.6); g.fillRect(8.2, 11.4, 7.6, 2.8);
    // wheels
    g.fillStyle = "#1e293b";
    for (const x of [8, 26]) { g.beginPath(); g.arc(x, 19.2, 2.6, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = "#94a3b8";
    for (const x of [8, 26]) { g.beginPath(); g.arc(x, 19.2, 1, 0, Math.PI * 2); g.fill(); }
    // availability light on the roof
    g.fillStyle = hex; g.strokeStyle = "#ffffff"; g.lineWidth = 1.4;
    g.beginPath(); g.arc(12, 3.4, 4.8, 0, Math.PI * 2); g.fill(); g.stroke();
    map.addImage(id, g.getImageData(0, 0, W * S, H * S), { pixelRatio: S });
  }
}

function installLayers(map: MLMap, basemapRef: { current: Basemap }) {
    const night = basemapRef.current === "night";
  const empty = { type: "FeatureCollection" as const, features: [] };
  const beforeLabels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  const add = (id: string) => { if (!map.getSource(id)) map.addSource(id, { type: "geojson", data: empty }); };
  ["tw-zones", "tw-outline", "tw-links", "tw-vehicles", "tw-paths"].forEach(add);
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
    map.addLayer({ id: "tw-zone-label", type: "symbol", source: "tw-zones", layout: {
      "text-field": ["format", ["get", "name"], { "text-font": ["literal", FONT_B], "font-scale": 1 }, ["get", "sub"], { "text-font": ["literal", FONT], "font-scale": 0.85 }],
      "text-size": 12, "text-anchor": "center", "text-allow-overlap": false, "text-variable-anchor": ["center", "top", "bottom"], "symbol-placement": "point",
    }, paint: { "text-color": night ? "#e2e8f0" : "#1e293b", "text-halo-color": night ? "#0b1017" : "#ffffff", "text-halo-width": 1.6, "text-opacity": 0.9 } });
    map.addLayer({ id: "tw-vehicles-halo", type: "circle", source: "tw-vehicles", filter: ["any", ["get", "sel"], ["==", ["get", "s"], "transporting"]], paint: {
      "circle-radius": ["case", ["get", "sel"], 16, 11], "circle-color": ["get", "c"], "circle-opacity": 0.22, "circle-blur": 0.4,
    } });
    addAmbulanceImages(map);
    map.addLayer({ id: "tw-vehicles", type: "symbol", source: "tw-vehicles", layout: {
      "icon-image": ["concat", "amb-", ["get", "s"]],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 10, ["case", ["get", "sel"], 1.05, 0.85], 13, ["case", ["get", "sel"], 1.35, 1.1], 16, ["case", ["get", "sel"], 1.7, 1.45]],
      "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["case", ["get", "sel"], 2, ["==", ["get", "s"], "available"], 0, 1],
    } });
    map.addLayer({ id: "tw-vehicle-label", type: "symbol", source: "tw-vehicles", filter: ["any", ["get", "sel"], [">=", ["zoom"], 13]], layout: {
      "text-field": ["concat", ["get", "id"], " · ", ["get", "w"]], "text-font": FONT_B, "text-size": 11, "text-offset": [0, 1.4], "text-anchor": "top", "text-allow-overlap": true,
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

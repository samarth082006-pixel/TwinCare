"use client";

import { Delaunay } from "d3-delaunay";
import { KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import type { Connection, NetworkView } from "@/lib/types";

/* A map of the synthetic region, not a node graph: zones are territory cells (Voronoi
   around each zone centre), hospitals sit on the map with an occupancy ring, and only the
   links that matter are drawn. Every value shown comes from the network view. */

export type EntityKind = "hospital" | "zone" | "depot" | "ambulance";
export type Selection = { kind: EntityKind; id: string } | null;
export type LinkKind = "road" | "referral" | "supply";
export type Shade = "pressure" | "vulnerability";
export type Filters = {
  kinds: Record<EntityKind, boolean>;
  links: Record<LinkKind, boolean>;
  shade: Shade;
  status: "all" | "problem";
  capacity: "all" | "high";
  disruptedOnly: boolean;
};

export const DEFAULT_FILTERS: Filters = {
  kinds: { hospital: true, zone: true, depot: true, ambulance: true },
  links: { road: true, referral: false, supply: false },
  shade: "pressure",
  status: "all",
  capacity: "all",
  disruptedOnly: false,
};

export const STATUS_INK: Record<string, string> = {
  operational: "var(--ink-2)", strained: "var(--warn)", degraded: "var(--serious)", critical: "var(--crit)", offline: "var(--crit)",
};

export const shortName = (n: string) => n.replace(/ (General|Medical Centre|Community Hospital|District Hospital|Clinic|Regional|Health Centre|Hospital)$/, "");

/** Occupancy ring: the product's signature mark. */
export function arcPath(cx: number, cy: number, r: number, frac: number) {
  const f = Math.max(0, Math.min(0.9999, frac));
  const a0 = -Math.PI / 2;
  const a1 = a0 + f * 2 * Math.PI;
  const [x0, y0] = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
  const [x1, y1] = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export function OccupancyRing({ value, size = 28, stroke = 3, color = "var(--ink-2)", children }: { value: number; size?: number; stroke?: number; color?: string; children?: React.ReactNode }) {
  const r = size / 2 - stroke / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={stroke} />
      {value > 0 && <path d={arcPath(size / 2, size / 2, r, value)} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" />}
      {children}
    </svg>
  );
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

type Part = { t: string; color?: string; mono?: boolean; weight?: number };
type LabelLine = { parts: Part[]; size: number };
type Box = { x: number; y: number; w: number; h: number };
type Label = { key: string; lines: LabelLine[]; box: Box; anchor: "start" | "end"; sel: NonNullable<Selection>; amb?: { id: string; lineIndex: number } };

const lineWidth = (l: LabelLine) => l.parts.reduce((s, p) => s + p.t.length * l.size * (p.mono ? 0.6 : 0.56), 0);
const LINE_GAP = 3;
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

function linkStyle(c: Connection, selected: boolean) {
  if (c.status === "closed") return { stroke: "var(--crit)", strokeWidth: 2.5, strokeDasharray: "6 4", opacity: 1 };
  if (c.status === "slowed") return { stroke: "var(--warn)", strokeWidth: 2.5, strokeDasharray: "8 4", opacity: 1 };
  if (selected) return { stroke: "var(--accent)", strokeWidth: 1.5, strokeDasharray: c.kind === "road" ? undefined : c.kind === "referral" ? "5 4" : "2 3", opacity: 0.9 };
  if (c.kind === "supply") return { stroke: "var(--accent-2)", strokeWidth: 1.25, strokeDasharray: "2 3", opacity: 0.75 };
  if (c.kind === "referral") return { stroke: "var(--ink-3)", strokeWidth: 1, strokeDasharray: "5 4", opacity: 0.7 };
  return { stroke: "var(--ink-3)", strokeWidth: 1, opacity: 0.32 };
}

function zoneFill(shade: Shade, z: NetworkView["zones"][number]) {
  if (shade === "vulnerability") return `color-mix(in oklab, var(--accent-2) ${Math.round(6 + z.vulnerability_score * 40)}%, var(--surface-2))`;
  const unmet = z.unmet_last_hour || 0;
  const mult = z.demand_multiplier || 1;
  if (unmet > 0) return `color-mix(in oklab, var(--crit) ${Math.round(20 + Math.min(1, unmet / 6) * 22)}%, var(--surface-2))`;
  if (mult > 1.01) return `color-mix(in oklab, var(--warn) ${Math.round(8 + Math.min(1, (mult - 1) / 1.2) * 34)}%, var(--surface-2))`;
  return "var(--surface-2)";
}

export type Projection = (x_km: number, y_km: number) => [number, number];
type Cam = { z: number; dx: number; dy: number };
const CAM0: Cam = { z: 1, dx: 0, dy: 0 };

export function NetworkGraph({ view, selection = null, onSelect, filters = DEFAULT_FILTERS, height = 620, compact = false, overlay, focus, hud, zoomable = !compact, liveVehicles = false }: {
  view: NetworkView; selection?: Selection; onSelect?: (s: Selection) => void; filters?: Filters; height?: number | string; compact?: boolean;
  /** Extra SVG drawn above markers and below labels, e.g. moving vehicles. */
  overlay?: (P: Projection, k: number) => ReactNode;
  /** Centre the map on an entity; change `n` to trigger again. */
  focus?: { id: string; n: number } | null;
  /** HTML drawn over the map (clock, status). */
  hud?: ReactNode;
  zoomable?: boolean;
  /** Vehicles are drawn individually by the overlay, so skip the per-place ambulance counts. */
  liveVehicles?: boolean;
}) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [cam, setCam] = useState<Cam>(CAM0);
  const drag = useRef<{ x: number; y: number; dx: number; dy: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  // Base projection, before zoom and pan.
  const base = useMemo(() => {
    if (!w || !h) return null;
    const all = [...view.zones, ...view.hospitals, ...view.depots];
    const pad = compact ? 1.1 : 1.7;
    const X0 = Math.min(...all.map((e) => e.x_km)) - pad, X1 = Math.max(...all.map((e) => e.x_km)) + pad;
    const Y0 = Math.min(...all.map((e) => e.y_km)) - pad, Y1 = Math.max(...all.map((e) => e.y_km)) + pad;
    const margin = compact ? 8 : 20;
    const k0 = Math.min((w - 2 * margin) / (X1 - X0), (h - 2 * margin) / (Y1 - Y0));
    const ox0 = (w - k0 * (X1 - X0)) / 2, oy0 = (h - k0 * (Y1 - Y0)) / 2;
    const pos = new Map<string, [number, number]>();
    all.forEach((e) => pos.set(e.id, [ox0 + (e.x_km - X0) * k0, oy0 + (Y1 - e.y_km) * k0]));
    return { X0, Y1, k0, ox0, oy0, pad, pos };
  }, [view.zones, view.hospitals, view.depots, w, h, compact]);

  // Focus requests: adjust state while rendering (no effect needed).
  const [focusN, setFocusN] = useState<number | null>(null);
  if (focus && focus.n !== focusN && base) {
    setFocusN(focus.n);
    const p = base.pos.get(focus.id);
    if (p) {
      const z = Math.max(cam.z, 2);
      setCam({ z, dx: -(p[0] - w / 2) * z, dy: -(p[1] - h / 2) * z });
    }
  }

  // Wheel zoom around the cursor (non-passive so the page does not scroll).
  useEffect(() => {
    const el = ref.current;
    if (!el || !zoomable) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      setCam((c) => {
        const z = Math.min(6, Math.max(1, c.z * Math.exp(-e.deltaY * 0.0015)));
        const cx = r.width / 2, cy = r.height / 2;
        return z === 1 ? CAM0 : { z, dx: sx - cx - (sx - cx - c.dx) * (z / c.z), dy: sy - cy - (sy - cy - c.dy) * (z / c.z) };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ref, zoomable]);

  const zoomBy = (f: number) => setCam((c) => {
    const z = Math.min(6, Math.max(1, c.z * f));
    return z === 1 ? CAM0 : { z, dx: c.dx * (z / c.z), dy: c.dy * (z / c.z) };
  });

  const m = useMemo(() => {
    if (!w || !h || !base) return null;
    const all = [...view.zones, ...view.hospitals, ...view.depots];
    const { X0, Y1, pad } = base;
    const k = base.k0 * cam.z;
    const ox = w / 2 + (base.ox0 - w / 2) * cam.z + cam.dx, oy = h / 2 + (base.oy0 - h / 2) * cam.z + cam.dy;
    const P: Projection = (x, y) => [ox + (x - X0) * k, oy + (Y1 - y) * k];

    const at = new Map<string, [number, number]>();
    all.forEach((e) => at.set(e.id, P(e.x_km, e.y_km)));

    const zpts = view.zones.map((z) => at.get(z.id)!);
    const vor = Delaunay.from(zpts).voronoi([0, 0, w, h]);
    const cells = view.zones.map((z, i) => ({ z, d: vor.renderCell(i) }));
    const hull = Delaunay.from(all.map((e) => at.get(e.id)!)).hullPolygon();
    const hullD = `M${hull.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join("L")}Z`;
    const rim = 2 * pad * 0.82 * k;

    // Graticule every 2 km across the whole frame, so the region reads as land on an instrument grid.
    const grid: { x?: number; y?: number }[] = [];
    for (let gx = Math.ceil((X0 - ox / k) / 2) * 2; ; gx += 2) { const px = P(gx, 0)[0]; if (px > w) break; grid.push({ x: px }); }
    for (let gy = Math.floor((Y1 + oy / k) / 2) * 2; ; gy -= 2) { const py = P(0, gy)[1]; if (py > h) break; grid.push({ y: py }); }

    // Ambulances grouped by where they are.
    const amb = new Map<string, { count: number; busy: number }>();
    for (const a of view.ambulances) {
      const cur = amb.get(a.current_zone) || { count: 0, busy: 0 };
      cur.count += 1;
      if (a.availability_status !== "available") cur.busy += 1;
      amb.set(a.current_zone, cur);
    }

    const zs = Math.min(1.6, Math.sqrt(cam.z));
    const hospR = (t: string) => ((compact ? { tertiary: 8, secondary: 7, primary: 6 } : { tertiary: 12, secondary: 10, primary: 8.5 })[t as "primary"] ?? 8) * zs;
    const zoneR = (pop: number) => (compact ? 1.8 : 2.5) + (pop / 95000) * (compact ? 1.5 : 2.5);

    // Labels: hospitals first, then depots, then zones; each takes the first free side.
    const placed: Box[] = [];
    view.hospitals.forEach((hh) => { const [x, y] = at.get(hh.id)!; const r = hospR(hh.facility_type) + 4; placed.push({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }); });
    view.depots.forEach((d) => { const [x, y] = at.get(d.id)!; placed.push({ x: x - 8, y: y - 8, w: 16, h: 16 }); });
    view.zones.forEach((z) => { const [x, y] = at.get(z.id)!; const r = zoneR(z.synthetic_population) + 3; placed.push({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }); });
    const labels: Label[] = [];
    const place = (key: string, sel: NonNullable<Selection>, x: number, y: number, r: number, lines: LabelLine[], preferLeft: boolean, amb?: Label["amb"]) => {
      const bw = Math.max(...lines.map(lineWidth));
      const bh = lines.reduce((s, l) => s + l.size + LINE_GAP, -LINE_GAP);
      const gap = 5;
      const cands: (Box & { anchor: "start" | "end" })[] = [
        { x: x + r + gap, y: y - bh / 2, w: bw, h: bh, anchor: "start" },
        { x: x - r - gap - bw, y: y - bh / 2, w: bw, h: bh, anchor: "end" },
        { x: x + r + gap - 2, y: y + r - 2, w: bw, h: bh, anchor: "start" },
        { x: x - r - gap - bw + 2, y: y - r - bh + 2, w: bw, h: bh, anchor: "end" },
        { x: x + r + gap - 2, y: y - r - bh + 2, w: bw, h: bh, anchor: "start" },
        { x: x - r - gap - bw + 2, y: y + r - 2, w: bw, h: bh, anchor: "end" },
      ];
      if (preferLeft) [cands[0], cands[1]] = [cands[1], cands[0]];
      const score = (c: Box) => placed.reduce((s, p) => s + overlap(c, p), 0) + (c.x < 2 || c.x + c.w > w - 2 || c.y < 2 || c.y + c.h > h - 2 ? 1e6 : 0);
      let best = cands[0], bestS = Infinity;
      for (const c of cands) { const s = score(c); if (s < bestS) { best = c; bestS = s; } if (s === 0) break; }
      placed.push({ x: best.x - 2, y: best.y - 2, w: best.w + 4, h: best.h + 4 });
      labels.push({ key, lines, box: best, anchor: best.anchor, sel, amb });
    };
    const ambLine = (id: string): LabelLine | null => {
      const a = amb.get(id);
      if (!a || compact || liveVehicles) return null;
      return { size: 10.5, parts: [{ t: `${a.count} amb`, mono: true, color: "var(--ink-3)" }, ...(a.busy ? [{ t: ` · ${a.busy} busy`, mono: true, color: "var(--accent)" }] : [])] };
    };

    const ex = (n: number) => w * 0.62 < n; // near the right edge: label to the left
    for (const hh of view.hospitals) {
      const [x, y] = at.get(hh.id)!;
      const occ = hh.occupancy_ratio ?? hh.occupied_beds / (hh.effective_beds || hh.total_beds);
      const bad = hh.operational_status !== "operational";
      const lines: LabelLine[] = [{ size: compact ? 11 : 12.5, parts: [{ t: compact ? shortName(hh.name) : hh.name, color: "var(--ink)", weight: 500 }] }];
      lines.push({ size: compact ? 10 : 11, parts: [{ t: `${Math.round(occ * 100)}%`, mono: true, color: bad ? STATUS_INK[hh.operational_status] : "var(--ink-2)" }, ...(!compact ? [{ t: ` of ${hh.effective_beds ?? hh.total_beds} beds`, mono: true, color: "var(--ink-3)" }] : []), ...(bad ? [{ t: ` ${hh.operational_status}`, color: STATUS_INK[hh.operational_status] }] : [])] });
      const al = ambLine(hh.id);
      if (al) lines.push(al);
      if (filters.kinds.hospital) place(hh.id, { kind: "hospital", id: hh.id }, x, y, hospR(hh.facility_type) + 2, lines, ex(x), al ? { id: hh.id, lineIndex: lines.length - 1 } : undefined);
    }
    for (const d of view.depots) {
      const [x, y] = at.get(d.id)!;
      const bad = d.operational_status !== "operational";
      const lines: LabelLine[] = [{ size: compact ? 10 : 11, parts: [{ t: d.name.replace(" Medical Supply Depot", " depot"), color: "var(--ink-2)" }, ...(bad ? [{ t: ` ${Math.round((d.capacity_factor ?? 1) * 100)}%`, mono: true, color: "var(--serious)" }] : [])] }];
      if (filters.kinds.depot && !compact) place(d.id, { kind: "depot", id: d.id }, x, y, 7, lines, ex(x));
    }
    for (const z of view.zones) {
      const [x, y] = at.get(z.id)!;
      const unmet = z.unmet_last_hour || 0, mult = z.demand_multiplier || 1;
      const problem = unmet > 0 || mult > 1.01;
      if (!filters.kinds.zone || (compact && !problem)) continue;
      const lines: LabelLine[] = [{ size: compact ? 10 : 11, parts: [{ t: z.name, color: "var(--ink-2)" }] }];
      if (problem) lines.push({ size: 10.5, parts: [...(mult > 1.01 ? [{ t: `×${mult.toFixed(1)} demand`, mono: true, color: "var(--warn)" }] : []), ...(unmet > 0 ? [{ t: `${mult > 1.01 ? " · " : ""}${unmet} unmet`, mono: true, color: "var(--crit)" }] : [])] });
      const al = filters.kinds.ambulance ? ambLine(z.id) : null;
      if (al) lines.push(al);
      place(z.id, { kind: "zone", id: z.id }, x, y, zoneR(z.synthetic_population) + 1, lines, ex(x), al ? { id: z.id, lineIndex: lines.length - 1 } : undefined);
    }

    // What counts as disrupted, for the "active disruptions only" filter.
    const disrupted = new Set<string>();
    view.connections.filter((c) => c.status && c.status !== "open").forEach((c) => { disrupted.add(c.source); disrupted.add(c.target); });
    view.hospitals.filter((x) => x.operational_status !== "operational").forEach((x) => disrupted.add(x.id));
    view.depots.filter((x) => x.operational_status !== "operational").forEach((x) => disrupted.add(x.id));
    view.zones.filter((z) => (z.demand_multiplier || 1) > 1.01 || (z.unmet_last_hour || 0) > 0).forEach((z) => disrupted.add(z.id));

    return { k, P, at, cells, hullD, rim, grid, labels, hospR, zoneR, disrupted, amb, X0, Y1 };
  }, [view, filters, w, h, compact, base, cam, liveVehicles]);

  const kindOf = (id: string): EntityKind => (id.startsWith("H") ? "hospital" : id.startsWith("D") ? "depot" : "zone");
  const visible = (id: string) => filters.kinds[kindOf(id)];
  const dim = (kind: EntityKind, id: string, problem: boolean, high = true) =>
    (filters.status === "problem" && !problem) || (filters.capacity === "high" && kind === "hospital" && !high) || (filters.disruptedOnly && !!m && !m.disrupted.has(id));

  const pick = (s: NonNullable<Selection>) => onSelect?.(selection?.kind === s.kind && selection.id === s.id ? null : s);
  const hit = (s: NonNullable<Selection>, label: string) => onSelect ? {
    role: "button", tabIndex: 0, "aria-label": label, className: "map-hit cursor-pointer",
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); pick(s); },
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(s); } },
  } : {};
  const isSel = (id: string) => selection?.id === id && selection.kind !== "ambulance";

  const links = m ? view.connections.filter((c) => visible(c.source) && visible(c.target)) : [];
  const disruptedLinks = links.filter((c) => c.status && c.status !== "open");
  const selLinks = selection && selection.kind !== "ambulance" ? links.filter((c) => c.source === selection.id || c.target === selection.id) : [];
  const baseLinks = filters.disruptedOnly ? [] : links.filter((c) => (!c.status || c.status === "open") && filters.links[c.kind as LinkKind] && !selLinks.includes(c));
  const halo = { paintOrder: "stroke" as const, stroke: "var(--bg)", strokeWidth: 3.5, strokeLinejoin: "round" as const };

  return (
    <div
      ref={ref} style={{ height }} className={`relative overflow-hidden rounded-xl border border-line bg-[var(--map-bg)] ${zoomable ? "cursor-grab active:cursor-grabbing" : ""}`}
      onClickCapture={(e) => { if (suppressClick.current) { e.stopPropagation(); e.preventDefault(); suppressClick.current = false; } }}
      onClick={() => onSelect?.(null)}
      onPointerDown={(e) => { if (zoomable && e.button === 0) drag.current = { x: e.clientX, y: e.clientY, dx: cam.dx, dy: cam.dy, moved: false }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const mx = e.clientX - d.x, my = e.clientY - d.y;
        if (!d.moved && Math.hypot(mx, my) < 4) return;
        d.moved = true;
        setCam((c) => ({ ...c, dx: d.dx + mx, dy: d.dy + my }));
      }}
      onPointerUp={() => { if (drag.current?.moved) suppressClick.current = true; drag.current = null; }}
      onPointerLeave={() => { drag.current = null; }}
    >
      {m && (
        <svg width={w} height={h} className="block select-none" role="group" aria-label="Map of the synthetic region: population zones, hospitals, supply depots and the links between them">
          <defs>
            <mask id={`${uid}-land`}>
              <rect width={w} height={h} fill="black" />
              <path d={m.hullD} fill="white" stroke="white" strokeWidth={m.rim} strokeLinejoin="round" />
            </mask>
          </defs>

          {m.grid.map((g, i) => g.x !== undefined
            ? <line key={i} x1={g.x} x2={g.x} y1={0} y2={h} stroke="var(--grid)" strokeWidth={1} />
            : <line key={i} x1={0} x2={w} y1={g.y} y2={g.y} stroke="var(--grid)" strokeWidth={1} />)}

          {/* Land: a 1px rim, then the zone cells separated by hairline gaps. */}
          <path d={m.hullD} fill="none" stroke="var(--line-strong)" strokeWidth={m.rim + 2} strokeLinejoin="round" />
          <g mask={`url(#${uid}-land)`}>
            <rect width={w} height={h} fill="var(--bg)" />
            {m.cells.map(({ z, d }) => {
              const problem = (z.unmet_last_hour || 0) > 0 || (z.demand_multiplier || 1) > 1.01;
              return (
                <path
                  key={z.id} d={d} fill={filters.kinds.zone ? zoneFill(filters.shade, z) : "var(--surface-2)"} stroke="var(--map-bg)" strokeWidth={compact ? 1.5 : 2}
                  opacity={filters.kinds.zone && dim("zone", z.id, problem) ? 0.35 : 1}
                  className={onSelect && filters.kinds.zone ? "zone-cell" : undefined}
                  {...(filters.kinds.zone ? hit({ kind: "zone", id: z.id }, `${z.name} zone`) : {})}
                />
              );
            })}
            {selection?.kind === "zone" && m.cells.filter((c) => c.z.id === selection.id).map(({ z, d }) => (
              <path key={z.id} d={d} fill="none" stroke="var(--accent)" strokeWidth={2.5} pointerEvents="none" />
            ))}
          </g>

          {/* Links */}
          <g pointerEvents="none">
            {[...baseLinks, ...selLinks, ...disruptedLinks].map((c) => {
              const [x1, y1] = m.at.get(c.source)!, [x2, y2] = m.at.get(c.target)!;
              const s = linkStyle(c, selLinks.includes(c));
              return <line key={c.id + (selLinks.includes(c) ? "-s" : "")} x1={x1} y1={y1} x2={x2} y2={y2} {...s} strokeLinecap="round" />;
            })}
          </g>

          {/* Zone centres */}
          {filters.kinds.zone && view.zones.map((z) => {
            const [x, y] = m.at.get(z.id)!;
            const problem = (z.unmet_last_hour || 0) > 0 || (z.demand_multiplier || 1) > 1.01;
            return <circle key={z.id} cx={x} cy={y} r={m.zoneR(z.synthetic_population)} fill={(z.unmet_last_hour || 0) > 0 ? "var(--crit)" : "var(--ink-3)"} opacity={dim("zone", z.id, problem) ? 0.35 : 1} pointerEvents="none" />;
          })}

          {/* Depots */}
          {filters.kinds.depot && view.depots.map((d) => {
            const [x, y] = m.at.get(d.id)!;
            const bad = d.operational_status !== "operational";
            const s = compact ? 5 : 7;
            return (
              <g key={d.id} opacity={dim("depot", d.id, bad) ? 0.35 : 1} {...hit({ kind: "depot", id: d.id }, d.name)}>
                <circle cx={x} cy={y} r={s + 6} fill="transparent" />
                <rect x={x - s} y={y - s} width={2 * s} height={2 * s} transform={`rotate(45 ${x} ${y})`} fill="var(--surface)" stroke={isSel(d.id) ? "var(--accent)" : bad ? "var(--serious)" : "var(--accent-2)"} strokeWidth={isSel(d.id) ? 2.5 : 1.5} className="map-mark" />
              </g>
            );
          })}

          {/* Hospitals: occupancy ring around a plain marker */}
          {filters.kinds.hospital && view.hospitals.map((hh) => {
            const [x, y] = m.at.get(hh.id)!;
            const r = m.hospR(hh.facility_type);
            const occ = Math.min(1, hh.occupancy_ratio ?? hh.occupied_beds / (hh.effective_beds || hh.total_beds));
            const bad = hh.operational_status !== "operational";
            const ink = bad ? STATUS_INK[hh.operational_status] : "var(--ink)";
            const sw = compact ? 2.5 : 3.5;
            const c = r * 0.42;
            return (
              <g key={hh.id} opacity={dim("hospital", hh.id, bad, occ >= 0.85) ? 0.3 : 1} {...hit({ kind: "hospital", id: hh.id }, `${hh.name}, ${Math.round(occ * 100)}% occupied, ${hh.operational_status}`)}>
                <circle cx={x} cy={y} r={r + 8} fill="transparent" />
                {isSel(hh.id) && <circle cx={x} cy={y} r={r + sw + 3} fill="none" stroke="var(--accent)" strokeWidth={1.5} />}
                {(hh.operational_status === "critical" || hh.operational_status === "offline") && <circle cx={x} cy={y} r={r} fill="none" stroke="var(--crit)" strokeWidth={2} className="map-alarm" style={{ transformOrigin: `${x}px ${y}px` }} />}
                <circle cx={x} cy={y} r={r} fill="var(--surface)" stroke="var(--surface-3)" strokeWidth={sw} className="map-mark" />
                <path d={arcPath(x, y, r, occ)} fill="none" stroke={ink} strokeWidth={sw} strokeLinecap="round" />
                <path d={`M${x - c} ${y}H${x + c}M${x} ${y - c}V${y + c}`} stroke={bad ? ink : "var(--ink-2)"} strokeWidth={compact ? 1.5 : 2} strokeLinecap="round" />
              </g>
            );
          })}

          {/* Disrupted link labels */}
          {disruptedLinks.map((c) => {
            const [x1, y1] = m.at.get(c.source)!, [x2, y2] = m.at.get(c.target)!;
            return <text key={c.id + "-t"} x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} textAnchor="middle" fontSize={10.5} fill={c.status === "closed" ? "var(--crit)" : "var(--warn)"} style={halo} pointerEvents="none">{c.status}</text>;
          })}

          {overlay?.(m.P, m.k)}

          {/* Labels, drawn last so they sit above everything */}
          {m.labels.map((l) => {
            const tx = l.anchor === "start" ? l.box.x : l.box.x + l.box.w;
            let y = l.box.y;
            const kind = l.sel.kind;
            const problem = kind === "zone" ? m.disrupted.has(l.sel.id) : kind === "hospital" ? view.hospitals.find((x) => x.id === l.sel.id)?.operational_status !== "operational" : view.depots.find((x) => x.id === l.sel.id)?.operational_status !== "operational";
            return (
              <g key={l.key} opacity={dim(kind, l.sel.id, problem) ? 0.35 : 1}>
                {l.lines.map((line, i) => {
                  y += line.size;
                  const ly = y;
                  y += LINE_GAP;
                  const isAmb = l.amb && i === l.amb.lineIndex;
                  return (
                    <text
                      key={i} x={tx} y={ly - 2} textAnchor={l.anchor} fontSize={line.size} style={halo}
                      {...(isAmb ? hit({ kind: "ambulance", id: l.amb!.id }, `Ambulances at ${l.lines[0].parts[0].t}`) : hit(l.sel, l.lines[0].parts[0].t))}
                      className={isAmb ? "map-hit map-amb cursor-pointer" : onSelect ? "map-hit cursor-pointer" : undefined}
                    >
                      {line.parts.map((p, j) => (
                        <tspan key={j} fill={p.color} fontWeight={p.weight} fontFamily={p.mono ? "var(--font-plex-mono), monospace" : undefined}>{p.t}</tspan>
                      ))}
                    </text>
                  );
                })}
              </g>
            );
          })}

          {/* Scale bar */}
          {!compact && (
            <g transform={`translate(${16} ${h - 18})`} pointerEvents="none">
              <path d={`M0 -4V0H${5 * m.k}V-4`} fill="none" stroke="var(--ink-3)" strokeWidth={1} />
              <text x={5 * m.k + 6} y={0} fontSize={10.5} fill="var(--ink-3)" fontFamily="var(--font-plex-mono), monospace">5 km</text>
            </g>
          )}
        </svg>
      )}
      {hud}
      {zoomable && m && (
        <div className="absolute right-3 bottom-3 flex flex-col overflow-hidden rounded-lg border border-line bg-[color-mix(in_oklab,var(--surface)_92%,transparent)] backdrop-blur" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <button aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1.4)} className="flex size-8 items-center justify-center text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"><Plus className="size-4" /></button>
          <button aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(1 / 1.4)} className="flex size-8 items-center justify-center border-t border-line text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"><Minus className="size-4" /></button>
          <button aria-label="Fit region" title="Fit region" onClick={() => setCam(CAM0)} className="flex size-8 items-center justify-center border-t border-line text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"><Maximize2 className="size-3.5" /></button>
        </div>
      )}
    </div>
  );
}

function Glyph({ children }: { children: React.ReactNode }) {
  return <svg width="22" height="14" viewBox="0 0 22 14" aria-hidden className="shrink-0">{children}</svg>;
}

export function GraphLegend({ shade = "pressure" }: { shade?: Shade }) {
  const item = (g: React.ReactNode, label: string) => <li className="flex items-center gap-2 whitespace-nowrap">{g}<span>{label}</span></li>;
  const swatch = (fill: string) => <Glyph><rect x="3" y="1" width="16" height="12" rx="3" fill={fill} /></Glyph>;
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-[12px] text-ink-2">
      {item(<Glyph><circle cx="11" cy="7" r="5" fill="var(--surface)" stroke="var(--surface-3)" strokeWidth="2" /><path d={arcPath(11, 7, 5, 0.7)} fill="none" stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" /></Glyph>, "Hospital, ring = bed occupancy")}
      {item(<Glyph><rect x="7" y="3" width="8" height="8" transform="rotate(45 11 7)" fill="var(--surface)" stroke="var(--accent-2)" strokeWidth="1.5" /></Glyph>, "Supply depot")}
      {item(<Glyph><circle cx="11" cy="7" r="3" fill="var(--ink-3)" /></Glyph>, "Zone centre, size = population")}
      {shade === "pressure" ? (
        <>
          {item(swatch("color-mix(in oklab, var(--warn) 26%, var(--surface-2))"), "Demand above baseline")}
          {item(swatch("color-mix(in oklab, var(--crit) 34%, var(--surface-2))"), "Unmet demand")}
        </>
      ) : (
        <li className="flex items-center gap-2 whitespace-nowrap">
          <span className="num text-ink-3">low</span>
          <span className="flex">{[0.1, 0.35, 0.6, 0.85].map((v) => <span key={v} className="h-3 w-4 first:rounded-l last:rounded-r" style={{ background: `color-mix(in oklab, var(--accent-2) ${Math.round(6 + v * 40)}%, var(--surface-2))` }} />)}</span>
          <span className="num text-ink-3">high</span>
          <span>vulnerability</span>
        </li>
      )}
      {item(<Glyph><line x1="2" y1="7" x2="20" y2="7" stroke="var(--ink-3)" strokeWidth="1.5" /></Glyph>, "Road")}
      {item(<Glyph><line x1="2" y1="7" x2="20" y2="7" stroke="var(--ink-3)" strokeWidth="1.5" strokeDasharray="5 4" /></Glyph>, "Referral")}
      {item(<Glyph><line x1="2" y1="7" x2="20" y2="7" stroke="var(--accent-2)" strokeWidth="1.5" strokeDasharray="2 3" /></Glyph>, "Supply route")}
      {item(<Glyph><line x1="2" y1="7" x2="20" y2="7" stroke="var(--crit)" strokeWidth="2.5" strokeDasharray="6 4" /></Glyph>, "Closed link")}
      {item(<Glyph><line x1="2" y1="7" x2="20" y2="7" stroke="var(--warn)" strokeWidth="2.5" strokeDasharray="8 4" /></Glyph>, "Slowed link")}
    </ul>
  );
}

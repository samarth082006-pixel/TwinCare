"use client";

import { Background, Controls, Edge, Handle, Node, NodeProps, Position, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertOctagon, AlertTriangle, Ambulance as AmbIcon, Building2, Package, Users } from "lucide-react";
import { memo, useMemo } from "react";
import type { Connection, NetworkView } from "@/lib/types";

const SCALE = 46; // px per synthetic km

export type EntityKind = "hospital" | "zone" | "depot" | "ambulance";
export type Selection = { kind: EntityKind; id: string } | null;
export type Filters = { kinds: Record<EntityKind, boolean>; status: "all" | "problem"; capacity: "all" | "high"; disruptedOnly: boolean };

const statusColor = (s: string) =>
  s === "critical" || s === "offline" ? "var(--crit)" : s === "degraded" ? "var(--serious)" : s === "strained" ? "var(--warn)" : "var(--ok)";

const hidden = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0 };

type HData = { name: string; type: string; occ: number; status: string; beds: number; eff: number; dim: boolean; selected: boolean; shortage: boolean };
const HospitalNode = memo(function HospitalNode({ data }: NodeProps<Node<HData>>) {
  const pct = Math.min(1, data.occ);
  const problem = data.status !== "operational";
  return (
    <div
      className="rounded-md border bg-surface-2 px-2 py-1.5 text-left transition-opacity"
      style={{ width: 132, borderColor: data.selected ? "var(--accent)" : problem ? statusColor(data.status) : "var(--line-strong)", opacity: data.dim ? 0.25 : 1, borderWidth: data.selected ? 2 : 1 }}
    >
      <Handle type="target" position={Position.Top} style={hidden} />
      <Handle type="source" position={Position.Bottom} style={hidden} />
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
        <Building2 className="size-3 shrink-0 text-ink-3" aria-hidden />
        <span className="truncate">{data.name}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full" style={{ width: `${pct * 100}%`, background: statusColor(data.status) }} />
      </div>
      <div className="mt-1 flex items-center justify-between text-[10px] text-ink-3">
        <span className="num">{Math.round(data.occ * 100)}% · {data.eff}{data.eff !== data.beds ? `/${data.beds}` : ""} beds</span>
        {problem && (data.status === "critical" || data.status === "offline" ? <AlertOctagon className="size-3 text-crit" aria-label={data.status} /> : <AlertTriangle className="size-3" style={{ color: statusColor(data.status) }} aria-label={data.status} />)}
      </div>
    </div>
  );
});

type ZData = { name: string; pop: number; vul: number; unmet: number; mult: number; dim: boolean; selected: boolean };
const ZoneNode = memo(function ZoneNode({ data }: NodeProps<Node<ZData>>) {
  const size = 22 + Math.round((data.pop / 95000) * 16);
  return (
    <div className="flex flex-col items-center transition-opacity" style={{ opacity: data.dim ? 0.25 : 1 }}>
      <Handle type="target" position={Position.Top} style={hidden} />
      <Handle type="source" position={Position.Bottom} style={hidden} />
      <div
        className="flex items-center justify-center rounded-full border text-[10px]"
        style={{
          width: size, height: size,
          background: `color-mix(in oklab, var(--accent-2) ${Math.round(10 + data.vul * 45)}%, var(--surface))`,
          borderColor: data.selected ? "var(--accent)" : data.unmet > 0 ? "var(--crit)" : "var(--line-strong)",
          borderWidth: data.selected || data.unmet > 0 ? 2 : 1,
        }}
      >
        <Users className="size-3 text-ink" aria-hidden />
      </div>
      <div className="mt-0.5 text-[10px] whitespace-nowrap text-ink-2">
        {data.name}
        {data.mult > 1.01 && <span className="num ml-1 text-warn">×{data.mult.toFixed(1)}</span>}
      </div>
    </div>
  );
});

type DData = { name: string; status: string; factor: number; dim: boolean; selected: boolean };
const DepotNode = memo(function DepotNode({ data }: NodeProps<Node<DData>>) {
  const bad = data.status !== "operational";
  return (
    <div
      className="flex items-center gap-1.5 rounded border bg-surface-2 px-2 py-1 text-[11px] transition-opacity"
      style={{ borderColor: data.selected ? "var(--accent)" : bad ? "var(--serious)" : "var(--accent-2)", opacity: data.dim ? 0.25 : 1, borderWidth: data.selected ? 2 : 1 }}
    >
      <Handle type="target" position={Position.Top} style={hidden} />
      <Handle type="source" position={Position.Bottom} style={hidden} />
      <Package className="size-3.5 text-accent-2" aria-hidden />
      <span className="text-ink">{data.name.replace(" Medical Supply Depot", " depot")}</span>
      {bad && <span className="num text-serious">{Math.round(data.factor * 100)}%</span>}
    </div>
  );
});

type AData = { count: number; busy: number; dim: boolean; selected: boolean };
const AmbNode = memo(function AmbNode({ data }: NodeProps<Node<AData>>) {
  return (
    <div
      className="flex items-center gap-0.5 rounded-full border bg-surface px-1.5 py-0.5 text-[10px] transition-opacity"
      style={{ borderColor: data.selected ? "var(--accent)" : "var(--line-strong)", opacity: data.dim ? 0.25 : 1 }}
      title={`${data.count} ambulance(s), ${data.busy} busy`}
    >
      <Handle type="target" position={Position.Top} style={hidden} />
      <AmbIcon className="size-3 text-ink-2" aria-hidden />
      <span className="num text-ink-2">{data.count}{data.busy > 0 && <span className="text-accent">·{data.busy}</span>}</span>
    </div>
  );
});

const nodeTypes = { hospital: HospitalNode, zone: ZoneNode, depot: DepotNode, ambulance: AmbNode };

function edgeStyle(c: Connection) {
  if (c.status === "closed") return { stroke: "var(--crit)", strokeWidth: 2, strokeDasharray: "4 3" };
  if (c.status === "slowed") return { stroke: "var(--warn)", strokeWidth: 2, strokeDasharray: "6 3" };
  if (c.kind === "supply") return { stroke: "var(--accent-2)", strokeWidth: 1, strokeDasharray: "2 3", opacity: 0.7 };
  if (c.kind === "referral") return { stroke: "var(--ink-3)", strokeWidth: 1, strokeDasharray: "5 4", opacity: 0.6 };
  return { stroke: "var(--line-strong)", strokeWidth: 1 };
}

export function NetworkGraph({ view, selection, onSelect, filters, height = 620 }: {
  view: NetworkView; selection: Selection; onSelect: (s: Selection) => void; filters: Filters; height?: number;
}) {
  const { nodes, edges } = useMemo(() => {
    const maxY = 22;
    const pos = (x: number, y: number) => ({ x: x * SCALE, y: (maxY - y) * SCALE });
    const disruptedIds = new Set<string>();
    view.connections.filter((c) => c.status && c.status !== "open").forEach((c) => { disruptedIds.add(c.source); disruptedIds.add(c.target); });
    view.hospitals.filter((h) => h.operational_status !== "operational").forEach((h) => disruptedIds.add(h.id));
    view.depots.filter((d) => d.operational_status !== "operational").forEach((d) => disruptedIds.add(d.id));
    view.zones.filter((z) => (z.demand_multiplier || 1) > 1.01 || (z.unmet_last_hour || 0) > 0).forEach((z) => disruptedIds.add(z.id));

    const dimFor = (kind: EntityKind, id: string, problem: boolean, high: boolean) =>
      (filters.status === "problem" && !problem) || (filters.capacity === "high" && kind === "hospital" && !high) || (filters.disruptedOnly && !disruptedIds.has(id));

    const ns: Node[] = [];
    if (filters.kinds.zone) {
      for (const z of view.zones) {
        const problem = (z.unmet_last_hour || 0) > 0 || (z.demand_multiplier || 1) > 1.01;
        ns.push({ id: z.id, type: "zone", position: pos(z.x_km, z.y_km), data: { name: z.name, pop: z.synthetic_population, vul: z.vulnerability_score, unmet: z.unmet_last_hour || 0, mult: z.demand_multiplier || 1, dim: dimFor("zone", z.id, problem, true), selected: selection?.id === z.id } });
      }
    }
    if (filters.kinds.hospital) {
      for (const h of view.hospitals) {
        const occ = h.occupancy_ratio ?? h.occupied_beds / (h.effective_beds || h.total_beds);
        ns.push({ id: h.id, type: "hospital", position: { x: h.x_km * SCALE - 50, y: (maxY - h.y_km) * SCALE - 10 }, data: { name: h.name, type: h.facility_type, occ, status: h.operational_status, beds: h.total_beds, eff: h.effective_beds ?? h.total_beds, shortage: !!h.shortage?.length, dim: dimFor("hospital", h.id, h.operational_status !== "operational", occ >= 0.85), selected: selection?.id === h.id } });
      }
    }
    if (filters.kinds.depot) {
      for (const d of view.depots) {
        ns.push({ id: d.id, type: "depot", position: { x: d.x_km * SCALE - 40, y: (maxY - d.y_km) * SCALE }, data: { name: d.name, status: d.operational_status, factor: d.capacity_factor ?? 1, dim: dimFor("depot", d.id, d.operational_status !== "operational", true), selected: selection?.id === d.id } });
      }
    }
    if (filters.kinds.ambulance) {
      const at = new Map<string, { count: number; busy: number }>();
      for (const a of view.ambulances) {
        const k = a.current_zone;
        const cur = at.get(k) || { count: 0, busy: 0 };
        cur.count += 1;
        if (a.availability_status !== "available") cur.busy += 1;
        at.set(k, cur);
      }
      const locate = (id: string) => view.zones.find((z) => z.id === id) || view.hospitals.find((h) => h.id === id);
      for (const [loc, v] of at) {
        const e = locate(loc);
        if (!e) continue;
        ns.push({ id: `amb-${loc}`, type: "ambulance", position: { x: e.x_km * SCALE + 26, y: (maxY - e.y_km) * SCALE - 14 }, data: { ...v, dim: filters.disruptedOnly || filters.status === "problem" ? v.busy === 0 : false, selected: selection?.kind === "ambulance" && selection.id === loc }, draggable: false });
      }
    }
    const present = new Set(ns.map((n) => n.id));
    const es: Edge[] = view.connections
      .filter((c) => present.has(c.source) && present.has(c.target))
      .filter((c) => !filters.disruptedOnly || (c.status && c.status !== "open"))
      .map((c) => ({ id: c.id, source: c.source, target: c.target, style: edgeStyle(c), label: c.status === "closed" ? "closed" : undefined,
        labelStyle: { fill: "var(--crit)", fontSize: 10 }, labelBgStyle: { fill: "var(--surface)" }, focusable: false }));
    return { nodes: ns, edges: es };
  }, [view, filters, selection]);

  return (
    <div style={{ height }} className="rounded-lg border border-line bg-surface" aria-label="Network graph of hospitals, population zones, depots and ambulances">
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.08 }} minZoom={0.3} maxZoom={2.5}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => {
          if (n.type === "ambulance") onSelect({ kind: "ambulance", id: n.id.replace("amb-", "") });
          else onSelect({ kind: n.type as EntityKind, id: n.id });
        }}
        onPaneClick={() => onSelect(null)}
      >
        <Background color="var(--grid)" gap={SCALE} size={1} />
        <Controls showInteractive={false} position="bottom-right" />
      </ReactFlow>
    </div>
  );
}

export function GraphLegend() {
  const item = (el: React.ReactNode, label: string) => (
    <li className="flex items-center gap-2">{el}<span>{label}</span></li>
  );
  return (
    <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12px] text-ink-2 sm:grid-cols-3 lg:grid-cols-4">
      {item(<span className="inline-block h-3 w-5 rounded-sm border border-line-strong bg-surface-2" />, "Hospital (bar = occupancy)")}
      {item(<span className="inline-block size-3 rounded-full border border-line-strong" style={{ background: "color-mix(in oklab, var(--accent-2) 40%, var(--surface))" }} />, "Population zone (shade = vulnerability)")}
      {item(<Package className="size-3.5 text-accent-2" />, "Supply depot")}
      {item(<AmbIcon className="size-3.5 text-ink-2" />, "Ambulances (count · busy)")}
      {item(<span className="inline-block w-5 border-t border-line-strong" />, "Road link")}
      {item(<span className="inline-block w-5 border-t border-dashed border-ink-3" />, "Referral link")}
      {item(<span className="inline-block w-5 border-t-2 border-dotted border-accent-2" />, "Supply route")}
      {item(<span className="inline-block w-5 border-t-2 border-dashed border-crit" />, "Closed link")}
      {item(<span className="inline-block w-5 border-t-2 border-dashed border-warn" />, "Slowed link")}
      {item(<span className="inline-block size-3 rounded-full border-2 border-crit" />, "Zone with unmet demand")}
      {item(<AlertTriangle className="size-3.5 text-warn" />, "Strained / degraded facility")}
      {item(<AlertOctagon className="size-3.5 text-crit" />, "Critical / offline facility")}
    </ul>
  );
}

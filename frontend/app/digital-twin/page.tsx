"use client";

import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Line, LineChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { DEFAULT_FILTERS, EntityKind, Filters, GraphLegend, LinkKind, NetworkGraph, Selection } from "@/components/network-graph";
import { Button, Card, ConfirmDialog, Drawer, Empty, ErrorState, inputCls, KV, Loading, PageHeader, Segmented, StatusBadge, Tag, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { fmt, pct, STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useTwin } from "@/lib/twin-context";
import type { EventRec, NetworkView, Propagation, SeriesRow, Simulation } from "@/lib/types";


export default function DigitalTwin() {
  const { overview, reloadOverview } = useTwin();
  const sims = useApi<Simulation[]>("/api/simulations?limit=40");
  const completed = (sims.data || []).filter((s) => s.status === "completed");
  const activeId = overview?.view.simulation_id || null;
  const [simId, setSimId] = useState<string | "initial" | null>(null);
  const chosen = simId === null ? activeId : simId === "initial" ? null : simId;
  const meta = completed.find((s) => s.id === chosen);
  const [hour, setHour] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [selection, setSelection] = useState<Selection>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const series = useApi<{ duration: number; rows: SeriesRow[] }>(chosen ? `/api/simulations/${chosen}/series` : null);
  const maxHour = series.data ? series.data.rows.length : 0;
  const shownHour = hour === null ? maxHour : hour;
  const viewPath = chosen ? `/api/network?simulation_id=${chosen}&hour=${shownHour}` : "/api/network?view=initial";
  const view = useApi<NetworkView>(series.data || !chosen ? viewPath : null);
  useEffect(() => {
    if (!playing || !maxHour) return;
    const id = setInterval(() => {
      setHour((h) => {
        const next = (h === null || h >= maxHour ? 0 : h) + 1;
        if (next >= maxHour) setPlaying(false);
        return Math.min(next, maxHour);
      });
    }, 450);
    return () => clearInterval(id);
  }, [playing, maxHour]);

  const v = view.data;
  const choose = (id: string) => {
    setSimId(id);
    setHour(null);
    setSelection(null);
    setPlaying(false);
  };
  const reset = async () => {
    setConfirmReset(false);
    await api.post("/api/network/reset");
    choose("initial");
    reloadOverview();
  };
  const activate = async () => {
    if (!chosen) return;
    await api.post(`/api/simulations/${chosen}/activate`);
    reloadOverview();
  };

  const setKind = (k: EntityKind, val: boolean) => setFilters((f) => ({ ...f, kinds: { ...f.kinds, [k]: val } }));

  return (
    <>
      <PageHeader
        title="Digital Twin"
        description="The synthetic network as the simulation engine sees it. Select any entity to inspect it and the events that changed it."
        meta={
          <>
            <StatusBadge status={chosen ? "completed" : "idle"} label={chosen ? "Viewing a simulation" : "Viewing initial network state"} />
            {v && <StatusBadge status={v.network_status} label={`Network: ${v.network_status.replace("_", " ")}`} />}
          </>
        }
        actions={
          <>
            {chosen && chosen !== activeId && <Button onClick={activate}>Show on dashboard</Button>}
            <Button variant="danger" icon={<RotateCcw className="size-4" />} onClick={() => setConfirmReset(true)} disabled={!activeId}>Reset twin</Button>
          </>
        }
      />
      <ConfirmDialog
        open={confirmReset} title="Reset the digital twin?" confirmLabel="Reset to initial state" danger
        body="The dashboard and twin will show the initial network state again. Stored simulations, experiments and reports are kept."
        onConfirm={reset} onCancel={() => setConfirmReset(false)}
      />

      <div className="mb-4 flex flex-wrap items-end gap-4 rounded-xl border border-line bg-surface px-5 py-4">
        <label className="flex min-w-72 flex-col gap-1 text-[13px] text-ink-3">
          State shown
          <select className={inputCls} value={chosen || "initial"} onChange={(e) => choose(e.target.value)}>
            <option value="initial">Initial network state</option>
            {completed.map((s) => (
              <option key={s.id} value={s.id}>{s.scenario_name} · {STRATEGY_LABEL[s.strategy]} · seed {s.random_seed} · {when(s.completed_at)}{s.id === activeId ? " (active)" : ""}</option>
            ))}
          </select>
        </label>
        {chosen && series.data && (
          <div className="flex min-w-80 flex-1 items-center gap-3">
            <Button size="sm" onClick={() => setPlaying((p) => !p)} icon={playing ? <Pause className="size-4" /> : <Play className="size-4" />}>{playing ? "Pause" : "Replay"}</Button>
            <input
              type="range" min={0} max={maxHour} value={shownHour} onChange={(e) => { setPlaying(false); setHour(+e.target.value); }}
              className="flex-1 accent-[var(--accent)]" aria-label="Simulated hour"
            />
            <span className="num w-28 text-right text-[13px] text-ink-2">hour {shownHour} / {maxHour}</span>
          </div>
        )}
      </div>

      <div className="mb-3 flex flex-col gap-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="w-14 text-ink-3">Show</span>
          {(["hospital", "zone", "depot", "ambulance"] as EntityKind[]).map((k) => (
            <Toggle key={k} checked={filters.kinds[k]} onChange={(val) => setKind(k, val)} label={k === "zone" ? "Zones" : `${k[0].toUpperCase()}${k.slice(1)}s`} />
          ))}
          <span className="h-5 w-px bg-line" />
          {(["road", "referral", "supply"] as LinkKind[]).map((k) => (
            <Toggle key={k} checked={filters.links[k]} onChange={(val) => setFilters((f) => ({ ...f, links: { ...f.links, [k]: val } }))} label={k === "road" ? "Roads" : k === "referral" ? "Referral links" : "Supply routes"} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="w-14 text-ink-3">Focus</span>
          <Segmented label="Shade zones by" value={filters.shade} onChange={(v) => setFilters((f) => ({ ...f, shade: v }))} options={[{ value: "pressure", label: "Shade by pressure" }, { value: "vulnerability", label: "Shade by vulnerability" }]} />
          <Segmented label="Operational status" value={filters.status} onChange={(v) => setFilters((f) => ({ ...f, status: v }))} options={[{ value: "all", label: "All statuses" }, { value: "problem", label: "Problems only" }]} />
          <Segmented label="Capacity level" value={filters.capacity} onChange={(v) => setFilters((f) => ({ ...f, capacity: v }))} options={[{ value: "all", label: "Any capacity" }, { value: "high", label: "Occupancy ≥ 85%" }]} />
          <Toggle checked={filters.disruptedOnly} onChange={(val) => setFilters((f) => ({ ...f, disruptedOnly: val }))} label="Active disruptions only" />
        </div>
      </div>

      {view.error && !v ? <ErrorState message={view.error} onRetry={view.reload} /> : !v ? <Loading label="Loading network" /> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_380px]">
          <div className="min-w-0">
            <NetworkGraph view={v} selection={selection} onSelect={setSelection} filters={filters} height={660} />
            <div className="mt-3 px-1"><GraphLegend shade={filters.shade} /></div>
          </div>
          <div className="h-[660px] overflow-hidden rounded-xl border border-line">
            {selection ? (
              <Drawer open title={entityTitle(v, selection)} onClose={() => setSelection(null)}>
                <EntityDetail view={v} sel={selection} simId={chosen} hour={shownHour} />
              </Drawer>
            ) : (
              <div className="h-full overflow-y-auto bg-surface p-5">
                <h2 className="text-[14px] font-medium">Network summary</h2>
                <p className="mt-1 text-[13px] text-ink-3">{chosen ? `${meta?.scenario_name || "Simulation"} · ${STRATEGY_LABEL[meta?.strategy || ""] || ""} · hour ${v.hour}.` : "Before any disruption."} Select a zone, hospital or depot on the map for details.</p>
                <div className="mt-4"><KV rows={[
                  ["Usable beds", fmt(v.summary.total_beds, 0)], ["Occupied", fmt(v.summary.occupied_beds, 0)], ["Available", fmt(v.summary.available_beds, 0)],
                  ["Ambulances busy", `${v.summary.active_ambulances} / ${v.summary.ambulances}`], ["Demand rate", `${fmt(v.summary.demand_rate, 1)} /h`],
                  ["Waiting demand", fmt(v.waiting, 0)], ["Closed links", fmt(v.summary.closed_links, 0)],
                  ["Overloaded", v.summary.overloaded_hospitals.join(", ") || "none"], ["Supply shortage", v.summary.short_hospitals.join(", ") || "none"],
                ]} /></div>
                <h3 className="mt-5 mb-2 text-[13px] font-medium text-ink-2">Alerts at this hour</h3>
                {v.alerts.length ? (
                  <ul className="flex flex-col gap-2 text-[13px]">{v.alerts.map((a, i) => <li key={i} className="text-ink-2"><StatusBadge status={a.severity === "critical" ? "critical" : "warning"} label={a.severity === "critical" ? "Critical" : "Warning"} /> <span className="ml-1">{a.message}</span></li>)}</ul>
                ) : <p className="text-[13px] text-ink-3">None.</p>}
                <h3 className="mt-5 mb-2 text-[13px] font-medium text-ink-2">Model assumptions</h3>
                <ul className="list-disc space-y-1 pl-4 text-[12px] text-ink-3">{v.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
              </div>
            )}
          </div>
        </div>
      )}

      {chosen && series.data && (
        <Card className="mt-4" title="Network state over the run" subtitle="Hourly snapshots recorded by the simulation engine. The dashed line marks the hour shown above.">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <ChartFrame title="Network bed occupancy" unit="% of usable beds" height={200}>
              <ResponsiveContainer>
                <LineChart data={series.data.rows.map((r) => ({ t: r.t, occ: +(100 * r.occupied / Math.max(1, r.beds)).toFixed(1) }))} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                  <YAxis {...axisProps} domain={[0, 100]} />
                  <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} formatter={(v) => [`${v}%`, "Occupancy"]} />
                  <ReferenceLine x={shownHour} stroke="var(--ink-3)" strokeDasharray="4 4" />
                  <Line dataKey="occ" stroke="var(--s1)" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </ChartFrame>
            <ChartFrame title="Facilities overloaded or short of supplies" unit="facilities" height={200} legend={[{ label: "Overloaded (≥ 90%)", color: "var(--s1)" }, { label: "Supply shortage", color: "var(--s2)" }]}>
              <ResponsiveContainer>
                <LineChart data={series.data.rows} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                  <YAxis {...axisProps} allowDecimals={false} domain={[0, 8]} />
                  <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} />
                  <ReferenceLine x={shownHour} stroke="var(--ink-3)" strokeDasharray="4 4" />
                  <Line dataKey="overloaded" name="Overloaded" stroke="var(--s1)" strokeWidth={2} dot={false} type="stepAfter" isAnimationActive={false} />
                  <Line dataKey="short" name="Supply shortage" stroke="var(--s2)" strokeWidth={2} dot={false} type="stepAfter" isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </ChartFrame>
          </div>
        </Card>
      )}
    </>
  );
}

function entityTitle(v: NetworkView, s: NonNullable<Selection>) {
  if (s.kind === "hospital") return v.hospitals.find((h) => h.id === s.id)?.name || s.id;
  if (s.kind === "zone") return `${v.zones.find((z) => z.id === s.id)?.name || s.id} (zone)`;
  if (s.kind === "depot") return v.depots.find((d) => d.id === s.id)?.name || s.id;
  return `Ambulances at ${v.zones.find((z) => z.id === s.id)?.name || v.hospitals.find((h) => h.id === s.id)?.name || s.id}`;
}

function EntityDetail({ view, sel, simId, hour }: { view: NetworkView; sel: NonNullable<Selection>; simId: string | null; hour: number }) {
  const events = useApi<{ items: EventRec[]; total: number }>(simId && sel.kind !== "ambulance" ? `/api/simulations/${simId}/events?entity=${sel.id}&system_only=true&limit=300` : null);
  const prop = useApi<{ records: Propagation[] }>(simId ? `/api/simulations/${simId}/propagation` : null);
  const links = useMemo(() => (prop.data?.records || []).filter((p) => p.to === sel.id || p.from === sel.id).slice(0, 12), [prop.data, sel.id]);
  const upTo = (events.data?.items || []).filter((e) => e.t <= hour + 1e-6);

  let body: React.ReactNode = null;
  if (sel.kind === "hospital") {
    const h = view.hospitals.find((x) => x.id === sel.id);
    if (!h) return <Empty title="Not found" />;
    body = (
      <>
        <div className="mb-3 flex flex-wrap gap-2"><StatusBadge status={h.operational_status} /><Tag>{h.facility_type}</Tag>{h.shortage?.map((r) => <Tag key={r} tone="serious">short: {r.replace("_", " ")}</Tag>)}</div>
        <KV rows={[
          ["Occupancy", `${h.occupied_beds} / ${h.effective_beds ?? h.total_beds} (${pct(h.occupancy_ratio ?? 0, 0)})`],
          ["Total beds", `${h.total_beds}${h.effective_beds !== undefined && h.effective_beds !== h.total_beds ? ` (${h.effective_beds} usable)` : ""}`],
          ["Available beds", h.available_beds], ["ICU", `${h.icu_occupied} / ${h.icu_capacity}`],
          ["Staff on duty", `${h.available_staff} / ${h.staff_capacity}`], ["Staff-limited occupancy", h.staff_limit ?? Math.round(h.available_staff * h.patients_per_staff)],
          ["Intake capacity", `${h.intake_capacity ?? h.emergency_capacity} /h`],
          ["Admissions last hour", h.admissions_last_hour ?? "–"], ["Turned away last hour", h.rejections_last_hour ?? "–"],
          ["Consumables", `${fmt(h.inventory.consumables, 0)} (${pct(h.inventory_ratio?.consumables ?? h.inventory.consumables / h.inventory_par.consumables, 0)} of par)`],
          ["Critical kits", `${fmt(h.inventory.critical_kits, 0)} (${pct(h.inventory_ratio?.critical_kits ?? h.inventory.critical_kits / h.inventory_par.critical_kits, 0)} of par)`],
          ["Supplied by", h.depot_id], ["Coordinates", `${h.latitude.toFixed(3)}, ${h.longitude.toFixed(3)}`],
        ]} />
      </>
    );
  } else if (sel.kind === "zone") {
    const z = view.zones.find((x) => x.id === sel.id);
    if (!z) return <Empty title="Not found" />;
    const conns = view.connections.filter((c) => (c.source === z.id || c.target === z.id) && c.kind === "road");
    body = (
      <>
        <KV rows={[
          ["Synthetic population", fmt(z.synthetic_population, 0)], ["Vulnerability score", `${z.vulnerability_score.toFixed(2)} (synthetic)`],
          ["Access priority", z.access_priority.toFixed(2)], ["Baseline demand", `${z.demand_rate.toFixed(2)} /h`],
          ["Current demand", `${(z.current_demand_rate ?? z.demand_rate).toFixed(2)} /h`], ["Demand multiplier", `×${(z.demand_multiplier ?? 1).toFixed(2)}`],
          ["Arrivals last hour", z.arrivals_last_hour ?? "–"], ["Unmet last hour", z.unmet_last_hour ?? "–"],
        ]} />
        <h3 className="mt-4 mb-1.5 text-[13px] font-medium text-ink-2">Healthcare connections</h3>
        <ul className="space-y-1 text-[13px]">
          {conns.map((c) => {
            const other = c.source === z.id ? c.target : c.source;
            const name = view.hospitals.find((h) => h.id === other)?.name || view.zones.find((x) => x.id === other)?.name || other;
            return <li key={c.id} className="flex justify-between gap-2"><span className="text-ink-2">{name}</span><span className="num flex items-center gap-2 text-ink-3">{c.travel_minutes.toFixed(0)} min {c.status && c.status !== "open" && <StatusBadge status={c.status} />}</span></li>;
          })}
        </ul>
      </>
    );
  } else if (sel.kind === "depot") {
    const d = view.depots.find((x) => x.id === sel.id);
    if (!d) return <Empty title="Not found" />;
    body = (
      <>
        <div className="mb-3"><StatusBadge status={d.operational_status} /></div>
        <KV rows={[
          ["Distribution capacity", `${pct(d.capacity_factor ?? 1, 0)} of normal`],
          ["Consumables in stock", `${fmt(d.inventory.consumables, 0)} / ${fmt(d.storage_capacity.consumables, 0)}`],
          ["Critical kits in stock", `${fmt(d.inventory.critical_kits, 0)} / ${fmt(d.storage_capacity.critical_kits, 0)}`],
          ["Dispatch per 8 h cycle", `${fmt(d.distribution_capacity.consumables, 0)} consumables · ${fmt(d.distribution_capacity.critical_kits, 0)} kits`],
          ["Hospitals supplied", view.hospitals.filter((h) => h.depot_id === d.id).map((h) => h.id).join(", ")],
        ]} />
      </>
    );
  } else {
    const ambs = view.ambulances.filter((a) => a.current_zone === sel.id);
    body = (
      <ul className="space-y-2 text-[13px]">
        {ambs.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 rounded border border-line px-2.5 py-2">
            <span className="num text-ink">{a.id}</span>
            <span className="text-ink-3">base {a.base_zone}{a.destination ? ` → ${a.destination}` : ""}</span>
            <StatusBadge status={a.availability_status} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {body}
      {simId && sel.kind !== "ambulance" && (
        <div>
          <h3 className="mb-1.5 text-[13px] font-medium text-ink-2">Why the status changed</h3>
          {events.loading ? <Loading label="Loading events" /> : upTo.length === 0 ? <p className="text-[13px] text-ink-3">No state-changing events for this entity up to hour {hour}.</p> : (
            <ol className="max-h-64 space-y-1.5 overflow-y-auto border-l border-line pl-3 text-[12px]">
              {upTo.slice(-40).map((e, i) => (
                <li key={i}><span className="num mr-2 text-ink-3">{e.t.toFixed(1)}h</span><span className="text-ink-2">{e.detail}</span></li>
              ))}
            </ol>
          )}
          {links.length > 0 && (
            <>
              <h3 className="mt-4 mb-1.5 text-[13px] font-medium text-ink-2">Failure-propagation links</h3>
              <ul className="space-y-1.5 text-[12px]">
                {links.map((p, i) => (
                  <li key={i} className="text-ink-2"><span className="num mr-2 text-ink-3">{p.t.toFixed(1)}h · depth {p.depth}</span>{p.detail}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

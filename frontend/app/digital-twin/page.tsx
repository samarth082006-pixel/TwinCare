"use client";

import { ChevronDown, Layers, RotateCcw, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { DEFAULT_FILTERS, EntityKind, Filters, Selection } from "@/components/network-graph";
import { Basemap, TwinMap } from "@/components/twin-map";
import { Threat, threatFeatures } from "@/lib/intel";
import { EventFeed, Timeline, Transport, VehicleDetail } from "@/components/simulator";
import { clock as fmtClock } from "@/lib/playback";
import { Clock, useBusyAmbulances, useClock, useNewClock, usePlaybackData, usePlaybackView } from "@/lib/use-playback";
import { Button, ConfirmDialog, Drawer, Empty, ErrorState, inputCls, KV, Loading, Segmented, StatusBadge, Tag, Toggle } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { fmt, pct, STRATEGY_LABEL } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { EventRec, NetworkView, Propagation, Simulation } from "@/lib/types";


type SidePane = "feed" | "summary";

export default function DigitalTwin() {
  const { overview, reloadOverview } = useTwin();
  const { toast } = useToast();
  const sims = useApi<Simulation[]>("/api/simulations?limit=40");
  const completed = (sims.data || []).filter((s) => s.status === "completed");
  const activeId = overview?.view.simulation_id || null;
  const [simId, setSimId] = useState<string | "initial" | null>(null);
  const chosen = simId === null ? activeId || completed[0]?.id || null : simId === "initial" ? null : simId;
  const meta = completed.find((s) => s.id === chosen);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [selection, setSelection] = useState<Selection>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [pane, setPane] = useState<SidePane>("feed");
  const [query, setQuery] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  const clock = useNewClock();
  const pbData = usePlaybackData(chosen);
  const { hour, view: simView, legsBy } = usePlaybackView(clock, pbData.data);
  const initial = useApi<NetworkView>(chosen ? null : "/api/network?view=initial");
  const v = chosen ? simView : initial.data;
  const pb = pbData.data?.pb;
  const busy = useBusyAmbulances(clock, pb ? legsBy : null);

  // A recorded run opens live: already running at one simulated hour per real minute, in step
  // with the wall clock. Dragging the timeline, stepping or pausing leaves live mode.
  useEffect(() => { if (pb) clock.goLive(); }, [pb, clock]);

  // Keyboard: space plays or pauses, arrows step one hour.
  useEffect(() => {
    if (!pb) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, select, textarea, [role=slider], [role=radiogroup], button")) return;
      if (e.key === " ") { e.preventDefault(); clock.toggle(); }
      if (e.key === "ArrowLeft") clock.step(-1);
      if (e.key === "ArrowRight") clock.step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pb, clock]);

  const choose = (id: string) => {
    if (id === (chosen || "initial")) return;
    clock.pause();
    clock.seek(0);
    setSimId(id);
    setSelection(null);
  };
  const reset = async () => {
    setConfirmReset(false);
    try {
      await api.post("/api/network/reset");
      toast({ title: "Twin reset to the initial network state" });
    } catch (e) {
      toast({ tone: "error", title: "Reset failed", body: errorText(e) });
      return;
    }
    choose("initial");
    reloadOverview();
  };
  const activate = async () => {
    if (!chosen) return;
    await api.post(`/api/simulations/${chosen}/activate`);
    toast({ title: "Dashboard now shows this run" });
    reloadOverview();
  };
  const select = (s: Selection) => {
    setSelection(s);
    if (s) setFocus((f) => ({ id: s.kind === "ambulance" && /^A\d/.test(s.id) ? (v?.ambulances.find((a) => a.id === s.id)?.current_zone || s.id) : s.id, n: (f?.n || 0) + 1 }));
  };

  const entities = useMemo(() => v ? [
    ...v.hospitals.map((h) => ({ kind: "hospital" as const, id: h.id, name: h.name })),
    ...v.zones.map((z) => ({ kind: "zone" as const, id: z.id, name: z.name })),
    ...v.depots.map((d) => ({ kind: "depot" as const, id: d.id, name: d.name })),
    ...v.ambulances.map((a) => ({ kind: "ambulance" as const, id: a.id, name: `Ambulance ${a.id}` })),
  ] : [], [v]);
  const matches = query.trim() ? entities.filter((e) => `${e.id} ${e.name}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8) : [];

  const [basemap, setBasemap] = useState<Basemap>("night");
  const [tilt, setTilt] = useState(true);
  const [follow, setFollow] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [showHazards, setShowHazards] = useState(true);
  const live = useApi<{ threats: Threat[] }>("/api/intelligence/threats", 120_000);
  const shown = (live.data?.threats || []).filter((t) => t.exposure.in_region || t.nature === "simulated");
  const hazards = useMemo(() => (v && showHazards && shown.length ? threatFeatures(shown, v) : null), [v, showHazards, shown]);
  const setKind = (k: EntityKind, val: boolean) => setFilters((f) => ({ ...f, kinds: { ...f.kinds, [k]: val } }));
  const loading = chosen ? pbData.loading : initial.loading;
  const error = chosen ? pbData.error : initial.error;
  const vehicleSel = selection?.kind === "ambulance" && /^A\d/.test(selection.id);
  const glass = "border border-line bg-[color-mix(in_oklab,var(--surface)_94%,transparent)] shadow-[var(--shadow-float)] backdrop-blur-md";

  return (
    <div className="relative h-[calc(100dvh-3.5rem)] min-h-[620px] overflow-hidden bg-[var(--map-bg)]">
      <h1 className="sr-only">Live Situation</h1>
      <ConfirmDialog
        open={confirmReset} title="Reset the digital twin?" confirmLabel="Reset to initial state" danger
        body="The dashboard and twin will show the initial network state again. Stored simulations, experiments and reports are kept."
        onConfirm={reset} onCancel={() => setConfirmReset(false)}
      />

      {v ? (
        <TwinMap
          className="absolute inset-0" view={v} selection={selection} onSelect={select} filters={filters} focus={focus}
          clock={pb ? clock : undefined} legsBy={pb ? legsBy : undefined} basemap={basemap} tilt={tilt} follow={follow && vehicleSel} hazards={hazards}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          {error ? <div className="w-96"><ErrorState message={error} onRetry={chosen ? pbData.reload : initial.reload} /></div> : <span className="text-[13px] text-ink-3">{loading ? "Loading the twin…" : ""}</span>}
        </div>
      )}

      {/* Left: run, search, layers */}
      <div className={`absolute top-3 left-3 z-10 flex w-[340px] max-w-[calc(100%-24px)] flex-col gap-3 rounded-xl p-3 ${glass}`}>
        <select className={`${inputCls} w-full`} value={chosen || "initial"} onChange={(e) => choose(e.target.value)} aria-label="Run shown">
          <option value="initial">Initial network (no run)</option>
          {completed.map((s) => (
            <option key={s.id} value={s.id}>{s.scenario_name} · {STRATEGY_LABEL[s.strategy]}{s.id === activeId ? " (active)" : ""}</option>
          ))}
        </select>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            className={`${inputCls} w-full pl-8`} placeholder="Find a hospital, area or ambulance" value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) { select({ kind: matches[0].kind, id: matches[0].id }); setQuery(""); } if (e.key === "Escape") setQuery(""); }}
            aria-label="Find an entity on the map"
          />
          {matches.length > 0 && (
            <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-line bg-surface shadow-lg" role="listbox">
              {matches.map((m) => (
                <li key={m.kind + m.id}>
                  <button className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-surface-2" onClick={() => { select({ kind: m.kind, id: m.id }); setQuery(""); }}>
                    <span className="text-ink">{m.name}</span><span className="num text-[11px] text-ink-3">{m.kind}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button onClick={() => setLayersOpen((o) => !o)} aria-expanded={layersOpen} className="flex items-center justify-between text-[13px] text-ink-2 hover:text-ink">
          <span className="flex items-center gap-2"><Layers className="size-4" aria-hidden />Layers and filters</span>
          <ChevronDown className={`size-4 transition-transform ${layersOpen ? "rotate-180" : ""}`} aria-hidden />
        </button>
        {layersOpen && (
          <div className="flex flex-col gap-3 border-t border-line pt-3 text-[13px]">
            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {(["hospital", "zone", "depot", "ambulance"] as EntityKind[]).map((k) => (
                <Toggle key={k} checked={filters.kinds[k]} onChange={(val) => setKind(k, val)} label={{ hospital: "Hospitals", zone: "Districts", depot: "Depots", ambulance: "Ambulances" }[k]} />
              ))}
              <Toggle checked={filters.links.supply} onChange={(val) => setFilters((f) => ({ ...f, links: { ...f.links, supply: val } }))} label="Supply routes" />
              <Toggle checked={filters.links.referral} onChange={(val) => setFilters((f) => ({ ...f, links: { ...f.links, referral: val } }))} label="Referrals" />
              <Toggle checked={showHazards} onChange={setShowHazards} label={`Live threat areas${shown.length ? ` (${shown.length})` : ""}`} />
            </div>
            {showHazards && shown.length > 0 && (
              <div className="flex flex-col gap-1 text-[12px] text-ink-3">
                <span className="flex items-center gap-2"><span className="size-3 rounded-sm border-2 border-warn bg-warn/20" />Mapped threat area</span>
                <span className="flex items-center gap-2"><span className="size-3 rounded-sm border-2 border-dashed border-warn" />Estimated reach</span>
              </div>
            )}
            <Segmented label="Shade districts by" value={filters.shade} onChange={(val) => setFilters((f) => ({ ...f, shade: val }))} options={[{ value: "pressure", label: "Pressure" }, { value: "vulnerability", label: "Vulnerability" }]} />
            <Segmented label="Hospitals shown" value={filters.status} onChange={(val) => setFilters((f) => ({ ...f, status: val }))} options={[{ value: "all", label: "All hospitals" }, { value: "problem", label: "Problems only" }]} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Map style" value={basemap} onChange={setBasemap} options={[{ value: "day", label: "Day" }, { value: "night", label: "Night" }]} />
          <Segmented label="Perspective" value={tilt ? "3d" : "2d"} onChange={(x) => setTilt(x === "3d")} options={[{ value: "3d", label: "3D" }, { value: "2d", label: "2D" }]} />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
          {chosen && chosen !== activeId ? <Button size="sm" variant="ghost" onClick={activate}>Show on dashboard</Button> : <span className="text-[12px] text-ink-3">{chosen ? "Shown on the dashboard" : "Before any disruption"}</span>}
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => setConfirmReset(true)} disabled={!activeId}>Reset</Button>
        </div>
      </div>

      {/* Top centre: the operations clock */}
      {pb && v && <SimClock clock={clock} view={v} busy={busy} name={meta?.scenario_name || pb.scenario_name} strategy={STRATEGY_LABEL[meta?.strategy || pb.strategy] || ""} glass={glass} />}

      {/* Right: inspector */}
      {v && (
        <aside className={`absolute top-3 right-3 bottom-3 z-10 hidden w-[380px] flex-col overflow-hidden rounded-xl lg:flex ${glass}`} aria-label="Inspector">
          {selection ? (
            <Drawer open title={entityTitle(v, selection)} onClose={() => setSelection(null)}>
              {vehicleSel && pb ? (
                <>
                  <label className="mb-4 flex items-center gap-2 text-[13px] text-ink-2"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[var(--accent)]" />Follow this ambulance</label>
                  <VehicleDetail clock={clock} legsBy={legsBy} view={v} id={selection.id} />
                </>
              ) : <EntityDetail view={v} sel={selection} simId={chosen} hour={hour} onPickAmbulance={(id) => select({ kind: "ambulance", id })} />}
            </Drawer>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                {pb ? <Segmented label="Side panel" value={pane} onChange={setPane} options={[{ value: "feed", label: "Live feed" }, { value: "summary", label: "Network" }]} /> : <h2 className="text-[14px] font-medium">Network</h2>}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {pb && pane === "feed" ? (
                  <EventFeed clock={clock} feed={pb.feed} onPick={(e) => {
                    const id = e.entity!;
                    const kind = id.startsWith("H") ? "hospital" : id.startsWith("Z") ? "zone" : id.startsWith("D") ? "depot" : id.startsWith("A") ? "ambulance" : null;
                    if (kind) select({ kind, id });
                  }} />
                ) : <Summary v={v} chosen={!!chosen} busy={busy} />}
              </div>
              <div className="border-t border-line px-4 py-3"><MapKey /></div>
            </>
          )}
        </aside>
      )}

      {/* Bottom: transport and timeline */}
      {pb && (
        <div className={`absolute bottom-3 left-3 z-10 rounded-xl px-4 pt-3 pb-2 right-3 lg:right-[404px] ${glass}`}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <Transport clock={clock} liveOption />
            <span className="hidden text-[12px] text-ink-3 xl:inline">Space to play · ← → one hour · drag to pan, right-drag to tilt</span>
          </div>
          <Timeline clock={clock} pb={pb} legend={false} />
        </div>
      )}
      {!chosen && v && (
        <div className={`absolute bottom-3 left-3 z-10 rounded-xl px-4 py-3 text-[13px] text-ink-2 ${glass}`}>
          Showing the network before any disruption. Choose a run in the top-left panel to replay it, or <Link href="/scenarios" className="text-accent hover:underline">run a scenario</Link>.
        </div>
      )}
    </div>
  );
}

function SimClock({ clock, view, busy, name, strategy, glass }: { clock: Clock; view: NetworkView; busy: number | null; name: string; strategy: string; glass: string }) {
  const minute = useClock(clock, (c) => Math.floor(c.time * 60));
  const live = useClock(clock, (c) => c.live);
  const c = fmtClock(minute / 60);
  const out = busy ?? view.summary.active_ambulances, total = view.summary.ambulances;
  return (
    <div className={`pointer-events-none absolute top-3 left-1/2 z-10 hidden -translate-x-1/2 items-center gap-4 rounded-xl px-4 py-2 md:flex ${glass}`}>
      <div className="text-right">
        <div className="max-w-56 truncate text-[12px] text-ink-2">{name}</div>
        <div className="text-[11px] text-ink-3">{strategy}</div>
      </div>
      <div className="h-8 w-px bg-line" />
      <div>
        <div className="num text-[22px] leading-6 font-medium text-ink">{c.hhmm}</div>
        <div className="num text-[11px] text-ink-3">Day {c.day} · {c.tplus}</div>
      </div>
      <div className="h-8 w-px bg-line" />
      <div>
        <div className={`num text-[22px] leading-6 font-medium ${out >= total ? "text-warn-ink" : "text-ink"}`}>{out}<span className="text-[13px] text-ink-3">/{total}</span></div>
        <div className="text-[11px] text-ink-3">ambulances out</div>
      </div>
      {live && <span className="flex items-center gap-1.5 rounded-full bg-[color-mix(in_oklab,var(--crit)_18%,transparent)] px-2 py-0.5 text-[11px] font-semibold text-crit-ink"><span className="size-1.5 animate-pulse rounded-full bg-crit" aria-hidden />Live</span>}
      <StatusBadge status={view.network_status} label={view.network_status.replace("_", " ")} />
    </div>
  );
}

function MapKey() {
  const dot = (c: string, ring = false) => <span className="inline-block size-2.5 rounded-full" style={ring ? { border: `2px solid ${c}` } : { background: c, boxShadow: "0 0 0 1.5px #fff inset" }} />;
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px] text-ink-3">
      <span className="flex items-center gap-1.5">{dot("#e5484d")}Carrying a patient</span>
      <span className="flex items-center gap-1.5">{dot("#f2a900")}Driving to a patient</span>
      <span className="flex items-center gap-1.5">{dot("#f97316")}On scene / handover</span>
      <span className="flex items-center gap-1.5">{dot("#3b82f6")}Returning to base</span>
      <span className="flex items-center gap-1.5">{dot("#64748b")}Available</span>
      <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-3.5 bg-[#e5484d]" />Road closed</span>
      <span className="col-span-2 flex items-center gap-1.5">Hospital ring = bed occupancy; districts shade with demand pressure</span>
      <span className="col-span-2 text-[11px]">Synthetic facilities on a real street map. Vehicle positions between logged dispatch and arrival times are interpolated along the road route. Map data © OpenStreetMap.</span>
    </div>
  );
}

function Summary({ v, chosen, busy }: { v: NetworkView; chosen: boolean; busy: number | null }) {
  return (
    <>
      <p className="mb-4 text-[13px] text-ink-3">{chosen ? `State at hour ${v.hour}.` : "Before any disruption."} Select anything on the map for details.</p>
      <KV rows={[
        ["Usable beds", fmt(v.summary.total_beds, 0)], ["Occupied", fmt(v.summary.occupied_beds, 0)], ["Available", fmt(v.summary.available_beds, 0)],
        ["Ambulances busy", `${busy ?? v.summary.active_ambulances} / ${v.summary.ambulances}`], ["Demand rate", `${fmt(v.summary.demand_rate, 1)} /h`],
        ["Waiting demand", fmt(v.waiting, 0)], ["Closed links", fmt(v.summary.closed_links, 0)],
        ["Overloaded", v.summary.overloaded_hospitals.join(", ") || "none"], ["Supply shortage", v.summary.short_hospitals.join(", ") || "none"],
      ]} />
      <h3 className="mt-5 mb-2 text-[13px] font-medium text-ink-2">Alerts at this hour</h3>
      {v.alerts.length ? (
        <ul className="flex flex-col gap-2 text-[13px]">{v.alerts.map((a, i) => <li key={i} className="text-ink-2"><StatusBadge status={a.severity === "critical" ? "critical" : "warning"} label={a.severity === "critical" ? "Critical" : "Warning"} /> <span className="ml-1">{a.message}</span></li>)}</ul>
      ) : <p className="text-[13px] text-ink-3">None.</p>}
      <h3 className="mt-5 mb-2 text-[13px] font-medium text-ink-2">Model assumptions</h3>
      <ul className="list-disc space-y-1 pl-4 text-[12px] text-ink-3">{v.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
    </>
  );
}

function entityTitle(v: NetworkView, s: NonNullable<Selection>) {
  if (s.kind === "hospital") return v.hospitals.find((h) => h.id === s.id)?.name || s.id;
  if (s.kind === "zone") return `${v.zones.find((z) => z.id === s.id)?.name || s.id} (zone)`;
  if (s.kind === "depot") return v.depots.find((d) => d.id === s.id)?.name || s.id;
  if (/^A\d/.test(s.id)) return `Ambulance ${s.id}`;
  return `Ambulances at ${v.zones.find((z) => z.id === s.id)?.name || v.hospitals.find((h) => h.id === s.id)?.name || s.id}`;
}

function EntityDetail({ view, sel, simId, hour, onPickAmbulance }: { view: NetworkView; sel: NonNullable<Selection>; simId: string | null; hour: number; onPickAmbulance: (id: string) => void }) {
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
          <li key={a.id}>
            <button onClick={() => onPickAmbulance(a.id)} className="flex w-full items-center justify-between gap-2 rounded-lg border border-line px-2.5 py-2 text-left transition-colors hover:bg-surface-2">
              <span className="num text-ink">{a.id}</span>
              <span className="text-ink-3">base {a.base_zone}{a.destination ? ` → ${a.destination}` : ""}</span>
              <StatusBadge status={a.availability_status} />
            </button>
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

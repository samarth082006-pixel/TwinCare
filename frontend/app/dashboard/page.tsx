"use client";

import { AlertOctagon, AlertTriangle, ArrowUpRight, CheckCircle2, CircleDashed, FileText, FlaskConical, Network, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { DEFAULT_FILTERS, OccupancyRing, STATUS_INK, shortName } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Button, Card, cx, ErrorState, Loading, PageHeader, Segmented, StatusBadge } from "@/components/ui";
import { fmt, pct, STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useTwin } from "@/lib/twin-context";
import { api } from "@/lib/api";
import type { Experiment, NetworkView, Simulation } from "@/lib/types";

const STATUS: Record<string, { label: string; text: string; ink: string; Icon: typeof CheckCircle2 }> = {
  normal: { label: "Normal", ink: "text-ok-ink", Icon: CheckCircle2, text: "No facility critical, no shortages and no unmet demand in the last 6 simulated hours." },
  under_pressure: { label: "Under pressure", ink: "text-warn-ink", Icon: AlertTriangle, text: "Three or more facilities above 90% occupancy, a supply shortage, a waiting queue above 10, or some unmet demand." },
  critical: { label: "Critical", ink: "text-crit-ink", Icon: AlertOctagon, text: "Two or more facilities critical or offline, or at least 10% of demand unmet over the last 6 simulated hours." },
  recovering: { label: "Recovering", ink: "text-accent", Icon: CircleDashed, text: "Back within normal thresholds after a period outside them in the previous 6 simulated hours." },
};

function Figure({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "warn" | "crit" }) {
  return (
    <div className="flex flex-col gap-1 px-5 py-4">
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd className={cx("num text-[22px] leading-7", tone === "crit" ? "text-crit-ink" : tone === "warn" ? "text-warn-ink" : "text-ink")}>{value}</dd>
      {hint && <dd className="text-[12px] text-ink-3">{hint}</dd>}
    </div>
  );
}

export default function Dashboard() {
  const { overview: ov, overviewError, health, healthError, reloadOverview } = useTwin();
  const [demandView, setDemandView] = useState<"timeline" | "zones">("timeline");
  const simId = ov?.view.simulation_id;
  const sims = useApi<Simulation[]>("/api/simulations?limit=8", 8000);
  const exps = useApi<Experiment[]>("/api/experiments?limit=6", 8000);
  const map = useApi<NetworkView>(ov ? (simId ? `/api/network?simulation_id=${simId}&hour=${ov.view.hour}` : "/api/network?view=initial") : null);

  if (overviewError && !ov) return <><PageHeader title="Overview" /><ErrorState message={overviewError} onRetry={reloadOverview} /></>;
  if (!ov) return <><PageHeader title="Overview" /><Loading label="Loading network state" /></>;

  const s = ov.summary;
  const rows = ov.series?.rows || [];
  const active = ov.active_simulation;
  const st = STATUS[s.network_status] || STATUS.normal;
  const hospitals = [...ov.hospitals].sort((a, b) => (b.occupancy_ratio || 0) - (a.occupancy_ratio || 0));
  const zoneData = [...ov.zones].sort((a, b) => (b.current_demand_rate ?? b.demand_rate) - (a.current_demand_rate ?? a.demand_rate)).map((z) => ({ name: z.name, rate: +(z.current_demand_rate ?? z.demand_rate).toFixed(2) }));
  const running = ov.running_simulations.length > 0;

  return (
    <>
      <PageHeader
        title="Overview"
        description={active
          ? <>The twin is showing <span className="text-ink">{active.scenario_name}</span> under {STRATEGY_LABEL[active.strategy]?.toLowerCase()}, at hour {ov.view.hour}.</>
          : "The synthetic Bengaluru network before any disruption. Launch a scenario to put it under load."}
        actions={
          <>
            <Button href="/scenarios?new=1" icon={<Plus className="size-4" />}>Create scenario</Button>
            <Button href="/scenarios" variant="primary" icon={<Play className="size-4" />}>Launch simulation</Button>
          </>
        }
      />

      {/* Hero: the region itself, next to its state */}
      <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(360px,1fr)]">
        <section className="flex min-w-0 flex-col rounded-xl border border-line bg-surface">
          <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
            <div>
              <h2 className="text-[14px] leading-6 font-medium">Bengaluru network</h2>
              <p className="text-[13px] text-ink-3">{s.zones} population zones, {s.hospitals} hospitals, {s.depots} supply depots{active ? <> · <span className="num">hour {ov.view.hour}{ov.view.duration ? ` of ${ov.view.duration}` : ""}</span></> : ""}</p>
            </div>
            <Link href="/digital-twin" className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Open Digital Twin <ArrowUpRight className="size-3.5" aria-hidden /></Link>
          </div>
          <div className="flex min-h-[420px] flex-1 flex-col px-3">
            {map.data ? <TwinMap view={map.data} filters={DEFAULT_FILTERS} compact className="relative min-h-[420px] flex-1 rounded-lg" /> : map.error ? <div className="p-2"><ErrorState message={map.error} onRetry={map.reload} /></div> : <div className="h-[420px] rounded-xl bg-[var(--map-bg)]" />}
          </div>
          <p className="px-5 pt-3 pb-4 text-[12px] text-ink-3">Synthetic hospitals and depots on a real street map. Rings show bed occupancy; districts shade with demand pressure.</p>
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          <section className="rounded-xl border border-line bg-surface px-5 py-4">
            <h2 className="text-[13px] text-ink-3">Network resilience</h2>
            <div className={cx("mt-1 flex items-center gap-2.5 text-[28px] leading-9", st.ink)}>
              <st.Icon className="size-6 shrink-0" aria-hidden />
              {st.label}
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-2">{st.text}</p>
            <dl className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 border-t border-line pt-4 text-[13px]">
              <dt className="text-ink-3">System</dt>
              <dd><StatusBadge status={healthError ? "offline" : health?.status === "ok" ? "operational" : "degraded"} label={healthError ? "Unavailable" : health?.status === "ok" ? "Operational" : "Degraded"} /></dd>
              <dt className="text-ink-3">Simulation</dt>
              <dd>{running ? <StatusBadge status="running" label={`${ov.running_simulations.length} running`} /> : active ? <StatusBadge status="completed" /> : <StatusBadge status="idle" label="None run yet" />}</dd>
              <dt className="text-ink-3">Scenario</dt>
              <dd className="truncate text-ink">{active ? `${active.scenario_name} · ${STRATEGY_LABEL[active.strategy]}` : "Initial network state"}</dd>
              <dt className="text-ink-3">Last update</dt>
              <dd className="num text-ink-2">{when(active?.completed_at)}</dd>
            </dl>
          </section>

          <section className="flex-1 rounded-xl border border-line bg-surface">
            <dl className="grid grid-cols-2 [&>div:nth-child(even)]:border-l [&>div:nth-child(even)]:border-line [&>div:nth-child(n+3)]:border-t [&>div:nth-child(n+3)]:border-line">
              <Figure label="Available beds" value={fmt(s.available_beds, 0)} hint={`of ${fmt(s.total_beds, 0)} usable`} tone={s.available_beds < 0.1 * s.total_beds ? "crit" : undefined} />
              <Figure label="Ambulances busy" value={`${s.active_ambulances} / ${s.ambulances}`} hint={`${s.available_ambulances} available`} tone={s.active_ambulances >= 0.8 * s.ambulances ? "warn" : undefined} />
              <Figure label="Demand" value={<>{fmt(s.demand_rate, 1)}<span className="text-[14px] text-ink-3"> /h</span></>} hint={active ? `synthetic, at hour ${ov.view.hour}` : "synthetic baseline"} />
              <Figure label="Hospital supply" value={fmt(s.hospital_inventory.consumables, 0)} hint={`consumables · ${fmt(s.hospital_inventory.critical_kits, 0)} critical kits`} tone={s.short_hospitals.length ? "warn" : undefined} />
              <Figure label="Depot inventory" value={fmt(s.depot_inventory.consumables, 0)} hint={`consumables in ${s.depots} depots`} />
              <Figure label="Unmet demand" value={active?.metrics ? fmt(active.metrics.unmet_demand, 0) : "–"} hint={active?.metrics ? `of ${fmt(active.metrics.demand_total, 0)} units, ${pct(active.metrics.unmet_fraction)}` : "no run yet"} tone={active?.metrics && active.metrics.unmet_demand > 0 ? "warn" : undefined} />
            </dl>
          </section>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Emergency demand" subtitle={active ? active.scenario_name : "Baseline synthetic demand. Run a scenario to see a timeline."}
          actions={<Segmented label="Demand view" value={demandView} onChange={setDemandView} options={[{ value: "timeline", label: "Timeline" }, { value: "zones", label: "By zone" }]} />}>
          {demandView === "timeline" ? (
            <ChartFrame title="Arrivals and unmet demand per simulated hour" unit="demand units" height={260}
              legend={[{ label: "Arrivals", color: "var(--s1)" }, { label: "Unmet", color: "var(--s2)" }]}
              empty={rows.length ? undefined : "No simulation yet. Launch one from the Scenario Laboratory."}>
              <ResponsiveContainer>
                <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                  <defs>
                    <linearGradient id="arr-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--s1)" stopOpacity={0.22} /><stop offset="1" stopColor="var(--s1)" stopOpacity={0.02} /></linearGradient>
                    <linearGradient id="unmet-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--s2)" stopOpacity={0.45} /><stop offset="1" stopColor="var(--s2)" stopOpacity={0.05} /></linearGradient>
                  </defs>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="t" {...axisProps} axisLine={false} tickFormatter={(t) => `${t}h`} minTickGap={32} />
                  <YAxis {...axisProps} axisLine={false} allowDecimals={false} />
                  <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} />
                  <Area type="monotone" dataKey="arrivals" name="Arrivals" stroke="var(--s1)" strokeWidth={1.75} fill="url(#arr-fill)" isAnimationActive={false} />
                  <Area type="monotone" dataKey="unmet" name="Unmet" stroke="var(--s2)" strokeWidth={2} fill="url(#unmet-fill)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartFrame>
          ) : (
            <ChartFrame title={active ? `Demand rate by zone at hour ${ov.view.hour}` : "Baseline demand rate by zone"} unit="demand units per hour" height={260}>
              <ResponsiveContainer>
                <BarChart data={zoneData} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap={6}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="name" {...axisProps} axisLine={false} interval={0} angle={-35} textAnchor="end" height={56} />
                  <YAxis {...axisProps} axisLine={false} />
                  <Tooltip {...tooltipProps} />
                  <Bar dataKey="rate" name="Demand rate" fill="var(--s1)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </ChartFrame>
          )}
        </Card>

        <Card title="Alerts" subtitle={`${ov.alerts.length} from the ${active ? "active simulation state" : "initial state"}`}>
          {ov.alerts.length === 0 ? (
            <p className="text-[13px] leading-relaxed text-ink-3">No alerts. Thresholds: occupancy at or above 90%, stock below 25% of par, unmet demand, at least 80% of ambulances busy, closed links.</p>
          ) : (
            <ul className="-mx-2 flex max-h-[292px] flex-col overflow-y-auto">
              {ov.alerts.map((a, i) => (
                <li key={i} className="flex items-start gap-2.5 rounded-lg px-2 py-2 text-[13px] leading-snug">
                  {a.severity === "critical" ? <AlertOctagon className="mt-0.5 size-4 shrink-0 text-crit-ink" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />}
                  <span className="text-ink-2"><span className={cx("mr-1.5 font-medium", a.severity === "critical" ? "text-crit-ink" : "text-warn-ink")}>{a.severity === "critical" ? "Critical" : "Warning"}</span>{a.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="xl:col-span-2" title="Hospital capacity" subtitle="Occupied of usable beds, most occupied first. The tick marks the 90% alert threshold."
          actions={<span className="num text-[12.5px] whitespace-nowrap text-ink-3">{fmt(s.occupied_beds, 0)} / {fmt(s.total_beds, 0)} beds</span>}>
          <ul className="grid grid-cols-1 gap-x-8 gap-y-1 md:grid-cols-2">
            {hospitals.map((h) => {
              const usable = h.effective_beds ?? h.total_beds;
              const occ = Math.min(1, h.occupancy_ratio ?? h.occupied_beds / Math.max(1, usable));
              const bad = h.operational_status !== "operational";
              const ink = bad ? STATUS_INK[h.operational_status] : occ >= 0.9 ? "var(--warn)" : "var(--ink-2)";
              return (
                <li key={h.id} className="flex items-center gap-3 py-2">
                  <OccupancyRing value={occ} size={30} stroke={3} color={ink} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[13.5px] text-ink" title={h.name}>{shortName(h.name)} <span className="text-[12px] text-ink-3">{h.facility_type}</span></span>
                      <span className="num shrink-0 text-[12.5px]" style={{ color: ink }}>{Math.round(occ * 100)}%</span>
                    </div>
                    <div className="relative mt-1.5 h-1.5 rounded-full bg-surface-3">
                      <div className="h-full rounded-full" style={{ width: `${occ * 100}%`, background: ink }} />
                      <span className="absolute -top-0.5 h-2.5 w-px bg-ink-3" style={{ left: "90%" }} aria-hidden />
                    </div>
                    <div className="mt-1 flex justify-between text-[12px] text-ink-3">
                      <span className="num">{h.occupied_beds} of {usable} beds{usable !== h.total_beds ? ` (${h.total_beds} total)` : ""}</span>
                      {bad ? <span style={{ color: ink }}>{h.operational_status}</span> : <span className="num">{h.available_beds} free</span>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Red / Blue exercise" subtitle="Red Team finds the problems, Blue Team proposes fixes"
          actions={<Link href={ov.latest_exercise ? `/scenarios?exercise=${ov.latest_exercise.id}` : "/scenarios"} className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Open <ArrowUpRight className="size-3.5" aria-hidden /></Link>}>
          {!ov.latest_exercise ? (
            <p className="text-[13px] text-ink-3">No exercises yet. In the <Link href="/scenarios" className="text-accent hover:underline">Scenario Laboratory</Link>, start one on any scenario or let the Red Team design an emergency.</p>
          ) : (() => {
            const x = ov.latest_exercise;
            return (
              <div className="flex flex-col gap-4 text-[13px]">
                <div>
                  <div className="truncate font-medium text-ink">{x.scenario_name}</div>
                  <div className="mt-0.5 text-[12px] text-ink-3">{when(x.started_at)}</div>
                </div>
                <dl className="grid grid-cols-3 gap-3">
                  <div><dt className="text-[12px] text-ink-3">Problems found</dt><dd className="num mt-0.5 text-[20px] leading-7 text-ink">{x.problems}</dd></div>
                  <div><dt className="text-[12px] text-ink-3">Critical</dt><dd className={`num mt-0.5 text-[20px] leading-7 ${x.critical ? "text-crit-ink" : "text-ink"}`}>{x.critical}</dd></div>
                  <div><dt className="text-[12px] text-ink-3">Fixes proposed</dt><dd className="num mt-0.5 text-[20px] leading-7 text-ink">{x.fixes}</dd></div>
                </dl>
                <div className="border-t border-line pt-3 text-ink-2">
                  {x.status === "completed" && x.solved + x.reduced > 0 ? <>Fixes tested: <span className="text-ok-ink">{x.solved} solved</span>, {x.reduced} reduced.</>
                    : x.status === "awaiting_approval" ? "Waiting for you to choose which fixes to test."
                    : <StatusBadge status={x.status} />}
                </div>
              </div>
            );
          })()}
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Scenarios and runs" subtitle="Crisis scenarios in the laboratory and their latest runs"
          actions={<Link href="/scenarios" className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Laboratory <ArrowUpRight className="size-3.5" aria-hidden /></Link>}>
          {!sims.data ? <div className="h-40 animate-pulse rounded-lg bg-surface-2" /> : sims.data.length === 0 ? (
            <p className="text-[13px] text-ink-3">No runs yet. <Link href="/scenarios?new=1" className="text-accent hover:underline">Create a scenario</Link> to start.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {sims.data.slice(0, 6).map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px] first:pt-0 last:pb-0">
                  <span className="min-w-0">
                    <Link href={`/digital-twin`} onClick={() => api.post(`/api/simulations/${s.id}/activate`).then(reloadOverview, () => {})} className="block truncate text-ink hover:text-accent">{s.scenario_name}</Link>
                    <span className="block text-[12px] text-ink-3">{STRATEGY_LABEL[s.strategy] || s.strategy} · {when(s.completed_at || s.started_at)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    {s.metrics && <span className="num text-[12px] text-ink-3">{s.metrics.unmet_demand} unmet</span>}
                    <StatusBadge status={s.status} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Recent experiments" subtitle="Paired-seed strategy comparisons"
          actions={<Link href="/experiments" className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Experiment Studio <ArrowUpRight className="size-3.5" aria-hidden /></Link>}>
          {!exps.data ? <div className="h-40 animate-pulse rounded-lg bg-surface-2" /> : exps.data.length === 0 ? (
            <p className="text-[13px] text-ink-3">No experiments yet. Compare strategies across paired seeds in <Link href="/experiments" className="text-accent hover:underline">Experiment Studio</Link>.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {exps.data.slice(0, 6).map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px] first:pt-0 last:pb-0">
                  <span className="min-w-0">
                    <Link href={`/experiments/${e.id}`} className="block truncate text-ink hover:text-accent">{e.name}</Link>
                    <span className="block text-[12px] text-ink-3">{e.scenario_name} · {e.selected_strategies.map((x) => STRATEGY_LABEL[x] || x).join(" vs ")} · {e.trial_count} trials</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    {e.status === "running" && e.progress && <span className="num text-[12px] text-ink-3">{e.progress.done}/{e.progress.total}</span>}
                    <StatusBadge status={e.status} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <nav aria-label="Quick actions" className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { href: "/scenarios?new=1", icon: Plus, label: "Create scenario", hint: "Configure a disruption" },
          { href: "/digital-twin", icon: Network, label: "Open Digital Twin", hint: "Inspect any entity, replay any hour" },
          { href: "/experiments", icon: FlaskConical, label: "Compare strategies", hint: `${ov.counts.experiments || 0} experiments so far` },
          { href: ov.latest_report ? `/reports/${ov.latest_report.id}` : "/reports", icon: FileText, label: "Latest report", hint: ov.latest_report ? ov.latest_report.title : "No report yet" },
        ].map((q) => (
          <Link key={q.label} href={q.href} className="group flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 transition-colors hover:border-line-strong hover:bg-surface-2">
            <q.icon className="size-4 shrink-0 text-ink-3 transition-colors group-hover:text-accent" aria-hidden />
            <span className="min-w-0 flex-1"><span className="block text-[13.5px] text-ink">{q.label}</span><span className="block truncate text-[12px] text-ink-3">{q.hint}</span></span>
            <ArrowUpRight className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
          </Link>
        ))}
      </nav>
    </>
  );
}

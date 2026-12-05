"use client";

import { AlertOctagon, AlertTriangle, ArrowUpRight, CheckCircle2, CircleDashed, FileText, FlaskConical, Network, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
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
import { NatureTag, SeverityTag, ThreatIcon } from "@/components/intel";
import { clock as ist, CommandSummary, RISK, Threat, threatFeatures, when as whenIn } from "@/lib/intel";
import { Advanced, useViewMode } from "@/lib/view-mode";

const STATUS: Record<string, { label: string; text: string; ink: string; Icon: typeof CheckCircle2 }> = {
  normal: { label: "Normal", ink: "text-ok-ink", Icon: CheckCircle2, text: "No facility critical, no shortages and no unmet demand in the last 6 simulated hours." },
  under_pressure: { label: "Under pressure", ink: "text-warn-ink", Icon: AlertTriangle, text: "Three or more facilities above 90% occupancy, a supply shortage, a waiting queue above 10, or some unmet demand." },
  critical: { label: "Critical", ink: "text-crit-ink", Icon: AlertOctagon, text: "Two or more facilities critical or offline, or at least 10% of demand unmet over the last 6 simulated hours." },
  recovering: { label: "Recovering", ink: "text-accent", Icon: CircleDashed, text: "Back within normal thresholds after a period outside them in the previous 6 simulated hours." },
};

function Figure({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "warn" | "crit" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-5 py-4">
      <dt className="truncate text-[12.5px] text-ink-3">{label}</dt>
      <dd className={cx("display num text-[34px]", tone === "crit" ? "text-crit-ink" : tone === "warn" ? "text-warn-ink" : "text-ink")}>{value}</dd>
      {hint && <dd className="truncate text-[12px] text-ink-3">{hint}</dd>}
    </div>
  );
}

export default function Dashboard() {
  const { overview: ov, overviewError, reloadOverview } = useTwin();
  const [demandView, setDemandView] = useState<"timeline" | "zones">("timeline");
  const simId = ov?.view.simulation_id;
  const sims = useApi<Simulation[]>("/api/simulations?limit=8", 8000);
  const exps = useApi<Experiment[]>("/api/experiments?limit=6", 8000);
  const map = useApi<NetworkView>(ov ? (simId ? `/api/network?simulation_id=${simId}&hour=${ov.view.hour}` : "/api/network?view=initial") : null);
  const cc = useApi<CommandSummary>("/api/intelligence/summary", 60_000);
  const threats = useApi<{ threats: Threat[] }>("/api/intelligence/threats", 60_000);
  const { mode } = useViewMode();
  const hazards = useMemo(() => (map.data && threats.data ? threatFeatures(threats.data.threats.filter((t) => t.exposure.in_region && t.risk.level !== "none"), map.data) : null), [map.data, threats.data]);

  if (overviewError && !ov) return <><PageHeader title="Command Centre" /><ErrorState message={overviewError} onRetry={reloadOverview} /></>;
  if (!ov) return <><PageHeader title="Command Centre" /><Loading label="Loading network state" /></>;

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
        title="Command Centre"
        description="What is happening now, what could happen next, and what to do about it, across the Bengaluru healthcare network."
        actions={
          <>
            <Button href="/prepare" icon={<Plus className="size-4" />}>Plan for a threat</Button>
            <Button href="/mission" variant="primary" icon={<Play className="size-4" />}>Run an emergency simulation</Button>
          </>
        }
      />

      <CommandBoard cc={cc.data} error={cc.error} reload={cc.reload} />

      <h2 className="display mt-10 mb-3 text-[28px]">The network and its resources</h2>
      {/* Hero: the city at night, with the network's state written over it */}
      <section aria-label="Bengaluru network" className="relative mb-4 overflow-hidden rounded-2xl border border-line bg-[var(--map-bg)]">
        <div className="relative h-[620px] max-md:h-[460px]">
          {map.data ? <TwinMap view={map.data} filters={DEFAULT_FILTERS} compact hazards={hazards} className="absolute! inset-0 h-full w-full" />
            : map.error ? <div className="p-4"><ErrorState message={map.error} onRetry={map.reload} /></div> : null}
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 p-5 max-md:p-3">
          <div className="pointer-events-auto max-w-[400px] rounded-xl border border-[rgb(120_150_200/0.16)] bg-[rgb(13_21_36/0.84)] px-5 py-4 shadow-[var(--shadow-float)] backdrop-blur-md">
            <p className="text-[13px] text-ink-2">
              Bengaluru network{active ? <> at <span className="num text-ink">hour {ov.view.hour}{ov.view.duration ? ` of ${ov.view.duration}` : ""}</span></> : ", before any emergency"}
            </p>
            <div className={cx("display mt-2 flex items-center gap-3 text-[58px] max-md:text-[42px]", st.ink)}>
              <st.Icon className="size-10 shrink-0 max-md:size-7" strokeWidth={2.25} aria-hidden />
              <span>{st.label}</span>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-2">{st.text}</p>
            <Link href="/mission" className="mt-4 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent text-[14.5px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_84%,white)]">
              Start a mission <ArrowUpRight className="size-4" aria-hidden />
            </Link>
            <p className="mt-4 flex flex-wrap items-center gap-x-2 border-t border-line pt-3 text-[13px] text-ink-3">
              {running ? <StatusBadge status="running" label={`${ov.running_simulations.length} running`} /> : null}
              <span className="truncate text-ink">{active ? active.scenario_name : "Initial network state"}</span>
              {active && <span>{STRATEGY_LABEL[active.strategy]}</span>}
            </p>
          </div>
          <Link href="/digital-twin" className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-[rgb(120_150_200/0.16)] bg-[rgb(13_21_36/0.84)] px-3 py-2 text-[13px] whitespace-nowrap text-ink-2 backdrop-blur-md transition-colors hover:text-ink max-md:hidden">
            Open Live Situation <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </div>

        <dl className="grid grid-cols-6 border-t border-line bg-surface max-xl:grid-cols-3 max-sm:grid-cols-2 [&>div]:border-line [&>div+div]:border-l max-xl:[&>div:nth-child(4)]:border-l-0 max-xl:[&>div:nth-child(n+4)]:border-t">
          <Figure label="Beds free" value={fmt(s.available_beds, 0)} hint={`of ${fmt(s.total_beds, 0)} usable`} tone={s.available_beds < 0.1 * s.total_beds ? "crit" : undefined} />
          <Figure label="Ambulances out" value={`${s.active_ambulances}/${s.ambulances}`} hint={`${s.available_ambulances} free`} tone={s.active_ambulances >= 0.8 * s.ambulances ? "warn" : undefined} />
          <Figure label="Emergency calls" value={<>{fmt(s.demand_rate, 1)}<span className="text-[18px] text-ink-3"> /h</span></>} hint={active ? `at hour ${ov.view.hour}` : "normal day"} />
          <Figure label="Not admitted" value={active?.metrics ? pct(active.metrics.unmet_fraction) : "–"} hint={active?.metrics ? `${fmt(active.metrics.unmet_demand, 0)} of ${fmt(active.metrics.demand_total, 0)} patients` : "no run yet"} tone={active?.metrics && active.metrics.unmet_demand > 0 ? "warn" : undefined} />
          <Figure label="Hospital supplies" value={fmt(s.hospital_inventory.consumables, 0)} hint={`${fmt(s.hospital_inventory.critical_kits, 0)} critical kits`} tone={s.short_hospitals.length ? "warn" : undefined} />
          <Figure label="Depot stock" value={fmt(s.depot_inventory.consumables, 0)} hint={`in ${s.depots} depots`} />
        </dl>
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {mode === "advanced" && <Card className="xl:col-span-2" title="Emergency demand" subtitle={active ? active.scenario_name : "Baseline synthetic demand. Run a scenario to see a timeline."}
          actions={<Segmented label="Demand view" value={demandView} onChange={setDemandView} options={[{ value: "timeline", label: "Timeline" }, { value: "zones", label: "By zone" }]} />}>
          {demandView === "timeline" ? (
            <ChartFrame title="Arrivals and unmet demand per simulated hour" unit="demand units" height={260}
              legend={[{ label: "Arrivals", color: "var(--s1)" }, { label: "Unmet", color: "var(--s2)" }]}
              empty={rows.length ? undefined : "No simulation yet. Launch one from the Emergency Scenarios."}>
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
        </Card>}

        <Card title="Alerts from the latest run" subtitle={`${ov.alerts.length} from the ${active ? "simulation shown on the map" : "initial state"}`}>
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

        <Card title="Latest emergency simulation" subtitle="Red Team finds the problems, Blue Team proposes fixes"
          actions={<Link href={ov.latest_exercise ? `/mission?exercise=${ov.latest_exercise.id}` : "/mission"} className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Open <ArrowUpRight className="size-3.5" aria-hidden /></Link>}>
          {!ov.latest_exercise ? (
            <p className="text-[13px] text-ink-3">No exercises yet. In the <Link href="/scenarios" className="text-accent hover:underline">Emergency Scenarios</Link>, start one on any scenario or let the Red Team design an emergency.</p>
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
        <Advanced><Card title="Recent experiments" subtitle="Strategies compared over repeated runs"
          actions={<Link href="/experiments" className="flex items-center gap-1 text-[13px] whitespace-nowrap text-ink-2 transition-colors hover:text-ink">Compare Response Plans <ArrowUpRight className="size-3.5" aria-hidden /></Link>}>
          {!exps.data ? <div className="h-40 animate-pulse rounded-lg bg-surface-2" /> : exps.data.length === 0 ? (
            <p className="text-[13px] text-ink-3">No experiments yet. Compare strategies over repeated runs in <Link href="/experiments" className="text-accent hover:underline">Compare Response Plans</Link>.</p>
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
        </Card></Advanced>
      </div>

      <nav aria-label="Quick actions" className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { href: "/scenarios?new=1", icon: Plus, label: "Create scenario", hint: "Configure a disruption" },
          { href: "/digital-twin", icon: Network, label: "Open Live Situation", hint: "Inspect any entity, replay any hour" },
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


/** The seven questions a manager asks first, answered from live intelligence. */
function CommandBoard({ cc, error, reload }: { cc?: CommandSummary; error: string | null; reload: () => void }) {
  if (error && !cc) return <ErrorState message={`Live intelligence is unavailable: ${error}. Simulations and scenarios still work.`} onRetry={reload} />;
  if (!cc) return <div className="h-64 animate-pulse rounded-2xl bg-surface" />;
  const top = cc.highest;
  const r = cc.resources;
  const box = "rounded-2xl border border-line bg-surface p-5";
  const h = "text-[13px] text-ink-3";
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <section className={cx(box, "lg:row-span-2 flex flex-col")} aria-label="What is happening now">
        <h2 className={h}>What is happening now</h2>
        {top ? (
          <>
            <div className={cx("display mt-2 text-[44px] leading-none", RISK[top.risk.level].ink)}>{cc.threats_now + cc.threats_next} threat{cc.threats_now + cc.threats_next === 1 ? "" : "s"}</div>
            <p className="mt-2 text-[14px] text-ink-2">{cc.threats_now} happening now, {cc.threats_next} expected in the next 72 hours.</p>
            <div className="mt-5 rounded-xl border border-line bg-surface-2 p-4">
              <div className="flex flex-wrap items-center gap-2"><ThreatIcon subtype={top.subtype} className="size-4 text-ink-2" /><SeverityTag severity={top.severity} /><NatureTag nature={top.nature} /></div>
              <div className="mt-2 text-[16px] leading-snug font-semibold text-ink">{top.title}</div>
              <p className="mt-1 text-[13px] text-ink-2">{top.status === "active" ? "Happening now" : `Starts ${whenIn(top.starts_at)}`} · {top.impact["24"]?.headline}</p>
              <Link href={`/prepare?threat=${encodeURIComponent(top.id)}`} className="mt-3 inline-flex h-9 items-center gap-2 rounded-xl bg-accent px-4 text-[13.5px] font-semibold text-[var(--accent-ink)]">Plan for this <ArrowUpRight className="size-4" aria-hidden /></Link>
            </div>
          </>
        ) : (
          <>
            <div className="display mt-2 flex items-center gap-3 text-[40px] leading-none text-ok-ink"><CheckCircle2 className="size-8" aria-hidden />All clear</div>
            <p className="mt-3 text-[14px] text-ink-2">No live threat is expected to affect the network in the next 72 hours.</p>
          </>
        )}
        <div className="mt-auto pt-5">
          <h3 className={h}>Resources available</h3>
          <dl className="mt-2 grid grid-cols-2 gap-3 text-[13px]">
            <div><dt className="text-ink-3">Beds free</dt><dd className="num text-[20px] text-ink">{r.available_beds.toLocaleString("en-GB")}<span className="text-[13px] text-ink-3"> / {r.total_beds}</span></dd></div>
            <div><dt className="text-ink-3">Ambulances free</dt><dd className="num text-[20px] text-ink">{r.available_ambulances}<span className="text-[13px] text-ink-3"> / {r.ambulances}</span></dd></div>
            <div><dt className="text-ink-3">Hospital supplies</dt><dd className="num text-[20px] text-ink">{Math.round(r.hospital_inventory.consumables).toLocaleString("en-GB")}</dd></div>
            <div><dt className="text-ink-3">Shortest stock cover</dt><dd className="num text-[20px] text-ink">{Math.min(...r.stock_cover.map((x) => x.resources.consumables?.hours_to_shortage ?? 999))} h</dd></div>
          </dl>
          <p className="mt-2 text-[12px] text-ink-3">Resources reflect the latest simulation on the map; stock cover assumes normal demand and no deliveries.</p>
        </div>
      </section>

      <section className={box} aria-label="What could happen next">
        <h2 className={h}>What could happen next</h2>
        {cc.top_threats.length === 0 ? <p className="mt-3 text-[14px] text-ink-2">Nothing expected. <Link href="/monitor" className="text-accent hover:underline">Emergency Monitoring</Link> shows everything being watched.</p> : (
          <ul className="mt-2 divide-y divide-line">
            {cc.top_threats.slice(0, 4).map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2.5 text-[14px]">
                <span className={cx("size-2 shrink-0 rounded-full", { low: "bg-ink-3", moderate: "bg-warn", high: "bg-serious", severe: "bg-crit" }[t.severity])} aria-hidden />
                <Link href={`/monitor`} className="min-w-0 flex-1 truncate text-ink hover:text-accent" title={t.title}>{t.title}</Link>
                <span className="shrink-0 text-[12.5px] text-ink-3">{t.status === "active" ? "now" : whenIn(t.starts_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={box} aria-label="Decisions needing approval">
        <h2 className={h}>Needs your approval</h2>
        {cc.pending_proposals.length === 0 ? <p className="mt-3 text-[14px] text-ink-2">Nothing waiting. Plans you prepare appear here until you approve or reject them.</p> : (
          <ul className="mt-2 divide-y divide-line">
            {cc.pending_proposals.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5 text-[14px]">
                <span className="min-w-0 flex-1 truncate text-ink">{p.name}<span className="block truncate text-[12.5px] text-ink-3">{p.threat_titles.join(" · ")}</span></span>
                <Button size="sm" href={`/prepare?proposal=${p.id}`}>Review</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={box} aria-label="Hospitals at risk">
        <h2 className={h}>Hospitals at risk</h2>
        {cc.hospitals_at_risk.length === 0 ? <p className="mt-3 text-[14px] text-ink-2">No hospital is in a threatened area or under strain.</p> : (
          <ul className="mt-2 divide-y divide-line">
            {cc.hospitals_at_risk.slice(0, 5).map((x) => (
              <li key={x.id} className="py-2 text-[14px]"><span className="text-ink">{x.name}</span><span className="block text-[12.5px] text-ink-3">{[...new Set(x.threats)].join(", ")}</span></li>
            ))}
          </ul>
        )}
      </section>

      <section className={box} aria-label="Areas that could be affected">
        <h2 className={h}>Areas that could be affected</h2>
        {cc.areas_at_risk.length === 0 ? <p className="mt-3 text-[14px] text-ink-2">No district is in a threatened area.</p> : (
          <ul className="mt-2 divide-y divide-line">
            {cc.areas_at_risk.slice(0, 5).map((z) => (
              <li key={z.id} className="flex items-center justify-between gap-3 py-2 text-[14px]">
                <span className="min-w-0 truncate text-ink">{z.name}<span className="block text-[12.5px] text-ink-3">{[...new Set(z.threats)].join(", ")}</span></span>
                <span className="num shrink-0 text-[12.5px] text-ink-3">{z.population.toLocaleString("en-GB")} people</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={cx(box, "lg:col-span-3")} aria-label="What to do">
        <h2 className={h}>What you should do</h2>
        {cc.actions.length === 0 ? <p className="mt-3 text-[14px] text-ink-2">No action needed now. Keep the plans for the most likely emergencies up to date in <Link href="/scenarios" className="text-accent hover:underline">Emergency Scenarios</Link>.</p> : (
          <ul className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 md:grid-cols-2">
            {cc.actions.map((a, i) => <li key={i} className="flex gap-3 text-[14px] text-ink-2"><span className="num mt-0.5 text-[12px] text-ink-3">{i + 1}</span><span>{a.action}<span className="block text-[12px] text-ink-3">for: {a.threat}</span></span></li>)}
          </ul>
        )}
        <Advanced>
          <p className="mt-4 border-t border-line pt-3 text-[12px] text-ink-3">
            Sources: {cc.sources.map((x) => `${x.name} (${x.status}${x.freshness ? `, ${x.freshness}` : ""})`).join(" · ")} · generated {ist(cc.generated_at)}
          </p>
        </Advanced>
      </section>
    </div>
  );
}

"use client";

import { Activity, FileText, FlaskConical, Network, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { Button, Card, cx, ErrorState, Loading, PageHeader, Segmented, Stat, StatusBadge } from "@/components/ui";
import { fmt, pct, STRATEGY_LABEL, when } from "@/lib/format";
import { useTwin } from "@/lib/twin-context";

const AGENT_NAMES: Record<string, string> = {
  population: "Population", hospital: "Hospital", supply: "Supply Chain", mobility: "Mobility",
  red_team: "Red Team", defence: "Defence", evaluator: "Scientific Evaluator",
};

const STATUS_TEXT: Record<string, string> = {
  normal: "No facility critical, no shortages, no unmet demand in the last 6 simulated hours.",
  under_pressure: "Three or more facilities above 90% occupancy, a supply shortage, a waiting queue above 10, or some unmet demand.",
  critical: "Two or more facilities critical/offline, or at least 10% of demand unmet over the last 6 simulated hours.",
  recovering: "Conditions are back within normal thresholds but were not in the previous 6 simulated hours.",
};

export default function Dashboard() {
  const { overview: ov, overviewError, health, healthError, reloadOverview } = useTwin();
  const [demandView, setDemandView] = useState<"timeline" | "zones">("timeline");

  if (overviewError && !ov) return <><PageHeader title="Overview" /><ErrorState message={overviewError} onRetry={reloadOverview} /></>;
  if (!ov) return <><PageHeader title="Overview" /><Loading label="Loading network state" /></>;

  const s = ov.summary;
  const rows = ov.series?.rows || [];
  const active = ov.active_simulation;
  const hospitals = [...ov.hospitals].sort((a, b) => (b.occupancy_ratio || 0) - (a.occupancy_ratio || 0));
  const hospData = hospitals.map((h) => ({ name: h.name.replace(/ (General|Medical Centre|Community Hospital|District Hospital|Clinic|Regional|Health Centre|Hospital)$/, ""), full: h.name, occupied: h.occupied_beds, available: h.available_beds, status: h.operational_status, ratio: h.occupancy_ratio || 0 }));
  const zoneData = [...ov.zones].sort((a, b) => (b.current_demand_rate ?? b.demand_rate) - (a.current_demand_rate ?? a.demand_rate)).map((z) => ({ name: z.name, rate: +(z.current_demand_rate ?? z.demand_rate).toFixed(2) }));
  const lastUpdate = active?.completed_at;

  return (
    <>
      <PageHeader
        title="Overview"
        description="State of the synthetic healthcare network, the pressure it is under, and what the agents are doing."
        actions={
          <>
            <Button href="/scenarios?new=1" icon={<Plus className="size-4" />}>Create scenario</Button>
            <Button href="/scenarios" variant="primary" icon={<Play className="size-4" />}>Launch simulation</Button>
          </>
        }
      />

      {/* A. System status header */}
      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-line bg-surface px-4 py-3 text-[13px]">
        <span className="flex items-center gap-2"><span className="text-ink-3">System</span><StatusBadge status={healthError ? "offline" : health?.status === "ok" ? "operational" : "degraded"} label={healthError ? "Unavailable" : health?.status === "ok" ? "Operational" : "Degraded"} /></span>
        <span className="flex items-center gap-2"><span className="text-ink-3">Backend</span><StatusBadge status={healthError ? "offline" : "ok"} label={healthError ? "Offline" : "Connected"} /></span>
        <span className="flex items-center gap-2"><span className="text-ink-3">Simulation</span>
          {ov.running_simulations.length ? <StatusBadge status="running" label="Running" /> : active ? <StatusBadge status="completed" /> : <StatusBadge status="idle" label="None run yet" />}
        </span>
        <span className="flex min-w-0 items-center gap-2"><span className="text-ink-3">Scenario</span><span className="truncate text-ink">{active ? `${active.scenario_name} · ${STRATEGY_LABEL[active.strategy]}` : "Initial network state"}</span></span>
        <span className="ml-auto flex items-center gap-2 text-ink-3">Last update <span className="num text-ink-2">{when(lastUpdate) === "–" ? "–" : when(lastUpdate)}</span></span>
      </div>

      {/* B + C */}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
        <div className={cx("col-span-2 rounded-lg border px-4 py-3 md:col-span-3 xl:col-span-1",
          s.network_status === "critical" ? "border-[color-mix(in_oklab,var(--crit)_50%,transparent)]" : s.network_status === "under_pressure" ? "border-[color-mix(in_oklab,var(--warn)_45%,transparent)]" : "border-line", "bg-surface")}>
          <div className="text-[13px] text-ink-3">Network resilience</div>
          <div className="mt-1.5"><StatusBadge status={s.network_status} /></div>
          <p className="mt-2 text-[12px] leading-snug text-ink-3">{STATUS_TEXT[s.network_status]}</p>
        </div>
        <Stat label="Hospitals" value={s.hospitals} hint={`${s.zones} population zones`} />
        <Stat label="Available beds" value={fmt(s.available_beds, 0)} hint={`of ${fmt(s.total_beds, 0)} usable`} tone={s.available_beds < 0.1 * s.total_beds ? "crit" : undefined} />
        <Stat label="Active ambulances" value={`${s.active_ambulances} / ${s.ambulances}`} hint={`${s.available_ambulances} available`} />
        <Stat label="Hospital supply stock" value={fmt(s.hospital_inventory.consumables, 0)} hint={`consumable units · ${fmt(s.hospital_inventory.critical_kits, 0)} critical kits`} tone={s.short_hospitals.length ? "warn" : undefined} />
        <Stat label="Depot inventory" value={fmt(s.depot_inventory.consumables, 0)} hint={`consumable units in ${s.depots} depots`} />
        <Stat label="Synthetic demand" value={`${fmt(s.demand_rate, 1)}/h`} hint={active ? `at hour ${ov.view.hour} of the run` : "baseline rate"} />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* D. Demand */}
        <Card className="xl:col-span-2" title="Emergency demand" subtitle={active ? `${active.scenario_name} · seed ${active.random_seed}` : "Baseline synthetic demand. Run a scenario to see a timeline."}
          actions={<Segmented label="Demand view" value={demandView} onChange={setDemandView} options={[{ value: "timeline", label: "Scenario timeline" }, { value: "zones", label: "By zone" }]} />}>
          {demandView === "timeline" ? (
            <ChartFrame title="Demand arrivals and unmet demand per simulated hour" unit="demand units" height={240}
              legend={[{ label: "Arrivals", color: "var(--s1)" }, { label: "Unmet", color: "var(--s2)" }]}
              empty={rows.length ? undefined : "No simulation yet. Launch one from the Scenario Laboratory."}>
              <ResponsiveContainer>
                <AreaChart data={rows} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                  <YAxis {...axisProps} allowDecimals={false} />
                  <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} />
                  <Area type="monotone" dataKey="arrivals" name="Arrivals" stroke="var(--s1)" strokeWidth={2} fill="var(--s1)" fillOpacity={0.12} isAnimationActive={false} />
                  <Area type="monotone" dataKey="unmet" name="Unmet" stroke="var(--s2)" strokeWidth={2} fill="var(--s2)" fillOpacity={0.15} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartFrame>
          ) : (
            <ChartFrame title={active ? `Demand rate by zone at hour ${ov.view.hour}` : "Baseline demand rate by zone"} unit="demand units per hour" height={240}>
              <ResponsiveContainer>
                <BarChart data={zoneData} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="name" {...axisProps} interval={0} angle={-35} textAnchor="end" height={56} />
                  <YAxis {...axisProps} />
                  <Tooltip {...tooltipProps} />
                  <Bar dataKey="rate" name="Demand rate" fill="var(--s1)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </ChartFrame>
          )}
        </Card>

        {/* G. Alerts */}
        <Card title="Critical alerts" subtitle={`${ov.alerts.length} from the ${active ? "active simulation state" : "initial state"}`}>
          {ov.alerts.length === 0 ? (
            <p className="text-[13px] text-ink-3">No alerts. Thresholds: occupancy at or above 90%, stock below 25% of par, unmet demand, at least 80% of ambulances busy, closed links.</p>
          ) : (
            <ul className="flex max-h-[262px] flex-col gap-2 overflow-y-auto pr-1">
              {ov.alerts.map((a, i) => (
                <li key={i} className="flex items-start gap-2 text-[13px]">
                  <StatusBadge status={a.severity === "critical" ? "critical" : "warning"} label={a.severity === "critical" ? "Critical" : "Warning"} />
                  <span className="text-ink-2">{a.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* E. Capacity */}
        <Card className="xl:col-span-2" title="Hospital capacity" subtitle="Occupied and available usable beds, sorted by occupancy">
          <ChartFrame title="Beds by facility" unit="beds" height={260} legend={[{ label: "Occupied", color: "var(--s1)" }, { label: "Available", color: "var(--s3)" }]}>
            <ResponsiveContainer>
              <BarChart data={hospData} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap={6}>
                <CartesianGrid {...gridProps} horizontal={false} vertical />
                <XAxis type="number" {...axisProps} />
                <YAxis type="category" dataKey="name" {...axisProps} width={104} />
                <Tooltip {...tooltipProps} labelFormatter={(_, p) => { const d = p?.[0]?.payload; return d ? `${d.full} · ${pct(d.ratio, 0)} · ${d.status}` : ""; }} />
                <Bar dataKey="occupied" stackId="a" name="Occupied" fill="var(--s1)" isAnimationActive={false} />
                <Bar dataKey="available" stackId="a" name="Available" fill="var(--s3)" radius={[0, 4, 4, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </ChartFrame>
          <div className="mt-3 flex flex-wrap gap-2">
            {hospitals.filter((h) => h.operational_status !== "operational").map((h) => (
              <span key={h.id} className="flex items-center gap-1.5 text-[12px] text-ink-2"><StatusBadge status={h.operational_status} /> {h.name}</span>
            ))}
            {hospitals.every((h) => h.operational_status === "operational") && <span className="text-[12px] text-ink-3">All facilities operational.</span>}
          </div>
        </Card>

        {/* F. Agents */}
        <Card title="Agent activity" subtitle="Latest decision per agent" actions={<Link href="/agents" className="text-[13px] text-accent hover:underline">Command centre</Link>}>
          <ul className="flex flex-col gap-2.5">
            {Object.entries(AGENT_NAMES).map(([id, name]) => {
              const st = ov.agents[id]?.state || "idle";
              const dec = ov.recent_decisions.find((d) => d.agent_id === id);
              return (
                <li key={id} className="text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{name}</span>
                    <StatusBadge status={st} />
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[12px] text-ink-3">{dec ? dec.explanation : "No decisions recorded yet."}</p>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      {/* H. Quick actions */}
      <Card className="mt-4" title="Quick actions">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {[
            { href: "/scenarios?new=1", icon: Plus, label: "Create scenario", hint: "Configure a disruption" },
            { href: "/scenarios", icon: Play, label: "Launch simulation", hint: "Run a saved scenario" },
            { href: "/digital-twin", icon: Network, label: "Open Digital Twin", hint: "Inspect entities" },
            { href: "/experiments", icon: FlaskConical, label: "Compare experiments", hint: `${ov.counts.experiments || 0} experiments` },
            { href: ov.latest_report ? `/reports/${ov.latest_report.id}` : "/reports", icon: FileText, label: "View latest report", hint: ov.latest_report ? ov.latest_report.title : "No report yet" },
          ].map((q) => (
            <Link key={q.label} href={q.href} className="flex items-start gap-3 rounded-md border border-line bg-surface-2 px-3 py-2.5 hover:border-line-strong hover:bg-surface-3">
              <q.icon className="mt-0.5 size-4 text-accent" aria-hidden />
              <span className="min-w-0"><span className="block text-[14px] text-ink">{q.label}</span><span className="block truncate text-[12px] text-ink-3">{q.hint}</span></span>
            </Link>
          ))}
        </div>
      </Card>
      {active?.metrics && (
        <p className="mt-3 flex items-center gap-2 text-[12px] text-ink-3"><Activity className="size-3.5" aria-hidden />
          Active run: {fmt(active.metrics.unmet_demand, 0)} unmet of {fmt(active.metrics.demand_total, 0)} demand units ({pct(active.metrics.unmet_fraction)}), mean wait {fmt(active.metrics.avg_wait_hours, 2)} h. Figures are synthetic.</p>
      )}
    </>
  );
}

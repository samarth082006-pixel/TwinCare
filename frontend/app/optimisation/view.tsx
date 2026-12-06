"use client";

import { Calculator, ChevronDown } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { Button, Card, cx, Empty, ErrorState, Field, inputCls, Loading, Notice, PageHeader, StatusBadge, Table, Td, Toggle } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { fmt, pct, STRATEGY_COLOR, STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { OptRun, Simulation } from "@/lib/types";

const ALL = ["baseline", "coordinated", "equity"] as const;
const WEIGHTS = [
  { key: "alpha", label: "Patients not placed (α)", hint: "Default 10. Weight on (priority-weighted) unallocated demand.", max: 1000 },
  { key: "beta", label: "Travel time (β)", hint: "Default 0.02 per minute.", max: 10 },
  { key: "gamma", label: "Cost of bigger hospitals (γ)", hint: "Default 0.5. Cost of using higher-tier facilities.", max: 100 },
  { key: "delta", label: "Fairness between areas (δ)", hint: "Equity only. Default 25.", max: 1000 },
  { key: "equity_lambda", label: "Priority for vulnerable areas (λ)", hint: "Equity only. Default 1.5.", max: 10 },
] as const;

export default function Optimisation() {
  const sims = useApi<Simulation[]>("/api/simulations?limit=40");
  const history = useApi<{ id: string; created_at: string; source: string; simulation_id: string | null; snapshot_hour: number; require_full_coverage: boolean; strategies: string[] }[]>("/api/optimisation");
  const completed = (sims.data || []).filter((s) => s.status === "completed");
  const params = useSearchParams();
  const [simId, setSimId] = useState<string>(params.get("simulation") || "");
  const [hour, setHour] = useState<string>("");
  const [strategies, setStrategies] = useState<string[]>([...ALL]);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [horizon, setHorizon] = useState(4);
  const [full, setFull] = useState(false);
  const [showWeights, setShowWeights] = useState(false);
  const [result, setResult] = useState<OptRun | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const run = async () => {
    setPending(true);
    setError(null);
    try {
      const w = Object.fromEntries(Object.entries(weights).filter(([, v]) => v !== "").map(([k, v]) => [k, +v]));
      const r = await api.post<OptRun>("/api/optimisation/run", {
        simulation_id: simId || null, hour: hour === "" ? null : +hour, strategies, weights: w, horizon_hours: horizon, require_full_coverage: full,
      });
      setResult(r);
      history.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const open = async (id: string) => {
    try {
      setResult(await api.get<OptRun>(`/api/optimisation/${id}`));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const zones = result ? Object.keys(result.results[0]?.summary.zone_unmet_fraction || {}) : [];
  const zoneData = zones.map((z) => Object.fromEntries([["zone", z], ...(result?.results || []).map((r) => [r.strategy, +(100 * (r.summary.zone_unmet_fraction?.[z] || 0)).toFixed(1)])]));
  const hospitals = result ? Object.keys(result.results[0]?.summary.facility_utilisation || {}) : [];
  const utilData = hospitals.map((h) => Object.fromEntries([["hospital", h], ...(result?.results || []).map((r) => [r.strategy, r.summary.facility_utilisation?.[h] == null ? null : +(100 * (r.summary.facility_utilisation[h] as number)).toFixed(1)])]));
  const legend = (result?.results || []).map((r) => ({ label: STRATEGY_LABEL[r.strategy], color: STRATEGY_COLOR[r.strategy] }));

  return (
    <>
      <PageHeader
        title="Patient Routing"
        description="Plan where patients should go over the next few hours. Compare every hospital taking its nearest patients with a coordinated plan, and with one that puts the most vulnerable areas first."
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[380px_1fr]">
        <Card title="Starting point">
          <div className="flex flex-col gap-4">
            <Field label="City state" htmlFor="opt-sim" hint="A moment from a finished run, or a normal day.">
              <select id="opt-sim" className={inputCls} value={simId} onChange={(e) => setSimId(e.target.value)}>
                <option value="">Normal day (no emergency)</option>
                {completed.map((s) => <option key={s.id} value={s.id}>{s.scenario_name} · {STRATEGY_LABEL[s.strategy]}</option>)}
              </select>
            </Field>
            {simId && (
              <Field label="Hour of the run" htmlFor="opt-hour" hint="Leave blank to use the busiest hour.">
                <input id="opt-hour" type="number" min={0} className={inputCls} value={hour} placeholder="most stressed" onChange={(e) => setHour(e.target.value)} />
              </Field>
            )}
            <Field label="Plans to compare">
              <div className="flex flex-col gap-2">
                {ALL.map((s) => (
                  <Toggle key={s} checked={strategies.includes(s)} label={STRATEGY_LABEL[s]}
                    onChange={(v) => setStrategies((cur) => (v ? ALL.filter((x) => cur.includes(x) || x === s) : cur.filter((x) => x !== s)))} />
                ))}
              </div>
            </Field>
            <Field label={`Plan ahead: ${horizon} h`} hint="Patients expected in this many hours are placed.">
              <input type="range" min={1} max={24} value={horizon} onChange={(e) => setHorizon(+e.target.value)} className="accent-[var(--accent)]" aria-label="Planning horizon" />
            </Field>
            <Toggle checked={full} onChange={setFull} label="Every patient must get a bed" />
            {full && <p className="-mt-2 text-[12px] text-ink-3">If the hospitals cannot take every patient, the city plans say so instead of giving a plan.</p>}
            <button onClick={() => setShowWeights((w) => !w)} aria-expanded={showWeights} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink">
              <ChevronDown className={cx("size-4 transition-transform", showWeights && "rotate-180")} /> Advanced: what the plan cares about most
            </button>
            {showWeights && (
              <div className="flex flex-col gap-3">
                <p className="text-[12px] text-ink-3">min α·Σ w·unmet + β·travel + γ·cost + δ·disparity. Leave blank to use the plan&apos;s usual setting.</p>
                {WEIGHTS.map((w) => (
                  <Field key={w.key} label={w.label} hint={w.hint} htmlFor={`w-${w.key}`}>
                    <input id={`w-${w.key}`} type="number" min={0} max={w.max} step="any" className={inputCls} value={weights[w.key] ?? ""} placeholder="default"
                      onChange={(e) => setWeights((cur) => ({ ...cur, [w.key]: e.target.value }))} />
                  </Field>
                ))}
              </div>
            )}
            <Button variant="primary" icon={<Calculator className="size-4" />} pending={pending} disabled={!strategies.length} onClick={run}>Solve</Button>
            {error && <ErrorState message={error} />}
          </div>
          <div className="mt-6 border-t border-line pt-4">
            <div className="mb-2 text-[13px] font-medium text-ink-2">Previous runs</div>
            {!history.data ? <Loading /> : history.data.length === 0 ? <p className="text-[13px] text-ink-3">None yet.</p> : (
              <ul className="max-h-56 space-y-1 overflow-y-auto">
                {history.data.map((h) => (
                  <li key={h.id}>
                    <button onClick={() => open(h.id)} className={cx("w-full rounded px-2 py-1.5 text-left text-[13px]", result?.id === h.id ? "bg-surface-3" : "hover:bg-surface-2")}>
                      <span className="text-ink">{h.source === "simulation" ? `A finished run, hour ${h.snapshot_hour}` : "Normal day"}</span>
                      <span className="block text-[12px] text-ink-3">{when(h.created_at)} · {h.strategies.length} plans{h.require_full_coverage ? " · every patient must get a bed" : ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-4">
          {!result ? (
            <Card title="Results"><Empty title="No plan yet">Choose a starting point and press Solve. Every plan is checked against the hospitals&apos; real limits.</Empty></Card>
          ) : (
            <>
              <Card title="Compare the plans" subtitle={`${result.source === "simulation" ? `Simulation ${result.simulation_id}, hour ${result.snapshot_hour}` : "Initial network state"} · ${result.horizon_hours} h horizon · ${fmt(result.problem.ambulance_hours, 1)} ambulance-hours available`}>
                <Table head={["Plan", "Method", "Status", "Limits checked", "Not placed", "Share not placed", "Average travel", "Average bed use", "Fairness gap", "Score"]}>
                  {result.results.map((r) => (
                    <tr key={r.strategy}>
                      <Td><span className="inline-flex items-center gap-2"><span className="inline-block size-2.5 rounded-full" style={{ background: STRATEGY_COLOR[r.strategy] }} aria-hidden />{STRATEGY_LABEL[r.strategy]}</span></Td>
                      <Td className="text-ink-3">{r.solver}</Td>
                      <Td><StatusBadge status={r.status} /></Td>
                      <Td>{r.status === "infeasible" ? <span className="text-ink-3">n/a</span> : <StatusBadge status={r.constraints_ok ? "passed" : "failed"} label={r.constraints_ok ? "All satisfied" : "Violated"} />}</Td>
                      <Td num>{fmt(r.summary.unmet_demand, 1)}</Td>
                      <Td num>{pct(r.summary.unmet_fraction)}</Td>
                      <Td num>{r.summary.avg_travel_minutes == null ? "–" : `${fmt(r.summary.avg_travel_minutes, 1)} min`}</Td>
                      <Td num>{pct(r.summary.mean_utilisation)}</Td>
                      <Td num>{r.summary.access_disparity == null ? "–" : `${(100 * r.summary.access_disparity).toFixed(1)} pp`}</Td>
                      <Td num>{r.objective == null ? "–" : fmt(r.objective, 1)}</Td>
                    </tr>
                  ))}
                </Table>
                {result.results.some((r) => r.status === "infeasible") && (
                  <div className="mt-3"><Notice tone="warn">No plan can give every patient a bed: there are not enough reachable beds in this window. The city plans return no plan; &ldquo;Each hospital on its own&rdquo; shows its shortfall under &ldquo;Full demand coverage&rdquo; below.</Notice></div>
                )}
                {result.problem.unreachable_pairs > 0 && <p className="mt-2 text-[12px] text-ink-3">{result.problem.unreachable_pairs} area-to-hospital routes are cut off at this moment (closed roads).</p>}
              </Card>

              {zones.length > 0 && (
                <Card title="Where patients cannot be placed">
                  <div className="grid grid-cols-1 gap-6 2xl:grid-cols-2">
                    <ChartFrame title="Patients not placed, by area" unit="% of the area's patients" height={260} legend={legend}>
                      <ResponsiveContainer>
                        <BarChart data={zoneData} margin={{ top: 6, right: 8, bottom: 0, left: -12 }} barGap={2}>
                          <CartesianGrid {...gridProps} />
                          <XAxis dataKey="zone" {...axisProps} />
                          <YAxis {...axisProps} />
                          <Tooltip {...tooltipProps} formatter={(v, n) => [`${v}%`, STRATEGY_LABEL[String(n)] || n]} />
                          {result.results.filter((r) => r.status !== "infeasible").map((r) => <Bar key={r.strategy} dataKey={r.strategy} fill={STRATEGY_COLOR[r.strategy]} radius={[3, 3, 0, 0]} isAnimationActive={false} />)}
                        </BarChart>
                      </ResponsiveContainer>
                    </ChartFrame>
                    <ChartFrame title="How full each hospital would be" unit="% of available beds" height={260} legend={legend}>
                      <ResponsiveContainer>
                        <BarChart data={utilData} margin={{ top: 6, right: 8, bottom: 0, left: -12 }} barGap={2}>
                          <CartesianGrid {...gridProps} />
                          <XAxis dataKey="hospital" {...axisProps} />
                          <YAxis {...axisProps} />
                          <Tooltip {...tooltipProps} formatter={(v, n) => [`${v}%`, STRATEGY_LABEL[String(n)] || n]} />
                          {result.results.filter((r) => r.status !== "infeasible").map((r) => <Bar key={r.strategy} dataKey={r.strategy} fill={STRATEGY_COLOR[r.strategy]} radius={[3, 3, 0, 0]} isAnimationActive={false} />)}
                        </BarChart>
                      </ResponsiveContainer>
                    </ChartFrame>
                  </div>
                </Card>
              )}

              <Card title="Limits check" subtitle="Checked separately from the planner, on the plan it returned.">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  {result.results.map((r) => (
                    <div key={r.strategy}>
                      <div className="mb-2 text-[13px] font-medium text-ink">{STRATEGY_LABEL[r.strategy]}</div>
                      <ul className="space-y-1.5 text-[12px]">
                        {r.constraints.map((c, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <StatusBadge status={c.satisfied ? "passed" : "failed"} label={c.satisfied ? "OK" : "Fail"} />
                            <span className="text-ink-2">{c.constraint.replace(/_/g, " ")}{c.detail ? `: ${c.detail}` : ""}{c.max_violation ? ` (max violation ${fmt(c.max_violation, 3)})` : ""}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <details className="mt-4 text-[12px] text-ink-3">
                  <summary className="cursor-pointer text-ink-2">Formulation</summary>
                  <pre className="mt-2 overflow-x-auto rounded border border-line bg-surface-2 p-3 whitespace-pre-wrap text-ink-2">{result.formulation}</pre>
                </details>
              </Card>

              <Card title="Where each area's patients go" subtitle="Patients from each area to each hospital" bodyClass="p-0">
                <div className="max-h-96 overflow-y-auto">
                  <Table head={["Strategy", "Zone", "Hospital", "Group", "Units", "Travel"]} dense>
                    {result.results.flatMap((r) => r.allocation.filter((a) => a.units > 0.05).map((a, i) => (
                      <tr key={`${r.strategy}-${i}`}>
                        <Td className="text-ink-3">{STRATEGY_LABEL[r.strategy]}</Td><Td>{a.zone}</Td><Td>{a.hospital}</Td><Td>{a.group}</Td><Td num>{fmt(a.units, 2)}</Td><Td num>{fmt(a.travel_minutes, 0)} min</Td>
                      </tr>
                    )))}
                  </Table>
                </div>
              </Card>
            </>
          )}
        </div>
      </div>
    </>
  );
}

"use client";

import { ArrowLeft, FileText } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ErrorBar, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { Button, Card, ErrorState, Loading, Notice, PageHeader, Progress, Segmented, StatusBadge, Table, Td, Tag } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { metric, STRATEGY_COLOR, STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Experiment } from "@/lib/types";

const SERIES_LABEL: Record<string, { label: string; unit: string }> = {
  unmet: { label: "Patients not admitted per hour", unit: "patients" },
  occupancy: { label: "Network bed occupancy", unit: "share of usable beds" },
  overloaded: { label: "Overloaded hospitals", unit: "facilities" },
  waiting: { label: "Patients waiting", unit: "patients" },
  short: { label: "Hospitals short of supplies", unit: "facilities" },
};

export default function ExperimentDetail() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [poll, setPoll] = useState(true);
  const exp = useApi<Experiment>(`/api/experiments/${id}`, poll ? 1500 : null);
  const e = exp.data;
  if (e && e.status !== "running" && poll) setPoll(false);
  const [m, setM] = useState("unmet_demand");
  const [series, setSeries] = useState("unmet");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (exp.error && !e) return <ErrorState message={exp.error} onRetry={exp.reload} />;
  if (!e) return <Loading label="Loading experiment" />;

  const conds = e.conditions.map((c) => c.key);
  const label = (k: string) => e.conditions.find((c) => c.key === k)?.label || STRATEGY_LABEL[k] || k;
  const res = e.results;
  const defs = res?.metric_definitions || {};
  const metrics = Object.keys(defs);
  const legend = conds.map((c) => ({ label: label(c), color: STRATEGY_COLOR[c] }));

  const report = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ id: string }>("/api/reports", { source_kind: "experiment", source_id: e.id });
      router.push(`/reports/${r.id}`);
    } catch (err) {
      setError(errorText(err));
      setPending(false);
    }
  };

  const barData = res ? conds.map((c) => {
    const s = res.statistics[c][m];
    return { cond: label(c), key: c, mean: s.mean, err: s.ci95 && s.mean != null ? [s.mean - s.ci95[0], s.ci95[1] - s.mean] : [0, 0], n: s.n, missing: s.n_missing };
  }) : [];
  const ts = res?.timeseries || {};
  const tsLen = Math.min(...conds.map((c) => ts[c]?.[series]?.length || 0));
  const tsData = Array.from({ length: Number.isFinite(tsLen) ? tsLen : 0 }, (_, i) => Object.fromEntries([["t", i + 1], ...conds.map((c) => [c, ts[c][series][i]])]));
  const zones = res ? Object.keys(res.zone_unmet_fraction[conds[0]] || {}) : [];
  const zoneData = zones.map((z) => Object.fromEntries([["zone", z], ...conds.map((c) => [c, +(100 * (res!.zone_unmet_fraction[c][z] || 0)).toFixed(2)])]));

  return (
    <>
      <PageHeader
        title={e.name}
        description={<>{e.scenario_name} · {e.trial_count} paired trials · seeds {e.random_seeds[0]}–{e.random_seeds[e.random_seeds.length - 1]} · {e.simulation_duration} h</>}
        meta={<><StatusBadge status={e.status} />{e.hypotheses.map((h) => <Tag key={h}>{h}</Tag>)}</>}
        actions={<>
          <Button href="/experiments" variant="ghost" icon={<ArrowLeft className="size-4" />}>All experiments</Button>
          <Button variant="primary" icon={<FileText className="size-4" />} disabled={e.status !== "completed"} pending={pending} onClick={report}>Generate report</Button>
        </>}
      />
      {error && <div className="mb-3"><ErrorState message={error} /></div>}
      {e.status === "running" && (
        <Card title="Running" className="mb-4">
          <Progress value={(e.progress?.done || 0) / Math.max(1, e.progress?.total || 1)} label="Experiment progress" />
          <p className="mt-2 text-[13px] text-ink-3">{e.live?.stage || "Starting"} · {e.progress?.done || 0} of {e.progress?.total} runs</p>
        </Card>
      )}
      {e.status === "failed" && <ErrorState message={e.error || "The experiment failed."} />}

      {res && (
        <div className="flex flex-col gap-4">
          <Card title="Compare the plans" subtitle="Bars show the average over all runs; the thin lines show the likely range (95%)."
            actions={<select aria-label="Measure" className="h-8 rounded-md border border-line-strong bg-surface-2 px-2 text-[13px]" value={m} onChange={(ev) => setM(ev.target.value)}>
              {metrics.map((k) => <option key={k} value={k}>{defs[k].label}</option>)}
            </select>}>
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_1fr]">
              <ChartFrame title={defs[m]?.label || m} unit={`${defs[m]?.unit}, ${defs[m]?.better} is better`} height={260}
                note={defs[m]?.definition}>
                <ResponsiveContainer>
                  <BarChart data={barData} margin={{ top: 10, right: 8, bottom: 0, left: -4 }}>
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="cond" {...axisProps} interval={0} tick={{ fill: "var(--ink-3)", fontSize: 11 }} />
                    <YAxis {...axisProps} />
                    <Tooltip {...tooltipProps} formatter={(v) => [metric(m, v as number), "Mean"]} />
                    <Bar dataKey="mean" radius={[4, 4, 0, 0]} isAnimationActive={false} shape={(p: unknown) => {
                      const { x, y, width, height, payload } = p as { x: number; y: number; width: number; height: number; payload: { key: string } };
                      return <rect x={x} y={y} width={width} height={Math.max(0, height)} rx={3} fill={STRATEGY_COLOR[payload.key]} />;
                    }}>
                      <ErrorBar dataKey="err" width={8} stroke="var(--ink-2)" strokeWidth={1.5} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </ChartFrame>
              <Table head={["Condition", "Mean", "95% CI", "Median", "SD", "Min–max", "n"]} dense>
                {conds.map((c) => {
                  const s = res.statistics[c][m];
                  return (
                    <tr key={c}>
                      <Td><span className="inline-flex items-center gap-2"><span className="inline-block size-2.5 rounded-full" style={{ background: STRATEGY_COLOR[c] }} aria-hidden />{label(c)}</span></Td>
                      <Td num>{metric(m, s.mean)}</Td>
                      <Td num>{s.ci95 ? `${metric(m, s.ci95[0])} – ${metric(m, s.ci95[1])}` : "–"}</Td>
                      <Td num>{metric(m, s.median)}</Td>
                      <Td num>{metric(m, s.std)}</Td>
                      <Td num>{metric(m, s.min)} – {metric(m, s.max)}</Td>
                      <Td num>{s.n}{s.n_missing ? <span className="text-ink-3"> (+{s.n_missing} censored)</span> : null}</Td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          </Card>

          {Object.keys(res.paired_vs_baseline).length > 0 && (
            <Card title="Difference each plan made" subtitle="Compared with every hospital acting on its own, on the same random events. A minus sign is better where lower is better.">
              <Table head={["Metric", ...Object.keys(res.paired_vs_baseline).map(label)]} dense>
                {metrics.map((k) => (
                  <tr key={k}>
                    <Td>{defs[k].label} <span className="text-ink-3">({defs[k].better} better)</span></Td>
                    {Object.keys(res.paired_vs_baseline).map((c) => {
                      const p = res.paired_vs_baseline[c][k];
                      return (
                        <Td key={c} num>
                          {p.mean == null ? "–" : `${p.mean > 0 ? "+" : ""}${metric(k, p.mean)}`}
                          {p.ci95 && <span className="block text-[11px] text-ink-3">[{metric(k, p.ci95[0])}, {metric(k, p.ci95[1])}]</span>}
                          {p.p_value != null && <span className="block text-[11px] text-ink-3">p = {p.p_value < 0.001 ? "< 0.001" : p.p_value.toFixed(3)}</span>}
                        </Td>
                      );
                    })}
                  </tr>
                ))}
              </Table>
              {e.trial_count < 6 && <p className="mt-2 text-[12px] text-ink-3">Fewer than 6 runs: too few to say whether a difference is real.</p>}
            </Card>
          )}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Card title="Average over the emergency" actions={<Segmented label="Series" value={series} onChange={setSeries} options={Object.keys(SERIES_LABEL).map((k) => ({ value: k, label: k === "short" ? "shortage" : k }))} />}>
              <ChartFrame title={SERIES_LABEL[series].label} unit={SERIES_LABEL[series].unit} height={240} legend={legend}>
                <ResponsiveContainer>
                  <LineChart data={tsData} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                    <YAxis {...axisProps} />
                    <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} formatter={(v, n) => [Number(v).toFixed(2), label(String(n))]} />
                    {conds.map((c) => <Line key={c} dataKey={c} stroke={STRATEGY_COLOR[c]} strokeWidth={2} dot={false} isAnimationActive={false} />)}
                  </LineChart>
                </ResponsiveContainer>
              </ChartFrame>
            </Card>
            <Card title="Patients not admitted, by area" subtitle="Mean over trials">
              <ChartFrame title="Share of each area's patients not admitted" unit="%" height={240} legend={legend}>
                <ResponsiveContainer>
                  <BarChart data={zoneData} margin={{ top: 6, right: 8, bottom: 0, left: -12 }} barGap={1}>
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="zone" {...axisProps} />
                    <YAxis {...axisProps} />
                    <Tooltip {...tooltipProps} formatter={(v, n) => [`${v}%`, label(String(n))]} />
                    {conds.map((c) => <Bar key={c} dataKey={c} fill={STRATEGY_COLOR[c]} radius={[2, 2, 0, 0]} isAnimationActive={false} />)}
                  </BarChart>
                </ResponsiveContainer>
              </ChartFrame>
            </Card>
          </div>

          <Card title="Every run" subtitle="Each run is saved with its random-events number; the same number replays the same events." bodyClass="p-0">
            <div className="max-h-96 overflow-y-auto">
              <Table head={["Run", "Random events", "Plan", "Not admitted", "Average wait", "Hours overloaded", "Hours short of supplies", "Recovery", "Fairness gap"]} dense>
                {e.trials.map((t) => (
                  <tr key={`${t.trial}-${t.condition}`}>
                    <Td num>{t.trial}</Td><Td num>{t.seed}</Td><Td>{label(t.condition)}</Td>
                    <Td num>{metric("unmet_demand", t.metrics.unmet_demand as number)}</Td>
                    <Td num>{metric("avg_wait_hours", t.metrics.avg_wait_hours as number)}</Td>
                    <Td num>{metric("overload_hours", t.metrics.overload_hours as number)}</Td>
                    <Td num>{metric("shortage_hours", t.metrics.shortage_hours as number)}</Td>
                    <Td num>{t.metrics.recovery_censored ? <span className="text-ink-3">not reached</span> : metric("recovery_hours", t.metrics.recovery_hours as number)}</Td>
                    <Td num>{metric("access_disparity", t.metrics.access_disparity as number)}</Td>
                  </tr>
                ))}
              </Table>
            </div>
          </Card>
          <Notice>{res.notes.join(" ")} Model versions: {Object.entries(res.versions).map(([k, v]) => `${k} ${v}`).join(", ")}. Completed {when(e.completed_at)}.</Notice>
        </div>
      )}
    </>
  );
}

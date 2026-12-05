"use client";

import { CheckCircle2, FileText, Play, ShieldCheck, Swords } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { DataView, DecisionCard } from "@/components/decision";
import { DualReplay } from "@/components/simulator";
import { Button, Card, ConfirmDialog, cx, Empty, ErrorState, Field, inputCls, Loading, Notice, PageHeader, Progress, StatusBadge, Table, Td, Tag } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { metric, STRATEGY_COLOR, STRATEGY_LABEL, when } from "@/lib/format";
import { useApi, useJobStream } from "@/lib/hooks";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { ArenaRun, EventRec, Scenario } from "@/lib/types";

const STAGES = [
  { key: "red_team", label: "Red Team scenario" },
  { key: "attack", label: "Attack simulation" },
  { key: "analysis", label: "Agent analysis" },
  { key: "proposal", label: "Defence proposal" },
  { key: "approval", label: "Your approval" },
  { key: "defended", label: "Defended simulation" },
  { key: "compare", label: "Comparison" },
];

function stageIndex(run: ArenaRun | null): number {
  if (!run) return 0;
  if (run.status === "completed") return 7;
  const steps = run.steps.map((s) => s.step);
  if (steps.includes("defence_simulation")) return 5;
  if (run.status === "awaiting_approval") return 4;
  if (steps.includes("agent_analysis")) return 2;
  return 1;
}

export default function Arena() {
  const router = useRouter();
  const { reloadOverview } = useTwin();
  const { toast } = useToast();
  const runs = useApi<ArenaRun[]>("/api/arena/runs", 5000);
  const scenarios = useApi<Scenario[]>("/api/scenarios");
  const [pickedRunId, setRunId] = useState<string | null>(null);
  const [rtJob, setRtJob] = useState<string | null>(null);
  const [rtSeed, setRtSeed] = useState(7);
  const [rtScenario, setRtScenario] = useState<Scenario | null>(null);
  const [attackScenario, setAttackScenario] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const runId = pickedRunId ?? runs.data?.[0]?.id ?? null;
  const runRes = useApi<ArenaRun>(runId ? `/api/arena/runs/${runId}` : null, 1500);
  const run = runRes.data && runRes.data.id === runId ? runRes.data : null;
  const settled = run && ["completed", "failed", "awaiting_approval"].includes(run.status);

  useEffect(() => {
    if (settled) reloadOverview();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps

  const rt = useJobStream<{ progress?: number; stage?: string; scenario_id?: string; status?: string; error?: string }>(rtJob ? `/api/jobs/${rtJob}/stream` : null, async () => {
    if (!rtJob) return;
    try {
      const j = await api.get<{ status: string; scenario_id?: string; error?: string }>(`/api/jobs/${rtJob}`);
      if (j.status === "completed" && j.scenario_id) {
        const sc = await api.get<Scenario>(`/api/scenarios/${j.scenario_id}`);
        setRtScenario(sc);
        setAttackScenario(sc.id);
        scenarios.reload();
      } else setError(j.error || "Red Team generation failed.");
    } catch (e) {
      setError(errorText(e));
    }
    setRtJob(null);
  });

  const generate = async () => {
    setError(null);
    setRtScenario(null);
    try {
      const r = await api.post<{ job_id: string }>("/api/arena/red-team", { random_seed: rtSeed });
      setRtJob(r.job_id);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const attack = async () => {
    setError(null);
    setPending("attack");
    try {
      const r = await api.post<ArenaRun>("/api/arena/runs", { scenario_id: attackScenario });
      setRunId(r.id);
      runs.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(null);
    }
  };
  const approve = async () => {
    setConfirm(false);
    if (!run) return;
    setPending("approve");
    try {
      await api.post(`/api/arena/runs/${run.id}/execute`);
      toast({ title: "Defence plan approved", body: "Re-running the same disruption and seed with the plan applied." });
      runRes.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(null);
    }
  };
  const report = async () => {
    if (!run) return;
    setPending("report");
    try {
      const r = await api.post<{ id: string }>("/api/reports", { source_kind: "arena", source_id: run.id });
      router.push(`/reports/${r.id}`);
    } catch (e) {
      setError(errorText(e));
      setPending(null);
    }
  };

  const idx = stageIndex(run);
  const rationale = (rtScenario || run?.scenario)?.red_team_rationale;
  const plan = run?.defence_plan;

  return (
    <>
      <PageHeader
        title="Adversarial Arena"
        description="The Red Team searches for a compound disruption that harms the network most within fixed bounds. The Defence proposes a plan; nothing runs until you approve it."
      />
      {error && <div className="mb-3"><ErrorState message={error} /></div>}

      <ol className="mb-6 grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4 lg:grid-cols-7" aria-label="Arena workflow">
        {STAGES.map((s, i) => {
          const done = run ? i < idx : i === 0 && !!rtScenario;
          const current = run ? i === idx && run.status !== "failed" : i === 0;
          return (
            <li key={s.key} aria-current={current ? "step" : undefined} className="flex min-w-0 flex-col gap-2">
              <span className={cx("h-1 rounded-full", done ? "bg-accent" : current ? "bg-[color-mix(in_oklab,var(--accent)_45%,var(--surface-3))]" : "bg-surface-3")} />
              <span className={cx("flex items-center gap-1.5 text-[12.5px]", done ? "text-ink-2" : current ? "text-ink" : "text-ink-3")}>
                {done ? <CheckCircle2 className="size-3.5 shrink-0 text-accent" aria-label="done" /> : <span className="num w-3.5 shrink-0 text-center text-[11px]">{i + 1}</span>}
                <span className="truncate">{s.label}</span>
              </span>
            </li>
          );
        })}
      </ol>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="1. Red Team scenario generation" subtitle="Simulates six bounded candidate attacks (48 h each) and keeps the most damaging; then measures each component alone.">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Search seed" htmlFor="rt-seed"><input id="rt-seed" type="number" className={cx(inputCls, "w-28")} value={rtSeed} onChange={(e) => setRtSeed(Math.max(0, +e.target.value || 0))} /></Field>
            <Button variant="primary" icon={<Swords className="size-4" />} onClick={generate} pending={!!rtJob}>Generate attack scenario</Button>
          </div>
          {rtJob && <div className="mt-3"><Progress value={rt?.progress || 0.02} label="Red Team search" /><p className="mt-1 text-[12px] text-ink-3">{rt?.stage || "Starting"}</p></div>}
          {rationale && (
            <div className="mt-4 space-y-3 text-[13px]">
              <p className="text-ink-2">{rationale.interpretation}</p>
              <div><div className="mb-1.5 text-[13px] font-medium text-ink">Candidate attacks <span className="font-normal text-ink-3">(damage score, higher = more harm)</span></div>
                <Table head={["Candidate", "Score", "Unmet", "Overload h", "Shortage h"]} dense>
                  {[...rationale.candidates].sort((a, b) => b.score - a.score).map((c) => (
                    <tr key={c.key} className={c.key === rationale.chosen ? "bg-surface-2" : ""}>
                      <Td>{c.label} {c.key === rationale.chosen && <Tag tone="serious">chosen</Tag>}</Td>
                      <Td num>{c.score.toFixed(1)}</Td><Td num>{metric("unmet_fraction", c.unmet_fraction)}</Td><Td num>{c.overload_hours}</Td><Td num>{c.shortage_hours}</Td>
                    </tr>
                  ))}
                </Table>
              </div>
              <p className="text-[12px] text-ink-3">Control (no disruption) unmet: {metric("unmet_fraction", rationale.control.unmet_fraction)}. Compound excess unmet over the sum of isolated components: <span className="num">{rationale.compound_excess_unmet}</span> (H3 evidence, single seed).</p>
              <details className="text-[12px] text-ink-3"><summary className="cursor-pointer text-ink-2">Vulnerabilities found and attack bounds</summary><div className="mt-2"><DataView value={{ vulnerabilities: rationale.vulnerabilities, bounds: rationale.bounds }} /></div></details>
            </div>
          )}
        </Card>

        <Card title="2. Run the attack" subtitle="Runs the scenario under the independent baseline, then all agents analyse the result.">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-64 flex-1 flex-col gap-1 text-[13px] text-ink-3">
              Scenario to attack with
              <select className={inputCls} value={attackScenario} onChange={(e) => setAttackScenario(e.target.value)}>
                <option value="">Choose a scenario…</option>
                {(scenarios.data || []).filter((s) => s.validation?.valid).map((s) => <option key={s.id} value={s.id}>{s.origin === "red_team" ? "[Red Team] " : ""}{s.name}</option>)}
              </select>
            </label>
            <Button variant="primary" icon={<Play className="size-4" />} disabled={!attackScenario} pending={pending === "attack"} onClick={attack}>Start arena run</Button>
          </div>
          <div className="mt-4">
            <div className="mb-1.5 text-[13px] font-medium text-ink-2">Previous runs</div>
            {!runs.data ? <Loading /> : runs.data.length === 0 ? <p className="text-[13px] text-ink-3">None yet.</p> : (
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {runs.data.map((r) => (
                  <li key={r.id}>
                    <button onClick={() => setRunId(r.id)} aria-current={r.id === runId}
                      className={cx("flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[13px]", r.id === runId ? "bg-surface-3" : "hover:bg-surface-2")}>
                      <span className="truncate text-ink">{r.scenario_name} <span className="text-ink-3">· seed {r.seed} · {when(r.started_at)}</span></span>
                      <StatusBadge status={r.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>

      {run && (
        <div className="mt-4 flex flex-col gap-4">
          <Card title={`Run: ${run.scenario_name}`} subtitle={`Seed ${run.seed} · started ${when(run.started_at)}`} actions={<StatusBadge status={run.status} />}>
            {!settled && <div className="mb-3"><Progress value={idx / 7} label="Arena progress" /><p className="mt-1 text-[12px] text-ink-3">{run.progress?.detail || "Working"}</p></div>}
            {run.error && <div className="mb-3"><ErrorState message={run.error} /></div>}
            <ol className="space-y-1 border-l border-line pl-3 text-[13px]">
              {run.steps.map((s, i) => <li key={i}><span className="num mr-2 text-ink-3">{when(s.t)}</span><span className="text-ink-2">{s.detail}</span></li>)}
            </ol>
          </Card>

          {plan && (
            <Card title="Defence proposal" subtitle="Validated against intervention bounds (surge ≤ 15% of beds, redeployment ≤ 10% of staff, ≤ 6 ambulance moves)."
              actions={run.status === "awaiting_approval" ? <Button variant="primary" icon={<ShieldCheck className="size-4" />} pending={pending === "approve"} onClick={() => setConfirm(true)}>Approve and execute</Button> : run.defended_simulation_id ? <StatusBadge status="completed" label="Executed" /> : null}>
              <div className="grid grid-cols-1 gap-4 text-[13px] lg:grid-cols-2">
                <div><div className="mb-1 text-ink-3">Strategy</div><div className="text-ink">{STRATEGY_LABEL[plan.strategy] || plan.strategy}</div></div>
                <DataView value={Object.fromEntries(Object.entries(plan).filter(([k]) => k !== "strategy"))} />
              </div>
            </Card>
          )}
          <ConfirmDialog open={confirm} title="Execute the Defence plan?" confirmLabel="Approve and execute" onCancel={() => setConfirm(false)} onConfirm={approve}
            body="The same disruption will be re-run on the same seed with the proposed strategy and interventions. The attack run is kept for comparison." />

          {run.comparison && (
            <Card title="Attack vs defended" subtitle={run.comparison_note}
              actions={<Button icon={<FileText className="size-4" />} pending={pending === "report"} onClick={report}>Generate report</Button>}>
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_1fr]">
                <Table head={["Metric", "Attack (baseline)", "Defended", "Difference"]}>
                  {run.comparison.map((c) => (
                    <tr key={c.metric}>
                      <Td>{c.metric.replace(/_/g, " ")}</Td><Td num>{metric(c.metric, c.attack)}</Td><Td num>{metric(c.metric, c.defended)}</Td>
                      <Td num>{c.difference === null ? "–" : `${c.difference > 0 ? "+" : ""}${metric(c.metric, c.difference)}`}</Td>
                    </tr>
                  ))}
                </Table>
                {run.attack_series && run.defended_series && (
                  <ChartFrame title="Unmet demand per simulated hour" unit="demand units" height={260}
                    legend={[{ label: "Attack (baseline)", color: STRATEGY_COLOR.baseline }, { label: `Defended (${STRATEGY_LABEL[plan?.strategy || ""] || ""})`, color: STRATEGY_COLOR[plan?.strategy || "coordinated"] }]}>
                    <ResponsiveContainer>
                      <LineChart data={run.attack_series.rows.map((r, i) => ({ t: r.t, attack: r.unmet, defended: run.defended_series!.rows[i]?.unmet }))} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                        <CartesianGrid {...gridProps} />
                        <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                        <YAxis {...axisProps} allowDecimals={false} />
                        <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} />
                        <Line dataKey="attack" name="Attack" stroke={STRATEGY_COLOR.baseline} strokeWidth={2} dot={false} isAnimationActive={false} />
                        <Line dataKey="defended" name="Defended" stroke={STRATEGY_COLOR[plan?.strategy || "coordinated"]} strokeWidth={2} dot={false} isAnimationActive={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </ChartFrame>
                )}
              </div>
            </Card>
          )}

          {run.attack_simulation_id && run.defended_simulation_id && (
            <Card title="Replay: attack and defence side by side" subtitle="Both runs share the scenario and seed and play on one clock, so any difference you see comes from the Defence plan.">
              <DualReplay left={{ simId: run.attack_simulation_id, title: "Attack (baseline)" }} right={{ simId: run.defended_simulation_id, title: `Defended (${STRATEGY_LABEL[plan?.strategy || ""] || "plan"})` }} />
            </Card>
          )}

          {(run.attack_timeline?.length || 0) > 0 && (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <TimelineCard title="Attack timeline" events={run.attack_timeline!} />
              {run.defended_timeline?.length ? <TimelineCard title="Defended timeline" events={run.defended_timeline} /> : (
                <Card title="Defended timeline"><Empty title="Not executed yet">Approve the Defence plan to produce the defended run.</Empty></Card>
              )}
            </div>
          )}

          {(run.decisions?.length || 0) > 0 && (
            <Card title="Agent decision records for the attacked state">
              <div className="flex flex-col gap-2">{run.decisions!.map((d) => <DecisionCard key={d.id} d={d} defaultOpen={d.agent_id === "red_team"} />)}</div>
            </Card>
          )}
          {run.status === "completed" && <Notice tone="ok">Run complete. Open the report to see the 15-section write-up, or export it as CSV/JSON from Reports.</Notice>}
        </div>
      )}
    </>
  );
}

function TimelineCard({ title, events }: { title: string; events: EventRec[] }) {
  return (
    <Card title={title} subtitle={`${events.length} state-changing events`}>
      <ol className="max-h-80 space-y-1 overflow-y-auto border-l border-line pl-3 text-[12px]">
        {events.slice(0, 300).map((e, i) => (
          <li key={i}><span className="num mr-2 text-ink-3">{e.t.toFixed(1)}h</span><span className="text-ink-2">{e.detail}</span></li>
        ))}
      </ol>
    </Card>
  );
}

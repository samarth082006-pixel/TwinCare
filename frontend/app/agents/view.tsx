"use client";

import { Bot, Play } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { AgentGraph } from "@/components/agent-graph";
import { AGENT_LABEL, DecisionCard } from "@/components/decision";
import { Button, Card, Empty, ErrorState, inputCls, Loading, Notice, PageHeader, Segmented, StatusBadge, Tag } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { AgentInfo, Decision, Simulation } from "@/lib/types";

type Analysis = { simulation_id: string; orchestrator: string; trace: { agent: string; ms: number; status: string }[]; decisions: Decision[]; llm: { status: string; text: string | null; model?: string } };

export default function Agents() {
  const { reloadOverview } = useTwin();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const agents = useApi<AgentInfo[]>("/api/agents", busy ? 700 : 5000);
  const sims = useApi<Simulation[]>("/api/simulations?limit=40");
  const completed = (sims.data || []).filter((s) => s.status === "completed");
  const params = useSearchParams();
  const [pickedSim, setSimId] = useState<string>(params.get("simulation") || "");
  const simId = pickedSim || completed[0]?.id || "";
  const [filter, setFilter] = useState<string>("all");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [error, setError] = useState<string | null>(null);


  const activity = useApi<Decision[]>(simId ? `/api/agents/activity?simulation_id=${simId}&limit=100` : null);
  const sim = completed.find((s) => s.id === simId);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Analysis>("/api/agents/analyse", { simulation_id: simId, use_llm: true });
      setAnalysis(r);
      toast({ title: "Agent analysis complete", body: `${r.decisions.length} decision records stored (${r.orchestrator}).` });
      activity.reload();
      reloadOverview();
    } catch (e) {
      setError(errorText(e));
      toast({ tone: "error", title: "Agent analysis failed", body: errorText(e) });
    } finally {
      setBusy(false);
      agents.reload();
    }
  };

  const decisions = (() => {
    const ds = analysis?.simulation_id === simId ? analysis.decisions : activity.data || [];
    // show the latest analysis only: group by the newest timestamp per agent
    const latest = new Map<string, Decision>();
    for (const d of ds) if (!latest.has(d.agent_id) || latest.get(d.agent_id)!.timestamp < d.timestamp) latest.set(d.agent_id, d);
    const order = Object.keys(AGENT_LABEL);
    return [...latest.values()].sort((a, b) => order.indexOf(a.agent_id) - order.indexOf(b.agent_id));
  })();
  const shown = filter === "all" ? decisions : decisions.filter((d) => d.agent_id === filter);
  const llm = analysis?.simulation_id === simId ? analysis.llm : (sim as (Simulation & { agent_analysis?: { llm?: Analysis["llm"] } }) | undefined)?.agent_analysis?.llm;

  return (
    <>
      <PageHeader
        title="Agent Command Centre"
        description="Seven specialised agents read the recorded simulation state and produce structured, validated decision records. Agents propose; the simulation measures."
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[360px_1fr]">
        <div className="flex flex-col gap-4">
          <Card title="Agents" subtitle="State updates live while an analysis runs">
            {agents.error ? <ErrorState message={agents.error} onRetry={agents.reload} /> : !agents.data ? <Loading /> : (
              <ul className="flex flex-col gap-3">
                {agents.data.map((a) => (
                  <li key={a.id}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[14px] font-medium text-ink"><Bot className="size-4 text-ink-3" aria-hidden />{a.name}</span>
                      <StatusBadge status={a.state || "idle"} />
                    </div>
                    <p className="mt-0.5 text-[12px] text-ink-3">{a.role}</p>
                    <p className="mt-0.5 text-[12px] text-ink-3">Reads: {a.reads.join(", ")}</p>
                    <p className="mt-0.5 text-[12px] text-ink-3">Current task: {a.state === "analysing" ? "analysing the recorded state" : a.state === "waiting" ? "queued" : a.state === "completed" ? "finished; record stored" : a.state === "failed" ? "failed; see the record" : "idle"} · history: {(activity.data || []).filter((d) => d.agent_id === a.id).length} records</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Activity feed" subtitle="Every decision record for this simulation, newest first">
            {!activity.data?.length ? <p className="text-[13px] text-ink-3">No activity yet.</p> : (
              <ol className="max-h-[420px] space-y-2 overflow-y-auto text-[12px]">
                {[...activity.data].sort((x, y) => (x.timestamp < y.timestamp ? 1 : -1)).slice(0, 60).map((d) => (
                  <li key={d.id} className="border-l-2 border-line pl-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink-2">{(AGENT_LABEL[d.agent_id] || d.agent_id).replace(" Agent", "")}</span>
                      <span className="num text-ink-3">{new Date(d.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-ink-3">{d.explanation}</p>
                    <span className="mt-0.5 inline-block text-ink-3">{d.execution_status.replace("_", " ")}{d.confidence != null ? ` · confidence ${Math.round(d.confidence * 100)}%` : ""} · {d.reasoning_source}</span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Analyse a simulation">
            {completed.length === 0 ? (
              <Empty title="No completed simulations" action={<Button href="/scenarios" variant="primary">Go to Scenario Laboratory</Button>}>Agents analyse recorded simulation state, so run a scenario first.</Empty>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-80 flex-1 flex-col gap-1 text-[13px] text-ink-3">
                  Simulation
                  <select className={inputCls} value={simId} onChange={(e) => { setSimId(e.target.value); setAnalysis(null); }}>
                    {completed.map((s) => <option key={s.id} value={s.id}>{s.scenario_name} · {STRATEGY_LABEL[s.strategy]} · seed {s.random_seed} · {when(s.completed_at)}{s.label ? ` · ${s.label}` : ""}</option>)}
                  </select>
                </label>
                <Button variant="primary" pending={busy} onClick={run} icon={<Play className="size-4" />}>Run agent analysis</Button>
              </div>
            )}
            {error && <div className="mt-3"><ErrorState message={error} /></div>}
            {sim?.metrics && (
              <p className="mt-3 text-[12px] text-ink-3">Input state: {sim.metrics.unmet_demand} unmet demand units, {sim.metrics.overload_hours} overload facility-hours, {sim.metrics.shortage_hours} shortage facility-hours ({sim.duration} h, seed {sim.random_seed}).</p>
            )}
          </Card>

          <Card title="Orchestration" subtitle={`LangGraph state graph${analysis?.orchestrator === "sequential" ? " (sequential fallback)" : ""}. Specialists run in parallel on the recorded state; Red Team probes it; Defence merges and bound-checks; the Evaluator checks the claims. Select an agent to filter its records.`}>
            {agents.data ? (
              <AgentGraph agents={agents.data} decisions={decisions} selected={filter} busy={busy} onPick={(id) => setFilter((f) => (f === id ? "all" : id))} />
            ) : <div className="h-[460px] animate-pulse rounded-xl bg-surface-2" />}
            <p className="mt-3 text-[12px] text-ink-3">Narrative layer: {agents.data?.[0]?.llm ? "an LLM may summarise the decision records in words. It never produces numbers or actions." : "off (no provider configured). The agents are deterministic and fully functional without it."}</p>
          </Card>

          {llm?.text && (
            <Card title="Narrative summary" subtitle={`Generated in words from the decision records${llm.model ? ` by ${llm.model}` : ""}. Numbers come from the records, not the model.`}>
              <p className="text-[14px] whitespace-pre-wrap text-ink-2">{llm.text}</p>
            </Card>
          )}

          <Card title="Decision records" subtitle={decisions.length ? `Latest analysis of this simulation · ${decisions.length} records` : undefined}
            actions={decisions.length > 0 && (
              <Segmented label="Filter by agent" value={filter} onChange={setFilter}
                options={[{ value: "all", label: "All" }, ...decisions.map((d) => ({ value: d.agent_id, label: (AGENT_LABEL[d.agent_id] || d.agent_id).replace(" Agent", "").replace("Scientific ", "") }))]} />
            )}>
            {activity.loading && !decisions.length ? <Loading /> : decisions.length === 0 ? (
              <Empty title="No decisions for this simulation yet">Run the agent analysis to produce observation, proposal, constraint and explanation records for each agent.</Empty>
            ) : (
              <div className="flex flex-col gap-2">
                {shown.some((d) => d.agent_id === "defence" && d.execution_status === "proposed") && (
                  <Notice>The Defence plan is a proposal. To execute it and measure the effect on the same seed, use the <Link href="/adversarial-arena" className="text-accent hover:underline">Adversarial Arena</Link> or include it as an ablation condition in <Link href="/experiments" className="text-accent hover:underline">Experiment Studio</Link>.</Notice>
                )}
                {shown.map((d) => <DecisionCard key={d.id} d={d} defaultOpen={d.agent_id === "defence"} />)}
              </div>
            )}
            {analysis?.trace && analysis.simulation_id === simId && (
              <p className="mt-3 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">Execution order ({analysis.orchestrator}): {analysis.trace.map((t, i) => <Tag key={i}>{t.agent} · {t.status} · {t.ms} ms</Tag>)}</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

"use client";

import { ArrowRight, Bot } from "lucide-react";
import Link from "next/link";
import { Card, ErrorState, Loading, PageHeader } from "@/components/ui";
import { when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Agent, Decision } from "@/lib/types";
import { Advanced } from "@/lib/view-mode";

const FLOW = [
  { who: "Population, Hospital, Supply and Mobility agents", what: "Each reads its part of the simulated emergency and reports what went wrong." },
  { who: "Red Team agent", what: "Finds the weak points and turns them into specific, measured problems." },
  { who: "Blue Team agent", what: "Combines the specialists' proposals into fixes that stay within resource limits." },
  { who: "Optimisation engine", what: "Checks that the fixes are feasible before anything is tested." },
  { who: "Scientific evaluator", what: "Runs the same emergency again with the fixes and measures the difference." },
];

export default function AICoordination() {
  const roster = useApi<{ agents: Agent[]; llm_provider: string; llm_available: boolean }>("/api/ai/agents");
  const decisions = useApi<Decision[]>("/api/ai/decisions?limit=80", 20000);
  if (roster.error) return <><PageHeader title="AI Coordination" /><ErrorState message={roster.error} onRetry={roster.reload} /></>;
  if (!roster.data) return <><PageHeader title="AI Coordination" /><Loading /></>;
  const latest = new Map<string, Decision>();
  for (const d of decisions.data || []) if (!latest.has(d.agent_id)) latest.set(d.agent_id, d);
  return (
    <>
      <PageHeader title="AI Coordination" description="How TWINCARE's AI agents work together on an emergency, and what each one concluded most recently. Agents explain and propose; every number comes from the simulation."
        actions={<Link href="/mission" className="inline-flex h-9 items-center gap-2 rounded-xl bg-accent px-4 text-[13.5px] font-semibold text-[var(--accent-ink)]">Run an emergency <ArrowRight className="size-4" /></Link>} />
      <Card title="How they coordinate">
        <ol className="grid grid-cols-1 gap-3 md:grid-cols-5">
          {FLOW.map((f, i) => (
            <li key={f.who} className="rounded-xl border border-line bg-surface-2 p-4">
              <span className="num text-[12px] text-ink-3">{i + 1}</span>
              <div className="mt-1 text-[14px] font-medium text-ink">{f.who}</div>
              <p className="mt-1 text-[13px] leading-snug text-ink-2">{f.what}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[12.5px] text-ink-3">
          Language model: {roster.data.llm_available ? `${roster.data.llm_provider}, used only to word explanations` : "none configured; explanations come from deterministic rules"}.
        </p>
      </Card>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        {roster.data.agents.map((a) => {
          const d = latest.get(a.id);
          return (
            <Card key={a.id} title={<span className="flex items-center gap-2"><Bot className="size-4 text-ink-3" aria-hidden />{a.name}</span>} subtitle={a.role}>
              {d ? (
                <>
                  <p className="text-[14px] leading-relaxed text-ink-2">{d.explanation}</p>
                  <p className="mt-2 text-[12.5px] text-ink-3">{when(d.timestamp)} · proposal {d.execution_status}</p>
                  <Advanced>
                    <p className="mt-2 text-[12px] text-ink-3">Reads: {a.reads.join(", ")} · reasoning: {d.reasoning_source} · {d.model_version}</p>
                    {d.proposed_action && <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-line p-2 text-[11px] text-ink-3">{JSON.stringify(d.proposed_action, null, 1)}</pre>}
                  </Advanced>
                </>
              ) : <p className="text-[13.5px] text-ink-3">No decision yet. It speaks once an emergency has been simulated.</p>}
            </Card>
          );
        })}
      </div>
      <p className="mt-4 text-[13px] text-ink-3">Full log: <Link href="/system/ai-activity" className="text-accent hover:underline">AI Activity</Link>.</p>
    </>
  );
}

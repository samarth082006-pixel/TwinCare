"use client";

import { useState } from "react";
import { Card, ErrorState, Loading, PageHeader, Segmented } from "@/components/ui";
import { when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Agent, Decision } from "@/lib/types";

export default function AIActivity() {
  const roster = useApi<{ agents: Agent[] }>("/api/ai/agents");
  const [agent, setAgent] = useState("all");
  const log = useApi<Decision[]>(`/api/ai/decisions?limit=200${agent !== "all" ? `&agent_id=${agent}` : ""}`, 20000);
  const [open, setOpen] = useState<string | null>(null);
  const names = new Map((roster.data?.agents || []).map((a) => [a.id, a.name]));
  return (
    <>
      <PageHeader title="AI Activity" description="Every decision the agents have recorded: what they read, what they proposed, the limits they respected and whether it was used." />
      <div className="mb-4">
        <Segmented label="Agent" value={agent} onChange={setAgent} options={[{ value: "all", label: "All agents" }, ...(roster.data?.agents || []).map((a) => ({ value: a.id, label: a.name.replace(" Agent", "") }))]} />
      </div>
      {log.error && !log.data ? <ErrorState message={log.error} onRetry={log.reload} /> : !log.data ? <Loading /> : (
        <Card>
          {log.data.length === 0 ? <p className="text-[14px] text-ink-3">No decisions recorded yet.</p> : (
            <ul className="divide-y divide-line">
              {log.data.map((d) => (
                <li key={d.id} className="py-3 text-[14px]">
                  <button onClick={() => setOpen(open === d.id ? null : d.id)} aria-expanded={open === d.id} className="flex w-full items-start gap-4 text-left">
                    <span className="w-40 shrink-0 text-[13px] text-ink-2">{names.get(d.agent_id) || d.agent_id}</span>
                    <span className="min-w-0 flex-1 text-ink">{d.explanation}</span>
                    <span className="shrink-0 text-[12.5px] text-ink-3">{when(d.timestamp)}</span>
                  </button>
                  {open === d.id && (
                    <div className="mt-2 ml-44 rounded-xl border border-line p-3 text-[12.5px] text-ink-3">
                      <div className="num">{d.id} · simulation {d.simulation_id} · scenario {d.scenario_id} · {d.reasoning_source} · {d.model_version} · {d.execution_status}</div>
                      <div className="mt-1">Inputs: {d.input_references.join(", ")}</div>
                      {d.constraints?.length > 0 && <div className="mt-1">Limits: {d.constraints.join(" ")}</div>}
                      {d.proposed_action && <pre className="mt-2 max-h-56 overflow-auto text-[11px] whitespace-pre-wrap">{JSON.stringify(d.proposed_action, null, 1)}</pre>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

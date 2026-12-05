"use client";

import Link from "next/link";
import { useState } from "react";
import { Card, ErrorState, Loading, PageHeader, Segmented, StatusBadge } from "@/components/ui";
import { STRATEGY_LABEL, when } from "@/lib/format";
import { api } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import type { Experiment, ExerciseBrief, Simulation } from "@/lib/types";

type Row = { id: string; kind: "Mission" | "Comparison" | "Simulation"; name: string; detail: string; status: string; at: string | null; href: string };

/** Every mission, response-plan comparison and single simulation, newest first. */
export default function History() {
  const [kind, setKind] = useState<"all" | Row["kind"]>("all");
  const ex = useApi<ExerciseBrief[]>("/api/exercises?limit=100", 15000);
  const exps = useApi<Experiment[]>("/api/experiments?limit=100", 15000);
  const sims = useApi<Simulation[]>("/api/simulations?limit=100", 15000);
  const err = ex.error || exps.error || sims.error;
  const rows: Row[] = [
    ...(ex.data || []).map((x) => ({ id: x.id, kind: "Mission" as const, name: x.scenario_name, href: `/mission?exercise=${x.id}`, status: x.status, at: x.completed_at || x.started_at,
      detail: `${x.problems} problems found${x.solved + x.reduced ? `, ${x.solved} solved and ${x.reduced} reduced by fixes` : ""}` })),
    ...(exps.data || []).map((e) => ({ id: e.id, kind: "Comparison" as const, name: e.name, href: `/experiments/${e.id}`, status: e.status, at: e.completed_at || e.created_at,
      detail: `${e.scenario_name}: ${e.selected_strategies.map((s) => STRATEGY_LABEL[s] || s).join(" vs ")}, ${e.trial_count} repeats` })),
    ...(sims.data || []).map((s) => ({ id: s.id, kind: "Simulation" as const, name: s.scenario_name, href: "/digital-twin", status: s.status, at: s.completed_at || s.started_at,
      detail: `${STRATEGY_LABEL[s.strategy] || s.strategy}${s.metrics ? `, ${s.metrics.unmet_demand} people not treated in time` : ""}` })),
  ].filter((r) => kind === "all" || r.kind === kind).sort((a, b) => (b.at || "").localeCompare(a.at || ""));
  return (
    <>
      <PageHeader title="Experiment History" description="Every emergency simulation, mission and response-plan comparison, newest first." />
      <div className="mb-4"><Segmented label="Show" value={kind} onChange={setKind} options={[{ value: "all", label: "Everything" }, { value: "Mission", label: "Missions" }, { value: "Comparison", label: "Plan comparisons" }, { value: "Simulation", label: "Single simulations" }]} /></div>
      {err && !rows.length ? <ErrorState message={err} /> : !ex.data && !exps.data && !sims.data ? <Loading /> : (
        <Card>
          {rows.length === 0 ? <p className="text-[14px] text-ink-3">Nothing yet. Start with Run Emergency Simulation.</p> : (
            <ul className="divide-y divide-line">
              {rows.map((r) => (
                <li key={`${r.kind}-${r.id}`} className="flex items-center gap-4 py-3 text-[14px]">
                  <span className="w-28 shrink-0 text-[12.5px] text-ink-3">{r.kind}</span>
                  <span className="min-w-0 flex-1"><Link href={r.href} onClick={r.kind === "Simulation" ? () => { api.post(`/api/simulations/${r.id}/activate`).catch(() => {}); } : undefined} className="block truncate text-ink hover:text-accent">{r.name}</Link><span className="block truncate text-[12.5px] text-ink-3">{r.detail}</span></span>
                  <span className="hidden shrink-0 text-[12.5px] text-ink-3 sm:block">{when(r.at)}</span>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

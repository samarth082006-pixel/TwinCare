"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { when } from "@/lib/format";
import type { Decision } from "@/lib/types";
import { cx, StatusBadge, Tag } from "./ui";

export const AGENT_LABEL: Record<string, string> = {
  population: "Population Agent", hospital: "Hospital Agent", supply: "Supply Chain Agent", mobility: "Mobility Agent",
  red_team: "Red Team Agent", defence: "Defence Agent", evaluator: "Scientific Evaluator",
};

/** Renders structured data without inventing anything: values shown exactly as recorded. */
export function DataView({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span className="text-ink-3">–</span>;
  if (typeof value === "number") return <span className="num text-ink">{Number.isInteger(value) ? value : +value.toFixed(4)}</span>;
  if (typeof value === "boolean") return <span className="text-ink">{value ? "yes" : "no"}</span>;
  if (typeof value === "string") return <span className="text-ink-2">{value}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-ink-3">none</span>;
    if (value.every((v) => typeof v !== "object" || v === null)) return <span className="text-ink-2">{value.map(String).join(", ")}</span>;
    return (
      <ul className="space-y-1.5">
        {value.slice(0, 40).map((v, i) => (
          <li key={i} className="rounded border border-line/70 px-2 py-1.5"><DataView value={v} depth={depth + 1} /></li>
        ))}
        {value.length > 40 && <li className="text-ink-3">… {value.length - 40} more</li>}
      </ul>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <span className="text-ink-3">none</span>;
  return (
    <dl className={cx("grid grid-cols-[minmax(0,max-content)_1fr] gap-x-3 gap-y-1", depth > 0 && "text-[12px]")}>
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k.replace(/_/g, " ")}</dt>
          <dd className="min-w-0 break-words"><DataView value={v} depth={depth + 1} /></dd>
        </div>
      ))}
    </dl>
  );
}

export function DecisionCard({ d, defaultOpen = false }: { d: Decision; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <article className="rounded-md border border-line bg-surface">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-surface-2/60">
        <ChevronDown className={cx("mt-0.5 size-4 shrink-0 text-ink-3 transition-transform", open && "rotate-180")} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-medium text-ink">{AGENT_LABEL[d.agent_id] || d.agent_id}</span>
            <StatusBadge status={d.execution_status} />
            <Tag>{d.reasoning_source}</Tag>
            <span className="ml-auto text-[12px] text-ink-3">{when(d.timestamp)}</span>
          </div>
          <p className="mt-1 text-[13px] text-ink-2">{d.explanation}</p>
        </div>
      </button>
      {open && (
        <div className="grid grid-cols-1 gap-4 border-t border-line px-3 py-3 text-[13px] lg:grid-cols-2">
          <section>
            <h4 className="mb-1.5 font-medium text-ink-2">Observation</h4>
            <DataView value={d.observation} />
          </section>
          <section>
            <h4 className="mb-1.5 font-medium text-ink-2">Proposed action</h4>
            {d.proposed_action ? <DataView value={d.proposed_action} /> : <span className="text-ink-3">No action proposed (informational record).</span>}
          </section>
          <section>
            <h4 className="mb-1.5 font-medium text-ink-2">Constraints checked</h4>
            {d.constraints.length ? <ul className="list-disc space-y-0.5 pl-4 text-ink-2">{d.constraints.map((c) => <li key={c}>{c}</li>)}</ul> : <span className="text-ink-3">none</span>}
          </section>
          <section>
            <h4 className="mb-1.5 font-medium text-ink-2">Record</h4>
            <DataView value={{ decision_id: d.id, simulation_id: d.simulation_id, scenario_id: d.scenario_id, inputs: d.input_references,
              confidence: d.confidence === null ? "not estimated (rule-based agent)" : d.confidence }} />
          </section>
        </div>
      )}
    </article>
  );
}

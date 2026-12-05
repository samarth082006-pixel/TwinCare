"use client";

import { ArrowLeft, Download, Printer } from "lucide-react";
import { useParams } from "next/navigation";
import { DataView } from "@/components/data-view";
import { Button, ErrorState, Loading, StatusBadge, Table, Td, Tag } from "@/components/ui";
import { API_URL } from "@/lib/api";
import { metric, STRATEGY_COLOR, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Report, ReportSection, Stats } from "@/lib/types";

export default function ReportView() {
  const { id } = useParams<{ id: string }>();
  const rep = useApi<Report>(`/api/reports/${id}`);
  if (rep.error && !rep.data) return <ErrorState message={rep.error} onRetry={rep.reload} />;
  if (!rep.data) return <Loading label="Loading report" />;
  const r = rep.data;

  return (
    <article className="mx-auto max-w-5xl">
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Button href="/reports" variant="ghost" icon={<ArrowLeft className="size-4" />}>All reports</Button>
        <div className="flex flex-wrap gap-2">
          <Button icon={<Download className="size-4" />} href={`${API_URL}/api/reports/${r.id}/export?format=csv`}>Export CSV</Button>
          <Button icon={<Download className="size-4" />} href={`${API_URL}/api/reports/${r.id}/export?format=json`}>Export JSON</Button>
          <Button variant="primary" icon={<Printer className="size-4" />} onClick={() => window.print()}>Print / save as PDF</Button>
        </div>
      </div>
      <header className="mb-6 border-b border-line pb-4">
        <div className="mb-2 flex flex-wrap gap-2"><Tag>{r.kind === "experiment" ? "Experiment report" : "Red / Blue exercise report"}</Tag><Tag tone="info">Synthetic data</Tag></div>
        <h1 className="text-[24px] font-medium tracking-[-0.01em]">{r.title}</h1>
        <p className="mt-1 text-[13px] text-ink-3">Generated {when(r.generated_at)}</p>
      </header>
      <nav className="no-print mb-6 rounded-xl border border-line bg-surface p-3" aria-label="Report sections">
        <ol className="grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
          {r.sections.map((s) => <li key={s.key}><a href={`#${s.key}`} className="text-ink-2 hover:text-accent">{s.title}</a></li>)}
        </ol>
      </nav>
      <div className="flex flex-col gap-8">
        {r.sections.map((s) => <Section key={s.key} s={s} />)}
      </div>
    </article>
  );
}

function Section({ s }: { s: ReportSection }) {
  return (
    <section id={s.key} className="scroll-mt-20 break-inside-avoid-page">
      <h2 className="mb-2 text-[17px] font-medium text-ink">{s.title}</h2>
      {s.text && <p className="mb-3 text-[14px] leading-relaxed text-ink-2">{s.text}</p>}
      {s.findings && s.findings.length > 0 && (
        <ul className="mb-3 list-disc space-y-1 pl-5 text-[14px] text-ink-2">{s.findings.map((f, i) => <li key={i}>{f.text}</li>)}</ul>
      )}
      <SectionData s={s} />
    </section>
  );
}

type MetricRow = { metric: string; label: string; unit: string; better: string } & Record<string, Stats | string>;

function SectionData({ s }: { s: ReportSection }) {
  const d = s.data as Record<string, unknown> | unknown[] | null | undefined;
  if (d === null || d === undefined) return s.text || s.findings?.length ? null : <p className="text-[13px] text-ink-3">Not applicable for this report.</p>;

  // Experiment metrics table: rows of metric × condition statistics.
  if (s.key === "metrics" && d && !Array.isArray(d) && Array.isArray((d as { table?: unknown }).table)) {
    const rows = (d as { table: MetricRow[] }).table;
    const conds = Object.keys(rows[0] || {}).filter((k) => !["metric", "label", "unit", "better"].includes(k));
    return (
      <div className="rounded-xl border border-line bg-surface">
        <Table head={["Metric", ...conds.map((c) => <span key={c} className="inline-flex items-center gap-1.5"><span className="inline-block size-2.5 rounded-full" style={{ background: STRATEGY_COLOR[c] }} aria-hidden />{c.replace("_", " ")}</span>)]} dense>
          {rows.map((row) => (
            <tr key={row.metric}>
              <Td>{row.label} <span className="text-ink-3">({row.better} better)</span></Td>
              {conds.map((c) => {
                const st = row[c] as Stats;
                return <Td key={c} num>{metric(row.metric, st.mean)}{st.ci95 && <span className="block text-[11px] text-ink-3">95% CI {metric(row.metric, st.ci95[0])} – {metric(row.metric, st.ci95[1])}</span>}</Td>;
              })}
            </tr>
          ))}
        </Table>
      </div>
    );
  }
  // Exercise comparison rows.
  if (s.key === "comparison" && d && !Array.isArray(d) && Array.isArray((d as { rows?: unknown }).rows)) {
    const rows = (d as { rows: { metric: string; attack: number | null; defended: number | null; difference: number | null }[]; note?: string });
    return (
      <div className="rounded-xl border border-line bg-surface">
        <Table head={["Metric", "Emergency", "With fixes", "Difference"]} dense>
          {rows.rows.map((c) => (
            <tr key={c.metric}><Td>{c.metric.replace(/_/g, " ")}</Td><Td num>{metric(c.metric, c.attack)}</Td><Td num>{metric(c.metric, c.defended)}</Td>
              <Td num>{c.difference == null ? "–" : `${c.difference > 0 ? "+" : ""}${metric(c.metric, c.difference)}`}</Td></tr>
          ))}
        </Table>
        {rows.note && <p className="px-3 py-2 text-[12px] text-ink-3">{rows.note}</p>}
      </div>
    );
  }
  if (s.key === "limitations" && Array.isArray(d)) {
    return <ul className="list-disc space-y-1 pl-5 text-[14px] text-ink-2">{d.map((x, i) => <li key={i}>{String(x)}</li>)}</ul>;
  }
  if (s.key === "disruptions" && Array.isArray(d)) {
    if (!d.length) return <p className="text-[13px] text-ink-3">No disruptions (control scenario).</p>;
    return (
      <div className="rounded-xl border border-line bg-surface">
        <Table head={["Disruption", "Targets", "Window", "Intensity", "Effect"]} dense>
          {(d as { type: string; targets: string[]; start_hour: number; duration_hours: number; severity: number | null; demand_multiplier: number | null; effect: string }[]).map((e, i) => (
            <tr key={i}><Td>{e.type}</Td><Td>{e.targets.join(", ")}</Td><Td num>{e.start_hour}–{e.start_hour + e.duration_hours} h</Td>
              <Td num>{e.demand_multiplier ? `×${e.demand_multiplier}` : `${Math.round((e.severity || 0) * 100)}%`}</Td><Td className="text-[12px] text-ink-3">{e.effect}</Td></tr>
          ))}
        </Table>
      </div>
    );
  }
  // Exercise: Red Team findings and Blue Team fixes.
  if (s.key === "agents" && Array.isArray(d)) {
    const ps = d as { id: string; severity: string; area: string; title: string; evidence: string; outcome?: string | null }[];
    return (
      <ul className="space-y-2 text-[13px]">{ps.map((x) => (
        <li key={x.id} className="rounded-lg border border-line px-3 py-2">
          <div className="flex flex-wrap items-center gap-2"><span className="num text-ink-3">{x.id}</span><span className="font-medium text-ink">{x.title}</span><StatusBadge status={x.severity === "warning" ? "warning" : x.severity === "critical" ? "critical" : "degraded"} label={x.severity} />{x.outcome && <Tag>{x.outcome}</Tag>}</div>
          <p className="mt-1 text-ink-2">{x.evidence}</p>
        </li>))}
      </ul>
    );
  }
  if (s.key === "proposals" && Array.isArray(d) && d.length && typeof d[0] === "object" && d[0] && "addresses" in d[0]) {
    const fs = d as { id: string; title: string; detail: string; limit: string; addresses: string[]; within_limits: boolean; tested: boolean }[];
    return (
      <ul className="space-y-2 text-[13px]">{fs.map((x) => (
        <li key={x.id} className="rounded-lg border border-line px-3 py-2">
          <div className="flex flex-wrap items-center gap-2"><span className="num text-ink-3">{x.id}</span><span className="font-medium text-ink">{x.title}</span>{x.tested && <Tag tone="info">tested</Tag>}{!x.within_limits && <Tag tone="crit">rejected</Tag>}</div>
          <p className="mt-1 text-ink-2">{x.detail}</p>
          <p className="mt-1 text-[12px] text-ink-3">Limit: {x.limit}{x.addresses.length > 0 && <> · targets {x.addresses.join(", ")}</>}</p>
        </li>))}
      </ul>
    );
  }
  if (s.key === "agents" && d && !Array.isArray(d)) {
    const a = d as { agents: { id: string; name: string; role: string }[]; decisions_referenced?: { agent: string; status: string; explanation: string }[] };
    return (
      <div className="space-y-3 text-[13px]">
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">{a.agents.map((x) => <li key={x.id} className="rounded border border-line px-3 py-2"><div className="font-medium text-ink">{x.name}</div><div className="text-ink-3">{x.role}</div></li>)}</ul>
        {a.decisions_referenced && a.decisions_referenced.length > 0 && (
          <ul className="space-y-1.5">{a.decisions_referenced.map((x, i) => <li key={i} className="flex items-start gap-2"><StatusBadge status={x.status} /><span className="text-ink-2"><span className="text-ink">{x.agent.replace("_", " ")}</span> · {x.explanation}</span></li>)}</ul>
        )}
      </div>
    );
  }
  return <div className="rounded-xl border border-line bg-surface p-3 text-[13px]"><DataView value={d} /></div>;
}

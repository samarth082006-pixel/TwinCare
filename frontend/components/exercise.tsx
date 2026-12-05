"use client";

import { ArrowRight, Check, FileText, FlaskConical, ShieldCheck, Swords, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisProps, ChartFrame, gridProps, tooltipProps } from "@/components/charts";
import { DualReplay } from "@/components/simulator";
import { Button, Card, ConfirmDialog, cx, ErrorState, Notice, Progress, StatusBadge, Table, Td, Tag } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { metric, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { Exercise, Fix, Problem } from "@/lib/types";

const SEVERITY: Record<Problem["severity"], { label: string; dot: string; ink: string }> = {
  critical: { label: "Critical", dot: "bg-crit", ink: "text-crit-ink" },
  serious: { label: "Serious", dot: "bg-serious", ink: "text-serious" },
  warning: { label: "Warning", dot: "bg-warn", ink: "text-warn-ink" },
};

const OUTCOME: Record<NonNullable<Problem["outcome"]>, { label: string; tone: "ok" | "info" | "neutral" | "crit" }> = {
  solved: { label: "Solved", tone: "ok" },
  reduced: { label: "Reduced", tone: "info" },
  unchanged: { label: "Unchanged", tone: "neutral" },
  worse: { label: "Worse", tone: "crit" },
  external: { label: "Caused by the emergency", tone: "neutral" },
};

const COMPARE: { key: string; label: string }[] = [
  { key: "unmet_demand", label: "Patients not admitted" },
  { key: "unmet_fraction", label: "Share of demand not admitted" },
  { key: "avg_wait_hours", label: "Average wait for admission" },
  { key: "overload_hours", label: "Hospital-hours over safe capacity" },
  { key: "shortage_hours", label: "Hospital-hours short of supplies" },
  { key: "recovery_hours", label: "Time to recover after the emergency" },
  { key: "access_disparity", label: "Gap between best- and worst-served areas" },
  { key: "cascade_max_depth", label: "Longest chain of knock-on failures" },
];

const STEPS = ["Emergency run", "Red Team findings", "Blue Team fixes", "Test the fixes", "Results"];

function stepIndex(ex: Exercise): number {
  if (ex.status === "completed") return ex.defended_simulation_id ? 5 : 2;
  if (ex.defended_simulation_id || ex.stage === "defence_simulation" || (ex.status === "running" && ex.chosen_fixes)) return 3;
  if (ex.status === "awaiting_approval") return 3;
  return ex.steps.some((s) => s.step === "agent_analysis") ? 1 : 0;
}

/** Number shown next to a problem: the same measure it was found with. */
function value(p: Problem, v: number | undefined) {
  if (v === undefined || v === null) return "–";
  if (p.kind === "zone_unmet_share") return `${(v * 100).toFixed(1)}%`;
  if (p.kind === "zone_no_ambulance") return `${v} calls`;
  if (p.kind === "cascade_depth") return `${v} steps`;
  return `${v} h`;
}

export function ExercisePanel({ id, onClose }: { id: string; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useToast();
  const { reloadOverview } = useTwin();
  const res = useApi<Exercise>(`/api/exercises/${id}`, 1500);
  const ex = res.data && res.data.id === id ? res.data : null;
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settled = !!ex && ex.status !== "running";
  useEffect(() => {
    if (settled) reloadOverview();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps

  if (res.error && !ex) return <Card className="mb-6" title="Exercise"><ErrorState message={res.error} onRetry={res.reload} /></Card>;
  if (!ex) return <Card className="mb-6" title="Exercise"><Progress value={0.02} label="Loading the exercise" /></Card>;

  const problems = ex.problems || [];
  const fixes = (ex.fixes || []).filter((f) => f.within_limits);
  const rejected = (ex.fixes || []).find((f) => !f.within_limits);
  const deciding = ex.status === "awaiting_approval";
  const picked = chosen ?? new Set(ex.chosen_fixes ?? fixes.map((f) => f.id));
  const tested = !!ex.defended_simulation_id && ex.status === "completed";
  const idx = stepIndex(ex);
  const focusFix = fixes.find((f) => f.id === focus);
  const covered = new Set(fixes.filter((f) => picked.has(f.id)).flatMap((f) => f.addresses));

  const toggle = (fid: string) => {
    const next = new Set(picked);
    if (next.has(fid)) next.delete(fid);
    else next.add(fid);
    setChosen(next);
  };

  const test = async () => {
    setConfirm(false);
    setPending("test");
    setError(null);
    try {
      await api.post(`/api/exercises/${ex.id}/test-fixes`, { fix_ids: [...picked] });
      toast({ tone: "info", title: "Testing the Blue Team fixes", body: "Re-running the same emergency with the fixes you chose." });
      res.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(null);
    }
  };
  const report = async () => {
    setPending("report");
    try {
      const r = await api.post<{ id: string }>("/api/reports", { source_kind: "exercise", source_id: ex.id });
      router.push(`/reports/${r.id}`);
    } catch (e) {
      setError(errorText(e));
      setPending(null);
    }
  };

  const outcomes = problems.reduce<Record<string, number>>((m, p) => (p.outcome ? { ...m, [p.outcome]: (m[p.outcome] || 0) + 1 } : m), {});

  return (
    <div className="mb-6 flex flex-col gap-4">
      <Card
        title={`Exercise: ${ex.scenario_name}`}
        subtitle={`Started ${when(ex.started_at)}${ex.scenario?.origin === "red_team" ? " · emergency created by the Red Team" : ""}`}
        actions={<div className="flex items-center gap-2"><StatusBadge status={ex.status} label={deciding ? "Waiting for your choice" : undefined} /><Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={onClose}>Close</Button></div>}
      >
        <ol className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-5" aria-label="Exercise steps">
          {STEPS.map((s, i) => {
            const done = i < idx, current = i === idx && ex.status !== "failed";
            return (
              <li key={s} aria-current={current ? "step" : undefined} className="flex min-w-0 flex-col gap-2">
                <span className={cx("h-1 rounded-full", done ? "bg-accent" : current ? "bg-[color-mix(in_oklab,var(--accent)_45%,var(--surface-3))]" : "bg-surface-3")} />
                <span className={cx("flex items-center gap-1.5 text-[13px]", done ? "text-ink-2" : current ? "text-ink" : "text-ink-3")}>
                  {done ? <Check className="size-3.5 shrink-0 text-accent" aria-label="done" /> : <span className="num w-3.5 shrink-0 text-center text-[11px]">{i + 1}</span>}
                  <span className="truncate">{s}</span>
                </span>
              </li>
            );
          })}
        </ol>
        {ex.status === "running" && (
          <div className="mt-4"><Progress value={Math.max(0.05, idx / 5)} label="Exercise progress" /><p className="mt-1.5 text-[13px] text-ink-3">{ex.steps.at(-1)?.detail || "Starting"}</p></div>
        )}
        {ex.error && <div className="mt-4"><ErrorState message={ex.error} /></div>}
        {error && <div className="mt-4"><ErrorState message={error} /></div>}
        {ex.status === "completed" && !ex.defended_simulation_id && problems.length === 0 && (
          <div className="mt-4"><Notice tone="ok">The Red Team found no problems: the network coped with this emergency on its own.</Notice></div>
        )}
      </Card>

      {problems.length > 0 && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card className="border-t-[3px] border-t-crit"
            title={<span className="flex items-center gap-2"><Swords className="size-4 text-crit-ink" aria-hidden />Red Team: what went wrong</span>}
            subtitle={tested ? "Each problem re-measured on the run with fixes, the same way it was found" : "Found in the emergency run, with every hospital working on its own"}
          >
            <ul className="flex flex-col gap-2">
              {problems.map((p) => {
                const lit = focusFix ? focusFix.addresses.includes(p.id) : false;
                const sev = SEVERITY[p.severity];
                return (
                  <li key={p.id} className={cx("rounded-lg border px-3.5 py-3 transition-colors", lit ? "border-accent bg-[color-mix(in_oklab,var(--accent)_7%,var(--surface))]" : "border-line bg-surface")}>
                    <div className="flex items-start gap-3">
                      <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", sev.dot)} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <span className="text-[14px] font-medium text-ink">{p.title}</span>
                          <span className="num text-[12px] text-ink-3">{p.id}</span>
                        </div>
                        <p className="mt-1 text-[13px] text-ink-2">{p.evidence}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                          <span className={sev.ink}>{sev.label}</span>
                          <span className="text-ink-3">· {p.area}</span>
                          {deciding && !covered.has(p.id) && <span className="text-warn-ink">· no chosen fix targets this</span>}
                          {p.outcome && (
                            <span className="ml-auto flex items-center gap-2">
                              <span className="num text-ink-2">{value(p, p.before)} <ArrowRight className="inline size-3 text-ink-3" aria-label="to" /> {value(p, p.after)}</span>
                              <Tag tone={OUTCOME[p.outcome].tone}>{OUTCOME[p.outcome].label}</Tag>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className="border-t-[3px] border-t-accent"
            title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-accent" aria-hidden />Blue Team: how to fix it</span>}
            subtitle={deciding ? "Choose the fixes to test. Each stays within fixed safety limits." : tested ? `${ex.chosen_fixes?.length || 0} of ${fixes.length} fixes were tested` : "Proposed fixes"}
            actions={deciding && <Button variant="primary" icon={<FlaskConical className="size-4" />} disabled={picked.size === 0} pending={pending === "test"} onClick={() => setConfirm(true)}>Test {picked.size} fix{picked.size === 1 ? "" : "es"}</Button>}
          >
            {fixes.length === 0 ? <p className="text-[13px] text-ink-3">No fixes within the safety limits.</p> : (
              <ul className="flex flex-col gap-2" onMouseLeave={() => setFocus(null)}>
                {fixes.map((f) => <FixRow key={f.id} f={f} on={picked.has(f.id)} editable={deciding} onToggle={() => toggle(f.id)} onFocus={() => setFocus(f.id)} />)}
              </ul>
            )}
            {rejected && <p className="mt-3 text-[12px] text-ink-3">Not offered because they broke the safety limits: {rejected.detail}</p>}
          </Card>
        </div>
      )}
      <ConfirmDialog open={confirm} title={`Test ${picked.size} fix${picked.size === 1 ? "" : "es"}?`} confirmLabel="Run the test" onCancel={() => setConfirm(false)} onConfirm={test}
        body="The same emergency is run again with the same random events, this time with your chosen fixes in place. The first run is kept for the comparison." />

      {tested && ex.comparison && (
        <Card title="Before and after" subtitle={ex.comparison_note}
          actions={<Button icon={<FileText className="size-4" />} pending={pending === "report"} onClick={report}>Create report</Button>}>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(["solved", "reduced", "unchanged", "worse"] as const).map((k) => (
              <div key={k} className="rounded-lg border border-line px-4 py-3">
                <div className="text-[13px] text-ink-3">Problems {OUTCOME[k].label.toLowerCase()}</div>
                <div className={cx("display num mt-2 text-[40px]", k === "worse" && outcomes[k] ? "text-crit-ink" : k === "solved" && outcomes[k] ? "text-ok-ink" : "text-ink")}>{outcomes[k] || 0}</div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Table head={["", "Emergency", "With fixes", "Change"]}>
              {COMPARE.map(({ key, label }) => {
                const c = ex.comparison!.find((r) => r.metric === key);
                if (!c) return null;
                return (
                  <tr key={key}>
                    <Td>{label}</Td><Td num>{metric(key, c.attack)}</Td><Td num>{metric(key, c.defended)}</Td>
                    <Td num>{c.difference === null ? "–" : c.difference === 0 ? "no change" : `${c.difference > 0 ? "+" : "−"}${metric(key, Math.abs(c.difference))}`}</Td>
                  </tr>
                );
              })}
            </Table>
            {ex.attack_series && ex.defended_series && (
              <ChartFrame title="Patients not admitted, per hour" unit="patients" height={260}
                legend={[{ label: "Emergency", color: "var(--s2)" }, { label: "With fixes", color: "var(--s1)" }]}>
                <ResponsiveContainer>
                  <LineChart data={ex.attack_series.rows.map((r, i) => ({ t: r.t, before: r.unmet, after: ex.defended_series!.rows[i]?.unmet }))} margin={{ top: 6, right: 8, bottom: 0, left: -12 }}>
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="t" {...axisProps} tickFormatter={(t) => `${t}h`} minTickGap={24} />
                    <YAxis {...axisProps} allowDecimals={false} />
                    <Tooltip {...tooltipProps} labelFormatter={(t) => `Hour ${t}`} />
                    <Line dataKey="before" name="Emergency" stroke="var(--s2)" strokeWidth={2} dot={false} isAnimationActive={false} />
                    <Line dataKey="after" name="With fixes" stroke="var(--s1)" strokeWidth={2} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </ChartFrame>
            )}
          </div>
        </Card>
      )}

      {tested && ex.attack_simulation_id && ex.defended_simulation_id && (
        <Card title="Watch both runs side by side" subtitle="Same emergency, same clock. The differences come from the fixes.">
          <DualReplay left={{ simId: ex.attack_simulation_id, title: "Emergency" }} right={{ simId: ex.defended_simulation_id, title: "With Blue Team fixes" }} />
        </Card>
      )}
    </div>
  );
}

function FixRow({ f, on, editable, onToggle, onFocus }: { f: Fix; on: boolean; editable: boolean; onToggle: () => void; onFocus: () => void }) {
  const body = (
    <>
      <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-accent bg-accent text-[var(--accent-ink)]" : "border-line-strong bg-surface")} aria-hidden>
        {on && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-[14px] font-medium text-ink">{f.title}</span>
          <span className="text-[12px] text-ink-3">{f.area}</span>
        </span>
        <span className="mt-1 block text-[13px] text-ink-2">{f.detail}</span>
        <span className="mt-2 block text-[12px] text-ink-3">Limit: {f.limit}</span>
        {f.addresses.length > 0 && <span className="mt-1 block text-[12px] text-ink-3">Targets <span className="num text-ink-2">{f.addresses.join(", ")}</span></span>}
      </span>
    </>
  );
  const cls = cx("flex w-full items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors", on ? "border-[color-mix(in_oklab,var(--accent)_45%,var(--line))]" : "border-line", editable && "hover:bg-surface-2");
  return (
    <li onMouseEnter={onFocus} onFocus={onFocus}>
      {editable ? <button type="button" role="checkbox" aria-checked={on} onClick={onToggle} className={cls}>{body}</button> : <div className={cx(cls, !on && "opacity-60")}>{body}</div>}
    </li>
  );
}

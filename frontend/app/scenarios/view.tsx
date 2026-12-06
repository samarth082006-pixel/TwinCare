"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronDown, Copy, Pencil, Play, Plus, RotateCcw, ShieldCheck, Swords, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Button, Card, ConfirmDialog, cx, Empty, ErrorState, Field, inputCls, Loading, Notice, PageHeader, Progress, Segmented, StatusBadge, Table, Td, Tag } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { STRATEGY_LABEL, when } from "@/lib/format";
import { useApi, useJobStream } from "@/lib/hooks";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { DisruptionEvent, DisruptionType, ExerciseBrief, NetworkView, Scenario, Simulation, Template } from "@/lib/types";

type Draft = { id?: string; name: string; description: string; category: string; disruption_events: DisruptionEvent[]; simulation_duration: number; random_seed: number };

const MULT_TYPES = new Set(["heatwave", "demand_surge"]);
const STEPS = ["Template", "Details", "Disruptions", "Review"] as const;

export default function ScenarioLab() {
  const scenarios = useApi<Scenario[]>("/api/scenarios", 4000);
  const meta = useApi<{ templates: Template[]; disruption_types: DisruptionType[] }>("/api/scenarios/templates");
  const net = useApi<NetworkView>("/api/network?view=initial");
  const params = useSearchParams();
  const router = useRouter();
  const legacyExercise = params.get("exercise");
  const openExercise = (id: string) => router.push(`/mission?exercise=${id}`);
  useEffect(() => { if (legacyExercise) router.replace(`/mission?exercise=${legacyExercise}`); }, [legacyExercise, router]);
  const exercises = useApi<ExerciseBrief[]>("/api/exercises?limit=8", 6000);
  const [starting, setStarting] = useState<string | null>(null);
  const [redTeam, setRedTeam] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(params.get("new") ? { name: "", description: "", category: "custom", disruption_events: [], simulation_duration: 72, random_seed: 42 } : null);
  const [launchFor, setLaunchFor] = useState<Scenario | null>(null);
  const [toDelete, setToDelete] = useState<Scenario | null>(null);
  const { toast } = useToast();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: "name" | "status" | "updated_at" | "simulation_duration"; dir: 1 | -1 }>({ key: "updated_at", dir: -1 });
  const rows = (scenarios.data || [])
    .filter((s) => !query.trim() || `${s.name} ${s.category} ${s.status} ${s.disruption_events.map((e) => e.type).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (a[sort.key] < b[sort.key] ? -1 : a[sort.key] > b[sort.key] ? 1 : 0) * sort.dir);
  const sortHead = (key: typeof sort.key, text: string) => (
    <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))} aria-label={`Sort by ${text}`}>
      {text}{sort.key === key && <span aria-hidden>{sort.dir === 1 ? "↑" : "↓"}</span>}
    </button>
  );


  const startExercise = async (sc: Scenario) => {
    setStarting(sc.id);
    try {
      const r = await api.post<{ id: string }>("/api/exercises", { scenario_id: sc.id });
      openExercise(r.id);
      exercises.reload();
      scenarios.reload();
    } catch (e) {
      toast({ tone: "error", title: "Could not start the exercise", body: errorText(e) });
    } finally {
      setStarting(null);
    }
  };

  const del = async () => {
    if (!toDelete) return;
    try {
      await api.del(`/api/scenarios/${toDelete.id}`);
      toast({ title: `Deleted "${toDelete.name}"` });
      scenarios.reload();
    } catch (e) {
      toast({ tone: "error", title: "Could not delete the scenario", body: errorText(e) });
    }
    setToDelete(null);
  };

  return (
    <>
      <PageHeader
        title="Emergency Scenarios"
        description="Build an emergency, or let the Red Team design one. The Red Team then finds what goes wrong, and the Blue Team proposes fixes you can test on the same emergency."
        actions={!draft && <>
          <Button icon={<Swords className="size-4" />} onClick={() => setRedTeam(true)} disabled={redTeam}>Let the Red Team create one</Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setDraft({ name: "", description: "", category: "custom", disruption_events: [], simulation_duration: 72, random_seed: 42 })}>New scenario</Button>
        </>}
      />

      <AnimatePresence mode="wait">
        {draft && meta.data && net.data ? (
          <motion.div key="builder" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mb-6">
            <Builder
              key={`${draft.id || "new"}:${draft.name}`} initial={draft} templates={meta.data.templates} types={meta.data.disruption_types} net={net.data}
              onCancel={() => setDraft(null)}
              onSaved={(sc, next) => { setDraft(null); scenarios.reload(); toast({ title: `Saved "${sc.name}"` }); if (next === "run") setLaunchFor(sc); if (next === "exercise") startExercise(sc); }}
            />
          </motion.div>
        ) : draft ? <Loading label="Loading templates and network" /> : null}
      </AnimatePresence>

      {redTeam && <RedTeamCreate onClose={() => setRedTeam(false)} onCreated={(sc) => { setRedTeam(false); scenarios.reload(); startExercise(sc); }} />}
      {launchFor && <LaunchPanel scenario={launchFor} onExercise={() => { const sc = launchFor; setLaunchFor(null); startExercise(sc); }} onClose={() => { setLaunchFor(null); scenarios.reload(); }} />}

      {(exercises.data?.length || 0) > 0 && (
        <Card className="mb-6" title="Recent exercises" bodyClass="p-0">
          <Table head={["Emergency", "Red Team found", "Blue Team fixes", "Result", "Started", ""]}>
            {exercises.data!.map((x) => (
              <tr key={x.id} className="hover:bg-surface-2/50">
                <Td><span className="font-medium text-ink">{x.scenario_name}</span></Td>
                <Td>{x.problems ? <>{x.problems} problems{x.critical > 0 && <span className="text-crit-ink"> · {x.critical} critical</span>}</> : <span className="text-ink-3">–</span>}</Td>
                <Td num>{x.fixes || "–"}</Td>
                <Td>{x.status === "completed" && x.solved + x.reduced > 0 ? <span className="text-ink-2">{x.solved} solved, {x.reduced} reduced</span> : <StatusBadge status={x.status} label={x.status === "awaiting_approval" ? "Waiting for your choice" : undefined} />}</Td>
                <Td className="whitespace-nowrap text-ink-3">{when(x.started_at)}</Td>
                <Td><div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => openExercise(x.id)}>Open</Button></div></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Card title="Scenarios" bodyClass="p-0"
        actions={<input className={`${inputCls} w-64`} placeholder="Filter scenarios" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter scenarios" />}>
        {scenarios.error ? <div className="p-4"><ErrorState message={scenarios.error} onRetry={scenarios.reload} /></div>
          : !scenarios.data ? <div className="px-4"><Loading /></div>
          : scenarios.data.length === 0 ? (
            <div className="p-4"><Empty title="No scenarios yet" action={<Button variant="primary" onClick={() => setDraft({ name: "", description: "", category: "custom", disruption_events: [], simulation_duration: 72, random_seed: 42 })}>Create the first scenario</Button>}>Start from a template such as Heatwave or Compound Emergency, or build one from scratch.</Empty></div>
          ) : (
            <Table head={[sortHead("name", "Scenario"), "Disruptions", sortHead("simulation_duration", "Length"), "Made by", sortHead("status", "Status"), sortHead("updated_at", "Updated"), ""]}>
              {rows.length === 0 && <tr><Td><span className="text-ink-3">No scenarios match “{query}”.</span></Td></tr>}
              {rows.map((s) => (
                <tr key={s.id} className="hover:bg-surface-2/50">
                  <Td>
                    <div className="font-medium text-ink">{s.name}</div>
                    {s.validation && !s.validation.valid && <div className="mt-0.5 text-[12px] text-crit-ink">{s.validation.errors[0]}</div>}
                  </Td>
                  <Td><div className="flex max-w-80 flex-wrap gap-1">{s.disruption_events.length ? s.disruption_events.map((e, i) => <Tag key={i}>{label(meta.data?.disruption_types, e.type)}</Tag>) : <span className="text-ink-3">none (control)</span>}</div></Td>
                  <Td num>{s.simulation_duration} h</Td>
                  <Td>{s.origin === "red_team" ? <Tag tone="serious">Red Team</Tag> : <span className="text-ink-3">You</span>}</Td>
                  <Td><StatusBadge status={s.status} /></Td>
                  <Td className="whitespace-nowrap text-ink-3">{when(s.updated_at)}</Td>
                  <Td>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="primary" icon={<Swords className="size-3.5" />} disabled={!s.validation?.valid || s.status === "running"} pending={starting === s.id} onClick={() => startExercise(s)} title={!s.validation?.valid ? "Fix the problems with this scenario first" : "Red Team finds the problems, Blue Team proposes fixes"}>Red / Blue exercise</Button>
                      <Button size="sm" icon={<Play className="size-3.5" />} disabled={!s.validation?.valid || s.status === "running"} onClick={() => setLaunchFor(s)} title={!s.validation?.valid ? "Fix the problems with this scenario first" : "Run it once and watch it in the City Map"}>Run</Button>
                      <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} disabled={s.status === "running"} onClick={() => setDraft({ id: s.id, name: s.name, description: s.description, category: s.category, disruption_events: s.disruption_events, simulation_duration: s.simulation_duration, random_seed: s.random_seed })}>Edit</Button>
                      <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => setDraft({ name: `${s.name} (copy)`.slice(0, 120), description: s.description, category: s.category, disruption_events: s.disruption_events.map((e) => ({ ...e })), simulation_duration: s.simulation_duration, random_seed: s.random_seed })} title="Open a copy in the builder">Duplicate</Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} disabled={s.status === "running"} onClick={() => setToDelete(s)}>Delete</Button>
                    </div>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
      </Card>
      <ConfirmDialog open={!!toDelete} danger title="Delete scenario?" confirmLabel="Delete scenario" onCancel={() => setToDelete(null)} onConfirm={del}
        body={<>This removes <b>{toDelete?.name}</b>. Simulations, experiments and reports already run from it are kept.</>} />
    </>
  );
}

function label(types: DisruptionType[] | undefined, t: string) {
  return types?.find((x) => x.type === t)?.label || t;
}

// ----------------------------------------------------------------- builder
function Builder({ initial, templates, types, net, onCancel, onSaved }: {
  initial: Draft; templates: Template[]; types: DisruptionType[]; net: NetworkView; onCancel: () => void; onSaved: (s: Scenario, next: "run" | "exercise" | null) => void;
}) {
  const [step, setStep] = useState(initial.id ? 1 : 0);
  const [d, setD] = useState<Draft>(initial);
  const [advanced, setAdvanced] = useState(false);
  const [validation, setValidation] = useState<{ valid: boolean; errors: string[]; warnings: string[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targetsFor = (kind: string) => {
    if (kind === "zone") return net.zones.map((z) => ({ id: z.id, name: z.name }));
    if (kind === "hospital") return net.hospitals.map((h) => ({ id: h.id, name: h.name }));
    if (kind === "depot") return net.depots.map((x) => ({ id: x.id, name: x.name }));
    return [...net.zones.map((z) => ({ id: z.id, name: `${z.name} (all links)` })), ...net.hospitals.map((h) => ({ id: h.id, name: `${h.name} (all links)` }))];
  };

  const pick = (t: Template) => {
    setD((x) => ({ ...x, name: x.name || t.name, description: x.description || t.description, category: t.category, disruption_events: t.disruption_events.map((e) => ({ ...e })) }));
    setStep(1);
  };

  const update = (i: number, patch: Partial<DisruptionEvent>) => setD((x) => ({ ...x, disruption_events: x.disruption_events.map((e, k) => (k === i ? { ...e, ...patch } : e)) }));
  const addEvent = (type: string) => setD((x) => ({ ...x, disruption_events: [...x.disruption_events, type === "mass_casualty"
    ? { type, targets: [], severity: 0.35, demand_multiplier: null, casualties: 40, start_hour: 18, duration_hours: 2 }
    : { type, targets: [], severity: 0.5, demand_multiplier: MULT_TYPES.has(type) ? 1.6 : null, start_hour: 6, duration_hours: 24 }] }));

  // Local checks give immediate feedback; the server is the authority (validated on Review).
  const localErrors = useMemo(() => {
    const out: string[] = [];
    if (d.name.trim().length < 3) out.push("Name must be at least 3 characters.");
    d.disruption_events.forEach((e, i) => {
      if (!e.targets.length) out.push(`Disruption ${i + 1}: choose at least one target.`);
      if (e.start_hour >= d.simulation_duration) out.push(`Disruption ${i + 1}: starts after the simulation ends.`);
    });
    return out;
  }, [d]);

  const save = async (next: "run" | "exercise" | null) => {
    setSaving(true);
    setError(null);
    try {
      const body = toBody(d);
      const sc = d.id ? await api.put<Scenario>(`/api/scenarios/${d.id}`, body) : await api.post<Scenario>("/api/scenarios", body);
      const v = await api.post<{ valid: boolean; errors: string[]; warnings: string[] }>(`/api/scenarios/${sc.id}/validate`);
      setValidation(v);
      setD((x) => ({ ...x, id: sc.id }));
      if (!v.valid) {
        setError("Saved as a draft. Fix the problems below before running it.");
        return;
      }
      onSaved({ ...sc, status: "ready", validation: v }, next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title={d.id ? `Edit scenario` : "New scenario"}
      subtitle="Synthetic disruptions only. Values are model parameters, not forecasts."
      actions={<div className="flex gap-1.5"><Button variant="ghost" size="sm" icon={<RotateCcw className="size-3.5" />} onClick={() => { setD(initial); setStep(initial.id ? 1 : 0); }} title="Discard changes made in this builder">Reset</Button><Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button></div>}
    >
      <ol className="mb-5 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              onClick={() => (i < step || (i <= 2 && step > 0) ? setStep(i) : undefined)} aria-current={i === step ? "step" : undefined}
              className={cx("flex items-center gap-2 rounded-md px-2.5 py-1 text-[13px]", i === step ? "bg-surface-3 text-ink" : i < step ? "text-ink-2 hover:text-ink" : "text-ink-3")}
            >
              <span className={cx("num flex size-5 items-center justify-center rounded-full border text-[11px]", i < step ? "border-accent bg-accent text-[var(--accent-ink)]" : i === step ? "border-accent text-accent" : "border-line-strong")}>{i < step ? "✓" : i + 1}</span>
              {s}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <button key={t.key} onClick={() => pick(t)} className="rounded-md border border-line bg-surface-2 p-3 text-left hover:border-line-strong hover:bg-surface-3">
              <div className="flex items-center justify-between gap-2"><span className="font-medium text-ink">{t.name}</span><span className="text-[12px] text-ink-3">{t.disruption_events.length} disruption{t.disruption_events.length === 1 ? "" : "s"}</span></div>
              <p className="mt-1 text-[13px] text-ink-3">{t.description}</p>
            </button>
          ))}
          <button onClick={() => setStep(1)} className="rounded-md border border-dashed border-line-strong p-3 text-left text-ink-2 hover:bg-surface-2">
            <div className="font-medium">Start from scratch</div><p className="mt-1 text-[13px] text-ink-3">Add your own disruptions.</p>
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="grid max-w-2xl grid-cols-1 gap-4">
          <Field label="Scenario name" htmlFor="sc-name" error={d.name && d.name.trim().length < 3 ? "At least 3 characters." : null}>
            <input id="sc-name" className={inputCls} value={d.name} maxLength={80} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Northern heatwave with depot outage" />
          </Field>
          <Field label="Description" htmlFor="sc-desc" hint="What this scenario is meant to test.">
            <textarea id="sc-desc" className={cx(inputCls, "h-20 py-2")} value={d.description} maxLength={600} onChange={(e) => setD({ ...d, description: e.target.value })} />
          </Field>
          <button onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink">
            <ChevronDown className={cx("size-4 transition-transform", advanced && "rotate-180")} /> Length of the run
          </button>
          {advanced && (
            <div className="max-w-xs">
              <Field label="Simulated hours" htmlFor="sc-dur" hint="Between 12 and 168 hours (one week).">
                <input id="sc-dur" type="number" min={12} max={168} className={inputCls} value={d.simulation_duration} onChange={(e) => setD({ ...d, simulation_duration: Math.max(12, Math.min(168, +e.target.value || 12)) })} />
              </Field>
            </div>
          )}
          <div className="flex gap-2"><Button onClick={() => setStep(0)} icon={<ArrowLeft className="size-4" />}>Templates</Button><Button variant="primary" disabled={d.name.trim().length < 3} onClick={() => setStep(2)} icon={<ArrowRight className="size-4" />}>Disruptions</Button></div>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-3">
          {d.disruption_events.length === 0 && <Notice>No disruptions: the scenario will run as a control condition (normal operations).</Notice>}
          {d.disruption_events.map((e, i) => {
            const info = types.find((t) => t.type === e.type)!;
            const options = targetsFor(info.targets);
            return (
              <div key={i} className="rounded-md border border-line bg-surface-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div><div className="font-medium text-ink">{i + 1}. {info.label}</div><p className="text-[12px] text-ink-3">{info.effect}</p></div>
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setD((x) => ({ ...x, disruption_events: x.disruption_events.filter((_, k) => k !== i) }))}>Remove</Button>
                </div>
                <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto]">
                  <Field label={`Targets (${info.targets.replace("_or_", " or ")}s)`} hint={`${e.targets.length} selected`}>
                    <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      <button className="rounded border border-line-strong px-2 py-0.5 text-[12px] text-ink-3 hover:text-ink" onClick={() => update(i, { targets: e.targets.length === options.length ? [] : options.map((o) => o.id) })}>{e.targets.length === options.length ? "Clear" : "All"}</button>
                      {options.map((o) => {
                        const on = e.targets.includes(o.id);
                        return (
                          <button key={o.id} aria-pressed={on} onClick={() => update(i, { targets: on ? e.targets.filter((t) => t !== o.id) : [...e.targets, o.id] })}
                            className={cx("rounded border px-2 py-0.5 text-[12px]", on ? "border-accent bg-[color-mix(in_oklab,var(--accent)_16%,transparent)] text-ink" : "border-line-strong text-ink-2 hover:text-ink")}>
                            {o.name}
                          </button>
                        );
                      })}
                    </div>
                  </Field>
                  <div className={cx("grid gap-3", e.type === "mass_casualty" ? "grid-cols-2 lg:w-[460px]" : "grid-cols-3 lg:w-[420px]")}>
                    {e.type === "mass_casualty" && (
                      <Field label="Number injured" hint="5 – 200">
                        <input type="number" step={1} min={5} max={200} className={inputCls} value={e.casualties ?? 40} onChange={(ev) => update(i, { casualties: Math.max(5, Math.min(200, Math.round(+ev.target.value || 5))) })} />
                      </Field>
                    )}
                    {MULT_TYPES.has(e.type) ? (
                      <Field label="Demand multiplier" hint="1.0 – 4.0">
                        <input type="number" step={0.1} min={1} max={4} className={inputCls} value={e.demand_multiplier ?? 1.5} onChange={(ev) => update(i, { demand_multiplier: Math.max(1, Math.min(4, +ev.target.value || 1)) })} />
                      </Field>
                    ) : (
                      <Field label={e.type === "mass_casualty" ? `Needing ICU: ${Math.round(e.severity * 100)}%` : `Severity: ${Math.round(e.severity * 100)}%`}
                        hint={e.type === "mass_casualty" ? "share of the injured" : e.type === "transport_disruption" ? "≥ 90% closes links" : "fraction removed"}>
                        <input type="range" min={0.05} max={1} step={0.05} value={e.severity} onChange={(ev) => update(i, { severity: +ev.target.value })} className="h-9 accent-[var(--accent)]" aria-label="Severity" />
                      </Field>
                    )}
                    <Field label="Start (hour)"><input type="number" min={0} className={inputCls} value={e.start_hour} onChange={(ev) => update(i, { start_hour: Math.max(0, +ev.target.value || 0) })} /></Field>
                    <Field label={e.type === "mass_casualty" ? "Over (hours)" : "Duration (h)"}><input type="number" min={1} className={inputCls} value={e.duration_hours} onChange={(ev) => update(i, { duration_hours: Math.max(1, +ev.target.value || 1) })} /></Field>
                  </div>
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] text-ink-3">Add disruption:</span>
            {types.map((t) => <Button key={t.type} size="sm" icon={<Plus className="size-3.5" />} onClick={() => addEvent(t.type)} disabled={d.disruption_events.length >= 12}>{t.label}</Button>)}
          </div>
          <Timeline events={d.disruption_events} duration={d.simulation_duration} types={types} />
          {localErrors.length > 0 && <ul className="list-disc pl-5 text-[13px] text-warn-ink">{localErrors.map((e) => <li key={e}>{e}</li>)}</ul>}
          <div className="flex gap-2"><Button onClick={() => setStep(1)} icon={<ArrowLeft className="size-4" />}>Details</Button><Button variant="primary" onClick={() => setStep(3)} icon={<ArrowRight className="size-4" />}>Review</Button></div>
        </div>
      )}

      {step === 3 && (
        <div className="flex max-w-3xl flex-col gap-4">
          <div className="rounded-md border border-line bg-surface-2 p-3 text-[13px]">
            <div className="text-[15px] font-medium text-ink">{d.name || "Untitled"}</div>
            {d.description && <p className="mt-1 text-ink-2">{d.description}</p>}
            <p className="mt-2 text-ink-3">{d.simulation_duration} simulated hours · {d.disruption_events.length} disruption{d.disruption_events.length === 1 ? "" : "s"}</p>
            <ul className="mt-2 space-y-1">
              {d.disruption_events.map((e, i) => (
                <li key={i} className="text-ink-2">
                  <span className="text-ink">{label(types, e.type)}</span> on {e.targets.map((t) => nameOf(net, t)).join(", ") || "—"}, {e.type === "mass_casualty" ? `${e.casualties ?? 40} injured, ${Math.round(e.severity * 100)}% needing ICU` : MULT_TYPES.has(e.type) ? `×${e.demand_multiplier}` : `severity ${Math.round(e.severity * 100)}%`}, hours {e.start_hour}–{e.start_hour + e.duration_hours}
                </li>
              ))}
            </ul>
          </div>
          {validation && (validation.valid ? <Notice tone="ok">Checked and ready.{validation.warnings.length > 0 && <> Note: {validation.warnings.join(" ")}</>}</Notice> : (
            <div role="alert" className="rounded-md border border-[color-mix(in_oklab,var(--crit)_40%,transparent)] p-3 text-[13px]">
              <div className="mb-1 font-medium text-crit-ink">This scenario cannot run yet</div>
              <ul className="list-disc space-y-0.5 pl-5 text-ink-2">{validation.errors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          ))}
          {error && <ErrorState message={error} />}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setStep(2)} icon={<ArrowLeft className="size-4" />}>Disruptions</Button>
            <Button onClick={() => save(null)} pending={saving} icon={<ShieldCheck className="size-4" />} disabled={d.name.trim().length < 3}>Save</Button>
            <Button onClick={() => save("run")} pending={saving} icon={<Play className="size-4" />} disabled={d.name.trim().length < 3}>Save and run</Button>
            <Button variant="primary" onClick={() => save("exercise")} pending={saving} icon={<Swords className="size-4" />} disabled={d.name.trim().length < 3}>Save and start Red / Blue exercise</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function nameOf(net: NetworkView, id: string) {
  return [...net.zones, ...net.hospitals, ...net.depots].find((e) => e.id === id)?.name || id;
}

function toBody(d: Draft) {
  return {
    name: d.name.trim(), description: d.description, category: d.category, simulation_duration: d.simulation_duration, random_seed: d.random_seed,
    disruption_events: d.disruption_events.map((e) => ({ ...e, demand_multiplier: MULT_TYPES.has(e.type) ? e.demand_multiplier : null, casualties: e.type === "mass_casualty" ? (e.casualties ?? 40) : null })),
  };
}

function Timeline({ events, duration, types }: { events: DisruptionEvent[]; duration: number; types: DisruptionType[] }) {
  if (!events.length) return null;
  return (
    <div className="rounded-md border border-line p-3">
      <div className="mb-2 flex justify-between text-[12px] text-ink-3"><span>Timeline</span><span className="num">0 – {duration} h</span></div>
      <div className="flex flex-col gap-1.5">
        {events.map((e, i) => {
          const left = Math.min(100, (e.start_hour / duration) * 100);
          const width = Math.max(1, Math.min(100 - left, (e.duration_hours / duration) * 100));
          return (
            <div key={i} className="flex items-center gap-2 text-[12px]">
              <span className="w-40 truncate text-ink-2">{i + 1}. {label(types, e.type)}</span>
              <div className="relative h-3 flex-1 rounded bg-surface-3">
                <div className="absolute top-0 h-3 rounded bg-accent-2/70" style={{ left: `${left}%`, width: `${width}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- launch
function LaunchPanel({ scenario, onClose, onExercise }: { scenario: Scenario; onClose: () => void; onExercise: () => void }) {
  const { reloadOverview } = useTwin();
  const { toast } = useToast();
  const [strategy, setStrategy] = useState<"baseline" | "coordinated" | "equity">("baseline");
  const [sim, setSim] = useState<Simulation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<Simulation | null>(null);
  const live = useJobStream<{ status?: string; progress?: number; latest?: { t: number; network_status: string; unmet_last_hour: number; overloaded: string[] } }>(
    sim ? `/api/simulations/${sim.id}/stream` : null,
    async () => {
      if (!sim) return;
      const r = await api.get<Simulation>(`/api/simulations/${sim.id}`);
      setDone(r);
      reloadOverview();
    },
  );

  const launch = async () => {
    setPending(true);
    setError(null);
    try {
      setSim(await api.post<Simulation>("/api/simulations/run", { scenario_id: scenario.id, strategy }));
      toast({ tone: "info", title: `Running ${scenario.name}`, body: STRATEGY_LABEL[strategy] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card className="mb-6" title={`Run: ${scenario.name}`} subtitle="Choose how hospitals respond, then watch the result in the City Map" actions={<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}>
      {!sim ? (
        <div className="flex flex-wrap items-end gap-4">
          <Field label="How hospitals respond">
            <Segmented label="Response plan" value={strategy} onChange={setStrategy} options={[{ value: "baseline", label: "Each on its own" }, { value: "coordinated", label: "Coordinated" }, { value: "equity", label: "Coordinated, vulnerable areas first" }]} />
          </Field>
          <Button variant="primary" pending={pending} icon={<Play className="size-4" />} onClick={launch}>Start the run</Button>
          {error && <div className="w-full"><ErrorState message={error} /></div>}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Progress value={done ? 1 : live?.progress || 0} label="Simulation progress" />
          {!done && live?.latest && (
            <p className="text-[13px] text-ink-2">Hour <span className="num">{live.latest.t}</span> · network <StatusBadge status={live.latest.network_status} /> · overloaded: {live.latest.overloaded.join(", ") || "none"}</p>
          )}
          {done && (done.status === "completed" ? (
            <div className="flex flex-col gap-3">
              <Notice tone="ok">
                <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-4" /> Finished ({STRATEGY_LABEL[done.strategy]}):</span>{" "}
                {done.metrics?.unmet_demand} of {done.metrics?.demand_total} patients not admitted, {done.metrics?.overload_hours} hospital-hours over safe capacity, {done.metrics?.shortage_hours} hospital-hours short of supplies.
              </Notice>
              <div className="flex flex-wrap gap-2">
                <Button href="/digital-twin" variant="primary">Open in City Map</Button>
                <Button icon={<Swords className="size-4" />} onClick={onExercise}>Red / Blue exercise on this emergency</Button>
                <Button href={`/optimisation?simulation=${done.id}`}>Plan where patients go</Button>
                <Link href="/experiments" className="self-center text-[13px] text-accent hover:underline">Compare response plans</Link>
              </div>
            </div>
          ) : <ErrorState message={done.error || "The simulation failed."} />)}
        </div>
      )}
    </Card>
  );
}

// ----------------------------------------------------------------- red team creates an emergency
function RedTeamCreate({ onClose, onCreated }: { onClose: () => void; onCreated: (s: Scenario) => void }) {
  const [job, setJob] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const live = useJobStream<{ progress?: number; stage?: string }>(job ? `/api/jobs/${job}/stream` : null, async () => {
    if (!job) return;
    try {
      const j = await api.get<{ status: string; scenario_id?: string; error?: string }>(`/api/jobs/${job}`);
      if (j.status === "completed" && j.scenario_id) onCreated(await api.get<Scenario>(`/api/scenarios/${j.scenario_id}`));
      else setError("The Red Team could not create an emergency. Try again.");
    } catch (e) {
      setError(errorText(e));
    }
    setJob(null);
  });
  const start = async () => {
    setError(null);
    setStarted(true);
    try {
      const r = await api.post<{ job_id: string }>("/api/exercises/red-team", { random_seed: Math.floor(Math.random() * 100000) });
      setJob(r.job_id);
    } catch (e) {
      setError(errorText(e));
      setStarted(false);
    }
  };
  return (
    <Card className="mb-6" title={<span className="flex items-center gap-2"><Swords className="size-4 text-crit-ink" aria-hidden />Red Team: design an emergency</span>}
      subtitle="The Red Team tries several combined emergencies on the network, keeps the one that does the most harm, then the exercise starts on it"
      actions={!job && <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>}>
      {!started || error ? (
        <div className="flex flex-col gap-3">
          <p className="max-w-2xl text-[13px] text-ink-2">Each attempt combines disruptions such as a heatwave, a depot outage, staff shortages and road closures, within fixed limits on how severe they can be. This takes about a minute.</p>
          {error && <ErrorState message={error} />}
          <div><Button variant="primary" icon={<Swords className="size-4" />} onClick={start}>Create an emergency</Button></div>
        </div>
      ) : (
        <div><Progress value={live?.progress || 0.03} label="Red Team search" /><p className="mt-1.5 text-[13px] text-ink-3">{live?.stage || "Starting"}</p></div>
      )}
    </Card>
  );
}

"use client";

/* Mission: one emergency, told in five full-screen steps.
   1 choose what hits the city · 2 watch it hit · 3 Red Team findings · 4 Blue Team fixes · 5 before and after.
   Every number comes from the recorded runs; the story only decides the order they are shown in. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Ambulance, ArrowLeft, ArrowRight, BedDouble, Pencil, Check, FastForward, FileText, GitFork, type LucideIcon, Package, RotateCcw, Scale, ShieldCheck, Swords, UserX } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { CountUp, Ring } from "@/components/animated";
import { DEFAULT_FILTERS } from "@/components/network-graph";
import { DualReplay } from "@/components/simulator";
import { TwinMap } from "@/components/twin-map";
import { Button, cx, ErrorState, inputCls, Progress } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { metric } from "@/lib/format";
import { useApi, useJobStream } from "@/lib/hooks";
import { clock as fmtClock } from "@/lib/playback";
import { useToast } from "@/lib/toast";
import { useTwin } from "@/lib/twin-context";
import type { Exercise, Fix, Metrics, NetworkView, Problem, Scenario, SeriesRow, Template } from "@/lib/types";
import { useBusyAmbulances, useClock, useNewClock, usePlaybackData, usePlaybackView } from "@/lib/use-playback";

const STEPS = ["Choose", "The night", "Red Team", "Blue Team", "Results"];

const SEVERITY: Record<Problem["severity"], { label: string; bar: string; ink: string }> = {
  critical: { label: "Critical", bar: "bg-crit", ink: "text-crit-ink" },
  serious: { label: "Serious", bar: "bg-serious", ink: "text-serious" },
  warning: { label: "Warning", bar: "bg-warn", ink: "text-warn-ink" },
};
const OUTCOME: Record<NonNullable<Problem["outcome"]>, { label: string; ink: string }> = {
  solved: { label: "Solved", ink: "text-ok-ink" },
  reduced: { label: "Reduced", ink: "text-accent" },
  unchanged: { label: "Unchanged", ink: "text-ink-2" },
  worse: { label: "Worse", ink: "text-crit-ink" },
  external: { label: "Caused by the emergency", ink: "text-ink-3" },
};
type Dir = "better" | "worse" | "same";
const DIR: Record<Dir, { label: string; ink: string }> = {
  better: { label: "Better", ink: "text-ok-ink" }, worse: { label: "Worse", ink: "text-crit-ink" }, same: { label: "No change", ink: "text-ink-2" },
};

function measure(p: Problem, v: number | undefined) {
  if (v === undefined || v === null) return "–";
  if (p.kind === "zone_unmet_share") return `${(v * 100).toFixed(1)}%`;
  if (p.kind === "zone_no_ambulance") return `${v} calls`;
  if (p.kind === "cascade_depth") return `${v} steps`;
  return `${v} h`;
}

// ----------------------------------------------------------------- the six fronts
/* An emergency does not only fill beds. Each front below is read straight from the recorded
   run's metrics and hourly series; lower is better on every one. */
type Side = { m: Metrics; rows: SeriesRow[] };
type Front = { key: string; name: string; icon: LucideIcon; caption: string; value: (s: Side) => number; show: (v: number) => string; detail: (s: Side) => string; same?: number };
const reason = (m: Metrics, k: string) => ((m.unmet_by_reason as Record<string, number> | undefined) || {})[k] || 0;
const maxOf = (rows: SeriesRow[], f: (r: SeriesRow) => number) => rows.reduce((a, r) => Math.max(a, f(r)), 0);
const nHospitals = (rows: SeriesRow[]) => Object.keys(rows[0]?.hospital_occ || {}).length || 8;
const FRONTS: Front[] = [
  { key: "patients", name: "Patients", icon: UserX, caption: "not treated in time",
    value: ({ m }) => m.unmet_demand, show: (v) => v.toLocaleString("en-GB"),
    detail: ({ m }) => `${reason(m, "no_capacity").toLocaleString("en-GB")} found no bed · ${reason(m, "no_ambulance").toLocaleString("en-GB")} got no ambulance` },
  { key: "hospitals", name: "Hospitals", icon: BedDouble, caption: "hospital-hours above safe occupancy",
    value: ({ m }) => m.overload_hours, show: (v) => `${v} h`,
    detail: ({ rows }) => { const n = maxOf(rows, (r) => r.overloaded); return n ? `Up to ${n} of ${nHospitals(rows)} hospitals over 90% at once` : "No hospital went over 90%"; } },
  { key: "ambulances", name: "Ambulances", icon: Ambulance, caption: "hours with every ambulance busy",
    value: ({ rows }) => rows.filter((r) => r.fleet && r.busy_ambulances >= r.fleet).length, show: (v) => `${v} h`,
    detail: ({ m }) => `Up to ${m.peak_waiting ?? "–"} patients waiting · average wait ${metric("avg_wait_hours", m.avg_wait_hours)}` },
  { key: "supplies", name: "Supplies", icon: Package, caption: "hospital-hours short of supplies",
    value: ({ m }) => m.shortage_hours, show: (v) => `${v} h`,
    detail: ({ rows }) => { const n = maxOf(rows, (r) => r.short); return n ? `Up to ${n} hospital${n === 1 ? "" : "s"} short at once` : "No hospital ran short"; } },
  { key: "fairness", name: "Fairness", icon: Scale, caption: "points between best- and worst-served district", same: 0.5,
    value: ({ m }) => Math.round(m.access_disparity * 1000) / 10, show: (v) => `${v.toFixed(1)} pts`,
    detail: ({ m }) => `Most vulnerable districts ${(m.vulnerable_gap * 100).toFixed(1)} pts worse than the rest` },
  { key: "knockon", name: "Knock-on failures", icon: GitFork, caption: "steps in the longest chain of failures",
    value: ({ m }) => m.cascade_max_depth, show: (v) => `${v}`,
    detail: ({ m }) => `${m.redirects.toLocaleString("en-GB")} patients turned away and sent elsewhere` },
];
const sideOf = (ex: Exercise, which: "attack" | "defended"): Side | null => {
  const m = ex[which]?.metrics, rows = ex[`${which}_series`]?.rows;
  return m && rows ? { m, rows } : null;
};

function FrontTile({ f, s, i }: { f: Front; s: Side; i: number }) {
  const v = f.value(s);
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 + i * 0.07, duration: 0.4 }}
      className="rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-center gap-2 text-[13px] text-ink-2"><f.icon className="size-4 text-ink-3" aria-hidden />{f.name}</div>
      <div className={cx("display num mt-2 text-[38px]", v > 0 ? "text-warn-ink" : "text-ink-3")}>{f.show(v)}</div>
      <div className="text-[12.5px] text-ink-2">{f.caption}</div>
      <div className="mt-2 text-[12px] leading-snug text-ink-3">{f.detail(s)}</div>
    </motion.div>
  );
}

// ----------------------------------------------------------------- shell of the story
export default function Mission() {
  const params = useSearchParams();
  const id = params.get("exercise");
  return id ? <Running key={id} id={id} /> : <Choose />;
}

function Stage({ step, children, back }: { step: number; children: ReactNode; back?: () => void }) {
  return (
    <div className="relative flex min-h-[calc(100dvh-3.5rem)] flex-col">
      <div className="relative z-20 flex items-center gap-4 px-6 pt-5 lg:px-10">
        {back ? <button onClick={back} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft className="size-4" />Back</button> : <span className="w-12" />}
        <ol className="mx-auto flex items-center gap-2" aria-label="Mission steps">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-2" aria-current={i === step ? "step" : undefined}>
              <span className={cx("flex h-7 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors",
                i === step ? "bg-ink text-bg" : i < step ? "text-ink-2" : "text-ink-3")}>
                {i < step ? <Check className="size-3.5" aria-label="done" /> : <span className="num">{i + 1}</span>}
                <span className={i === step ? "" : "max-md:hidden"}>{s}</span>
              </span>
              {i < STEPS.length - 1 && <span className={cx("h-px w-6 max-md:w-3", i < step ? "bg-ink-3" : "bg-line-strong")} />}
            </li>
          ))}
        </ol>
        <span className="w-12" />
      </div>
      {children}
    </div>
  );
}

function Headline({ children, className }: { children: ReactNode; className?: string }) {
  return <h1 className={cx("display text-[76px] text-ink max-lg:text-[56px] max-md:text-[42px]", className)}>{children}</h1>;
}

// ----------------------------------------------------------------- 1. choose
type Chances = {
  forecast: { available: boolean; runs?: number; source?: string; items: Record<string, { chance: number; hits: number; runs: number; rule: string }> };
  estimates: Record<string, { percent: number; period: "month" | "year" | "decade"; note?: string }>;
};
const WEATHER_DRILLS = new Set(["heatwave", "transport"]);
const PERIOD_WORD = { month: "a month", year: "a year", decade: "in 10 years" } as const;

/** How likely a drill is: a live forecast chance for weather-driven drills, otherwise the user's own estimate. */
function ChanceRow({ tkey, data, onSaved }: { tkey: string; data?: Chances; onSaved: () => void }) {
  const [edit, setEdit] = useState(false);
  const [pct, setPct] = useState("");
  const [period, setPeriod] = useState<"month" | "year" | "decade">("year");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const row = "flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-6 py-3 text-[13px]";
  if (!data) return <div className={row}><span className="h-3 w-40 animate-pulse rounded bg-surface-2" /></div>;

  if (WEATHER_DRILLS.has(tkey)) {
    const f = data.forecast.items[tkey];
    if (!data.forecast.available || !f) return <div className={cx(row, "text-ink-3")}>Forecast chance unavailable right now</div>;
    const p = Math.round(f.chance * 100);
    return (
      <div className={row} title={`${f.rule}. ${data.forecast.source}.`}>
        <span className="text-ink-2">Chance in the next 3 days</span>
        <span className={cx("num font-semibold", p >= 50 ? "text-crit-ink" : p >= 20 ? "text-warn-ink" : "text-ink")}>{p}%</span>
        <span className="text-ink-3">· {f.hits} of {f.runs} forecasts</span>
      </div>
    );
  }

  const e = data.estimates[tkey];
  const save = async () => {
    const n = Number(pct);
    if (pct.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) { setErr("Enter a number from 0 to 100."); return; }
    setSaving(true); setErr(null);
    try { await api.put(`/api/scenario-chances/${tkey}/estimate`, { percent: n, period }); setEdit(false); onSaved(); }
    catch (x) { setErr(errorText(x)); }
    finally { setSaving(false); }
  };
  if (edit) {
    return (
      <div className={row}>
        <label className="sr-only" htmlFor={`est-${tkey}`}>Your estimate in percent</label>
        <input id={`est-${tkey}`} type="number" min={0} max={100} step="any" value={pct} onChange={(x) => setPct(x.target.value)} autoFocus
          className="h-8 w-20 rounded-md border border-line-strong bg-surface-2 px-2 text-[13px] text-ink" placeholder="5" />
        <span className="text-ink-2">%</span>
        <select aria-label="Over what period" value={period} onChange={(x) => setPeriod(x.target.value as typeof period)}
          className="h-8 rounded-md border border-line-strong bg-surface-2 px-2 text-[13px] text-ink">
          <option value="month">a month</option><option value="year">a year</option><option value="decade">in 10 years</option>
        </select>
        <button onClick={save} disabled={saving} className="h-8 rounded-md bg-accent px-3 font-semibold text-[var(--accent-ink)] disabled:opacity-60">{saving ? "Saving…" : "Save"}</button>
        <button onClick={() => { setEdit(false); setErr(null); }} className="h-8 rounded-md px-2 text-ink-3 hover:text-ink">Cancel</button>
        {err && <span role="alert" className="w-full text-[12.5px] text-crit-ink">{err}</span>}
      </div>
    );
  }
  return (
    <div className={row}>
      {e ? <>
        <span className="text-ink-2">Your estimate</span>
        <span className="num font-semibold text-ink">{e.percent}% {PERIOD_WORD[e.period]}</span>
      </> : <span className="text-ink-3">No live data for this one</span>}
      <button onClick={() => { setPct(e ? String(e.percent) : ""); setPeriod(e?.period || "year"); setEdit(true); }}
        className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-accent hover:bg-surface-2">
        <Pencil className="size-3.5" aria-hidden />{e ? "Edit" : "Add your estimate"}
      </button>
    </div>
  );
}

/** Which drill template a scenario came from: by name ("Heatwave drill"), else by a single-kind category.
    Combined emergencies (Red Team designs, custom compounds) have no template, so no chance. */
function templateKeyFor(sc: Scenario | undefined, name: string, templates: Template[]) {
  const n = name.replace(/ drill$/, "").trim().toLowerCase();
  const byName = templates.find((t) => t.name.toLowerCase() === n);
  if (byName) return byName.key;
  if (!sc || sc.category === "compound") return null;
  const same = templates.filter((t) => t.category === sc.category);
  return same.length === 1 ? same[0].key : null;
}

/** On Results: how likely the night that was just tested is. */
function ResultChance({ ex }: { ex: Exercise }) {
  const meta = useApi<{ templates: Template[] }>("/api/scenarios/templates");
  const chances = useApi<Chances>("/api/scenario-chances");
  if (!meta.data) return null;
  const key = templateKeyFor(ex.scenario, ex.scenario_name, meta.data.templates);
  return (
    <section aria-label="How likely is this emergency" className="mt-8 max-w-[560px] overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="px-6 pt-4 text-[15px] font-medium text-ink">How likely is this emergency?</div>
      {key ? <ChanceRow tkey={key} data={chances.data} onSaved={chances.reload} />
        : <div className="px-6 pt-1 pb-4 text-[13px] text-ink-3">This is a combined emergency built for the drill, so there is no forecast or estimate for it.</div>}
    </section>
  );
}

function Choose() {
  const router = useRouter();
  const { toast } = useToast();
  const meta = useApi<{ templates: Template[] }>("/api/scenarios/templates");
  const mine = useApi<Scenario[]>("/api/scenarios");
  const net = useApi<NetworkView>("/api/network?view=initial");
  const chances = useApi<Chances>("/api/scenario-chances");
  const [busy, setBusy] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [rtJob, setRtJob] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async (scenarioId: string) => {
    const r = await api.post<{ id: string }>("/api/exercises", { scenario_id: scenarioId });
    router.replace(`/mission?exercise=${r.id}`);
  };
  const fromTemplate = async (t: Template) => {
    setBusy(t.key);
    setError(null);
    try {
      const sc = await api.post<Scenario>("/api/scenarios", { name: `${t.name} drill`, description: t.description, category: t.category, disruption_events: t.disruption_events, simulation_duration: 72 });
      if (!sc.validation?.valid) throw new Error(sc.validation?.errors[0] || "This emergency could not be set up.");
      await start(sc.id);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  const fromOwn = async () => {
    setBusy("own");
    try { await start(own); } catch (e) { setError(errorText(e)); setBusy(null); }
  };
  const redTeam = async () => {
    setBusy("red");
    setError(null);
    try {
      const r = await api.post<{ job_id: string }>("/api/exercises/red-team", { random_seed: Math.floor(Math.random() * 100000) });
      setRtJob(r.job_id);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  const rt = useJobStream<{ progress?: number; stage?: string }>(rtJob ? `/api/jobs/${rtJob}/stream` : null, async () => {
    if (!rtJob) return;
    try {
      const j = await api.get<{ status: string; scenario_id?: string }>(`/api/jobs/${rtJob}`);
      if (j.status !== "completed" || !j.scenario_id) throw new Error("The Red Team could not design an emergency. Try again.");
      await start(j.scenario_id);
    } catch (e) {
      toast({ tone: "error", title: "Red Team search failed", body: errorText(e) });
      setError(errorText(e));
      setBusy(null);
    }
    setRtJob(null);
  });

  const templates = (meta.data?.templates || []).filter((t) => t.disruption_events.length > 0);
  const ready = (mine.data || []).filter((s) => s.validation?.valid);

  return (
    <Stage step={0}>
      <div className="pointer-events-none absolute inset-0 opacity-50">
        {net.data && <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact pitch={50} className="absolute! inset-0 h-full w-full" />}
        <div className="absolute inset-0 bg-[rgb(13_21_36/0.72)]" />
      </div>
      <div className="relative z-10 mx-auto w-full max-w-[1200px] flex-1 px-6 pt-16 pb-16 lg:px-10">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.2, 0, 0, 1] }}>
          <Headline className="max-w-[900px]">What hits Bengaluru tonight?</Headline>
          <p className="mt-5 max-w-[620px] text-[17px] leading-relaxed text-ink-2">
            Pick an emergency. The city lives through it first. Then the Red Team finds what went wrong, and the Blue Team tries to fix it.
          </p>
        </motion.div>

        {error && <div className="mt-6 max-w-2xl"><ErrorState message={error} /></div>}

        <motion.div className="mt-12 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3"
          initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.06, delayChildren: 0.25 } } }}>
          <motion.button variants={{ h: { opacity: 0, y: 12 }, s: { opacity: 1, y: 0 } }} onClick={redTeam} disabled={!!busy}
            className="group relative flex min-h-[188px] flex-col justify-between overflow-hidden rounded-3xl border border-[color-mix(in_oklab,var(--crit)_45%,var(--line))] bg-[color-mix(in_oklab,var(--crit)_12%,var(--surface))] p-6 text-left transition-colors hover:border-crit disabled:opacity-60 md:col-span-2 lg:col-span-1 lg:row-span-2">
            <Swords className="size-8 text-crit-ink" aria-hidden />
            <div>
              <div className="display text-[40px] text-ink">Let the Red Team design the worst night</div>
              <p className="mt-3 text-[14px] text-ink-2">It tries several combined emergencies on the city and keeps the one that does the most harm.</p>
              {busy === "red" && <div className="mt-4"><Progress value={rt?.progress || 0.04} label="Red Team search" /><p className="mt-1.5 text-[12.5px] text-ink-2">{rt?.stage || "Starting the search"}</p></div>}
            </div>
          </motion.button>
          {templates.map((t) => (
            <motion.div key={t.key} variants={{ h: { opacity: 0, y: 12 }, s: { opacity: 1, y: 0 } }}
              className="flex flex-col overflow-hidden rounded-3xl border border-line bg-[rgb(19_30_49/0.86)] backdrop-blur transition-colors hover:border-line-strong">
            <button onClick={() => fromTemplate(t)} disabled={!!busy}
              className="group flex min-h-[188px] flex-1 flex-col justify-between p-6 text-left transition-colors hover:bg-surface-2 disabled:opacity-60">
              <div className="flex items-start justify-between gap-3">
                <div className="display text-[30px] text-ink">{t.name}</div>
                <ArrowRight className="mt-1 size-5 shrink-0 text-ink-3 transition-transform group-hover:translate-x-1 group-hover:text-ink" aria-hidden />
              </div>
              <div>
                <p className="line-clamp-3 text-[13.5px] text-ink-2">{t.description}</p>
                <p className="mt-3 text-[12.5px] text-ink-3">{busy === t.key ? "Starting…" : `${t.disruption_events.length} disruption${t.disruption_events.length === 1 ? "" : "s"}`}</p>
              </div>
            </button>
            <ChanceRow tkey={t.key} data={chances.data} onSaved={chances.reload} />
            </motion.div>
          ))}
        </motion.div>

        {ready.length > 0 && (
          <div className="mt-8 flex max-w-2xl flex-wrap items-end gap-3">
            <label className="flex min-w-64 flex-1 flex-col gap-1.5 text-[13px] text-ink-2">
              Or use one of your scenarios
              <select className={inputCls} value={own} onChange={(e) => setOwn(e.target.value)}>
                <option value="">Choose a scenario…</option>
                {ready.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <Button variant="primary" disabled={!own || !!busy} pending={busy === "own"} onClick={fromOwn} icon={<ArrowRight className="size-4" />}>Start the drill</Button>
          </div>
        )}
        <p className="mt-6 text-[14px] text-ink-2">
          Want something different? <Link href="/scenarios" className="text-accent hover:underline">Build your own emergency, or let the Red Team design one</Link>.
        </p>
      </div>
    </Stage>
  );
}

// ----------------------------------------------------------------- 2–5 once the exercise exists
function Running({ id }: { id: string }) {
  const router = useRouter();
  const { reloadOverview } = useTwin();
  const res = useApi<Exercise>(`/api/exercises/${id}`, 1500);
  const ex = res.data && res.data.id === id ? res.data : null;
  const [view, setView] = useState<number | null>(null);

  const settled = !!ex && ex.status !== "running";
  useEffect(() => { if (settled) reloadOverview(); }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps

  if (res.error && !ex) return <Stage step={1}><div className="mx-auto mt-24 w-full max-w-xl px-6"><ErrorState message={res.error} onRetry={res.reload} /></div></Stage>;
  if (!ex) return <Stage step={1}><Waiting title="Loading the drill" /></Stage>;

  const tested = !!ex.defended_simulation_id && ex.status === "completed";
  const testing = ex.status === "running" && !!ex.chosen_fixes;
  // The furthest step the data allows; the person can step back through earlier ones.
  const furthest = tested ? 4 : testing ? 3 : ex.attack_simulation_id && ex.status !== "running" ? 3 : 1;
  const step = Math.min(view ?? (tested ? 4 : testing ? 3 : 1), furthest);
  const go = (s: number) => { setView(s); window.scrollTo({ top: 0 }); };
  const back = step > 1 ? () => go(step - 1) : () => router.push("/mission");

  if (ex.status === "failed") {
    return (
      <Stage step={step} back={() => router.push("/mission")}>
        <div className="mx-auto mt-24 w-full max-w-2xl px-6">
          <Headline className="text-[56px]">The drill stopped.</Headline>
          <div className="mt-6"><ErrorState message={ex.error || "The run failed."} /></div>
          <div className="mt-6"><Button variant="primary" href="/mission" icon={<RotateCcw className="size-4" />}>Start a new drill</Button></div>
        </div>
      </Stage>
    );
  }

  return (
    <Stage step={step} back={back}>
      <AnimatePresence mode="wait">
        <motion.div key={step + (testing ? "t" : "")} className="flex flex-1 flex-col" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
          {step === 1 && <TheNight ex={ex} onNext={() => go(2)} />}
          {step === 2 && <RedTeam ex={ex} onNext={() => go(3)} />}
          {step === 3 && (testing ? <Waiting title="Re-running the same night with your fixes" detail={ex.steps.at(-1)?.detail} /> : <BlueTeam ex={ex} onTested={() => { setView(null); res.reload(); }} />)}
          {step === 4 && <Results ex={ex} />}
        </motion.div>
      </AnimatePresence>
    </Stage>
  );
}

function Waiting({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 pb-24">
      <Headline className="text-[56px]">{title}</Headline>
      <div className="mt-8"><Progress value={0.5} label={title} /></div>
      {detail && <p className="mt-3 text-[14px] text-ink-2">{detail}</p>}
    </div>
  );
}

// ----------------------------------------------------------------- 2. the night
function TheNight({ ex, onNext }: { ex: Exercise; onNext: () => void }) {
  const net = useApi<NetworkView>(ex.attack_simulation_id ? null : "/api/network?view=initial");
  if (!ex.attack_simulation_id || ex.status === "running") {
    return (
      <div className="relative flex flex-1 flex-col">
        <div className="pointer-events-none absolute inset-0 opacity-60">
          {net.data && <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact pitch={50} className="absolute! inset-0 h-full w-full" />}
          <div className="absolute inset-0 bg-[rgb(13_21_36/0.6)]" />
        </div>
        <div className="relative mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 pb-24">
          <p className="text-[15px] text-ink-2">{ex.scenario_name}</p>
          <Headline className="mt-3">The emergency is unfolding.</Headline>
          <div className="mt-8"><Progress value={ex.steps.some((s) => s.step === "agent_analysis") ? 0.8 : 0.35} label="Running the night" /></div>
          <p className="mt-3 text-[14px] text-ink-2">{ex.steps.at(-1)?.detail || "Starting"}</p>
        </div>
      </div>
    );
  }
  return <NightReplay ex={ex} simId={ex.attack_simulation_id} onNext={onNext} />;
}

function NightReplay({ ex, simId, onNext }: { ex: Exercise; simId: string; onNext: () => void }) {
  const reduce = useReducedMotion();
  const clock = useNewClock();
  const d = usePlaybackData(simId);
  const { view, legsBy } = usePlaybackView(clock, d.data);
  const started = useRef(false);
  useEffect(() => {
    if (!view || started.current) return;
    started.current = true;
    if (reduce) clock.seek(clock.max);
    else { clock.setSpeed(5); clock.play(); }
  }, [view, clock, reduce]);
  const hour = useClock(clock, (c) => Math.floor(c.time + 1e-6));
  const ended = useClock(clock, (c) => c.max > 0 && c.time >= c.max - 1e-6);
  const minute = useClock(clock, (c) => Math.floor(c.time * 60));
  const cumulative = useMemo(() => {
    const out: number[] = [];
    let sum = 0;
    for (const f of d.data?.pb.frames || []) { sum += Object.values(f.zones).reduce((a, z) => a + z.unmet, 0); out.push(sum); }
    return out;
  }, [d.data]);
  const busy = useBusyAmbulances(clock, d.data ? legsBy : null);
  const side = sideOf(ex, "attack");
  const soFar = cumulative[Math.min(cumulative.length - 1, hour)] ?? 0;
  const c = fmtClock(minute / 60);
  const live = view ? [
    { label: "patients not treated so far", value: soFar.toLocaleString("en-GB"), bad: soFar > 0 },
    { label: "ambulances out now", value: `${busy ?? view.summary.active_ambulances}/${view.summary.ambulances}`, bad: (busy ?? 0) >= view.summary.ambulances },
    { label: "hospitals over safe capacity", value: `${view.summary.overloaded_hospitals.length}/${view.summary.hospitals}`, bad: view.summary.overloaded_hospitals.length > 0 },
    { label: "hospitals short of supplies", value: `${view.summary.short_hospitals.length}`, bad: view.summary.short_hospitals.length > 0 },
  ] : [];

  return (
    <div className="relative flex flex-1 flex-col">
      <div className="absolute inset-0">
        {view && <TwinMap view={view} filters={DEFAULT_FILTERS} clock={clock} legsBy={legsBy} compact pitch={45} className="absolute! inset-0 h-full w-full" />}
        {d.error && <div className="p-6"><ErrorState message={d.error} /></div>}
      </div>
      <div className="pointer-events-none relative z-10 flex flex-1 flex-col justify-between p-6 lg:p-10">
        <div className={cx("pointer-events-auto rounded-3xl", ended && side ? "w-full max-w-[920px]" : "w-fit max-w-[560px]", "border border-[rgb(120_150_200/0.16)] bg-[rgb(13_21_36/0.86)] p-6 shadow-[var(--shadow-float)] backdrop-blur-md")}>
          <p className="text-[14px] text-ink-2">{ex.scenario_name}</p>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="display num text-[44px] text-ink">{c.hhmm}</span>
            <span className="num text-[13px] text-ink-3">Day {c.day} · {c.tplus}</span>
          </div>
          <AnimatePresence mode="wait">
            {!ended ? (
              <motion.dl key="live" exit={{ opacity: 0 }} className="mt-5 grid grid-cols-2 gap-x-8 gap-y-4 border-t border-line pt-5">
                {live.map((x) => (
                  <div key={x.label}>
                    <dd className={cx("display num text-[52px] max-md:text-[40px]", x.bad ? "text-crit-ink" : "text-ink")}>{x.value}</dd>
                    <dt className="mt-1 text-[13.5px] text-ink-2">{x.label}</dt>
                  </div>
                ))}
              </motion.dl>
            ) : (
              <motion.div key="end" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="mt-5 border-t border-line pt-5">
                <Headline className="text-[50px] max-md:text-[38px]">What the night did to the city</Headline>
                <p className="mt-2 text-[15px] text-ink-2">Six fronts, measured from the run. The Red Team turns these into specific problems next.</p>
                {side ? (
                  <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {FRONTS.map((f, i) => <FrontTile key={f.key} f={f} s={side} i={i} />)}
                  </div>
                ) : <p className="mt-4 text-[14px] text-ink-3">Loading the measurements…</p>}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-3">
          {!ended && <Button onClick={() => { clock.pause(); clock.seek(clock.max); }} icon={<FastForward className="size-4" />}>Skip to the end</Button>}
          <Button variant="primary" onClick={onNext} icon={<ArrowRight className="size-4" />}>See what the Red Team found</Button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- 3. red team
function RedTeam({ ex, onNext }: { ex: Exercise; onNext: () => void }) {
  const problems = ex.problems || [];
  const critical = problems.filter((p) => p.severity === "critical").length;
  const groups = [...problems.reduce((g, p) => g.set(p.area, [...(g.get(p.area) || []), p]), new Map<string, Problem[]>())];
  if (!problems.length) {
    return (
      <div className="mx-auto w-full max-w-4xl flex-1 px-6 pt-20 pb-16">
        <Headline>The network held.</Headline>
        <p className="mt-5 max-w-xl text-[17px] text-ink-2">The Red Team found nothing that went wrong in this emergency. Try a harsher one.</p>
        <div className="mt-8"><Button variant="primary" href="/mission" icon={<RotateCcw className="size-4" />}>Start a new drill</Button></div>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[1200px] flex-1 px-6 pt-14 pb-16 lg:px-10">
      <div className="flex items-center gap-3 text-crit-ink"><Swords className="size-6" aria-hidden /><span className="text-[15px]">Red Team report</span></div>
      <Headline className="mt-4">The Red Team found {problems.length} problems.</Headline>
      <p className="mt-4 text-[18px] text-ink-2">Across {groups.length} area{groups.length === 1 ? "" : "s"}: {groups.map(([a, l]) => `${a.toLowerCase()} (${l.length})`).join(", ")}. {critical > 0 ? `${critical} critical.` : "None critical."} Each one comes with the number it was measured by.</p>
      <div className="mt-12 flex flex-col gap-10">
        {groups.map(([area, list]) => (
          <section key={area}>
            <h2 className="flex items-baseline gap-3"><span className="display text-[30px]">{area}</span><span className="num text-[14px] text-ink-3">{list.length} problem{list.length === 1 ? "" : "s"}</span></h2>
            <motion.ol className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2" initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.07, delayChildren: 0.1 } } }}>
              {list.map((p) => {
                const sev = SEVERITY[p.severity];
                return (
                  <motion.li key={p.id} variants={{ h: { opacity: 0, x: -16 }, s: { opacity: 1, x: 0, transition: { duration: 0.4, ease: [0.2, 0, 0, 1] } } }}
                    className="relative flex gap-4 overflow-hidden rounded-2xl border border-line bg-surface p-5 pl-6">
                    <span className={cx("absolute inset-y-0 left-0 w-1.5", sev.bar)} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className={cx("text-[13px] font-medium", sev.ink)}>{sev.label}</span>
                        <span className="num text-[12px] text-ink-3">{p.id}</span>
                      </div>
                      <div className="mt-1.5 text-[18px] leading-snug font-semibold text-ink">{p.title}</div>
                      <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{p.evidence}</p>
                    </div>
                  </motion.li>
                );
              })}
            </motion.ol>
          </section>
        ))}
      </div>
      <div className="sticky bottom-6 mt-10 flex justify-end">
        <Button variant="primary" onClick={onNext} icon={<ShieldCheck className="size-4" />}>Bring in the Blue Team</Button>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- 4. blue team
function BlueTeam({ ex, onTested }: { ex: Exercise; onTested: () => void }) {
  const { toast } = useToast();
  const problems = ex.problems || [];
  const fixes = (ex.fixes || []).filter((f) => f.within_limits);
  const rejected = (ex.fixes || []).find((f) => !f.within_limits);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(fixes.map((f) => f.id)));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const covered = new Set(fixes.filter((f) => picked.has(f.id)).flatMap((f) => f.addresses));
  const toggle = (fid: string) => setPicked((s) => { const n = new Set(s); if (n.has(fid)) n.delete(fid); else n.add(fid); return n; });
  const test = async () => {
    setPending(true);
    setError(null);
    try {
      await api.post(`/api/exercises/${ex.id}/test-fixes`, { fix_ids: [...picked] });
      toast({ tone: "info", title: `Testing ${picked.size} fix${picked.size === 1 ? "" : "es"}` });
      onTested();
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  };
  return (
    <div className="mx-auto w-full max-w-[1200px] flex-1 px-6 pt-14 pb-16 lg:px-10">
      <div className="flex items-center gap-3 text-accent"><ShieldCheck className="size-6" aria-hidden /><span className="text-[15px]">Blue Team plan</span></div>
      <Headline className="mt-4">The Blue Team has {fixes.length} fixes.</Headline>
      <p className="mt-4 max-w-2xl text-[18px] text-ink-2">Choose the ones to test. Each stays inside fixed safety limits, and the same night runs again with only your choices.</p>
      {error && <div className="mt-6 max-w-2xl"><ErrorState message={error} /></div>}
      <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <motion.ul className="flex flex-col gap-3" initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.07, delayChildren: 0.15 } } }}>
          {fixes.map((f) => <FixCard key={f.id} f={f} on={picked.has(f.id)} onToggle={() => toggle(f.id)} />)}
          {rejected && <li className="px-1 text-[13px] text-ink-3">Not offered because they broke the safety limits: {rejected.detail}</li>}
        </motion.ul>
        <aside className="h-fit rounded-3xl border border-line bg-surface p-6 lg:sticky lg:top-20">
          <div className="flex items-center gap-4">
            <Ring value={problems.length ? covered.size / problems.length : 0} size={96} stroke={8}>
              <span className="display num text-[30px]">{covered.size}</span>
            </Ring>
            <p className="text-[14px] text-ink-2">of {problems.length} problems targeted by your choice</p>
          </div>
          {problems.some((p) => !covered.has(p.id)) && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-[12.5px] text-ink-3">Not targeted</p>
              <ul className="mt-2 space-y-1.5 text-[13px] text-ink-2">
                {problems.filter((p) => !covered.has(p.id)).slice(0, 6).map((p) => <li key={p.id} className="flex gap-2"><span className="num text-ink-3">{p.id}</span><span className="truncate">{p.title}</span></li>)}
              </ul>
            </div>
          )}
          <div className="mt-6">
            <button onClick={test} disabled={picked.size === 0 || pending}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent text-[15px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_84%,white)] disabled:opacity-50">
              {pending ? "Starting…" : <>Test {picked.size} fix{picked.size === 1 ? "" : "es"} <ArrowRight className="size-4" /></>}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}

function FixCard({ f, on, onToggle }: { f: Fix; on: boolean; onToggle: () => void }) {
  return (
    <motion.li variants={{ h: { opacity: 0, y: 10 }, s: { opacity: 1, y: 0 } }}>
      <button type="button" role="checkbox" aria-checked={on} onClick={onToggle}
        className={cx("flex w-full items-start gap-4 rounded-2xl border p-5 text-left transition-colors",
          on ? "border-[color-mix(in_oklab,var(--accent)_60%,var(--line))] bg-[color-mix(in_oklab,var(--accent)_9%,var(--surface))]" : "border-line bg-surface hover:bg-surface-2")}>
        <span className={cx("mt-1 flex size-5 shrink-0 items-center justify-center rounded-md border", on ? "border-accent bg-accent text-[var(--accent-ink)]" : "border-line-strong")} aria-hidden>
          {on && <Check className="size-3.5" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-[13px] text-ink-3">{f.area}</span>
          <span className="mt-1 block text-[18px] leading-snug font-semibold text-ink">{f.title}</span>
          <span className="mt-2 block text-[14px] leading-relaxed text-ink-2">{f.detail}</span>
          <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
            <span>Limit: {f.limit}</span>
            {f.addresses.length > 0 && <span>Targets <span className="num text-ink-2">{f.addresses.join(", ")}</span></span>}
          </span>
        </span>
      </button>
    </motion.li>
  );
}

// ----------------------------------------------------------------- 5. results
function Results({ ex }: { ex: Exercise }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problems = ex.problems || [];
  const before = sideOf(ex, "attack"), after = sideOf(ex, "defended");
  const rows = before && after ? FRONTS.map((f) => {
    const b = f.value(before), a = f.value(after), tol = f.same ?? 0;
    const dir: Dir = a < b - tol ? "better" : a > b + tol ? "worse" : "same";
    return { f, b, a, dir };
  }) : [];
  const better = rows.filter((r) => r.dir === "better").length, worse = rows.filter((r) => r.dir === "worse").length;
  const verdict = !rows.length ? "Results" : `Better on ${better} of ${rows.length} fronts${worse ? `, worse on ${worse}` : ""}.`;
  const counts = problems.reduce<Record<string, number>>((m, p) => (p.outcome ? { ...m, [p.outcome]: (m[p.outcome] || 0) + 1 } : m), {});
  const report = async () => {
    setPending(true);
    try {
      const r = await api.post<{ id: string }>("/api/reports", { source_kind: "exercise", source_id: ex.id });
      router.push(`/reports/${r.id}`);
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  };
  return (
    <div className="mx-auto w-full max-w-[1200px] flex-1 px-6 pt-14 pb-16 lg:px-10">
      <p className="text-[15px] text-ink-2">Same night, same random events, {ex.chosen_fixes?.length || 0} Blue Team fix{ex.chosen_fixes?.length === 1 ? "" : "es"}</p>
      <Headline className="mt-4">{verdict}</Headline>
      <ResultChance ex={ex} />
      {before && after && (
        <div className="mt-10 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map(({ f, b, a, dir }, i) => (
            <motion.div key={f.key} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.07, duration: 0.4 }}
              className="rounded-2xl border border-line bg-surface p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[14px] text-ink-2"><f.icon className="size-4 text-ink-3" aria-hidden />{f.name}</span>
                <span className={cx("text-[12.5px] font-medium", DIR[dir].ink)}>{DIR[dir].label}</span>
              </div>
              <div className="mt-3 flex items-baseline gap-3">
                <span className="display num text-[28px] text-ink-3 line-through decoration-2">{f.show(b)}</span>
                <ArrowRight className="size-5 self-center text-ink-3" aria-hidden />
                <span className={cx("display num text-[44px]", DIR[dir].ink)}>{f.show(a)}</span>
              </div>
              <div className="text-[12.5px] text-ink-2">{f.caption}</div>
              <div className="mt-2 text-[12px] leading-snug text-ink-3">{f.detail(after)}</div>
            </motion.div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[12.5px] text-ink-3">{ex.comparison_note}</p>

      <h2 className="display mt-14 text-[30px]">The Red Team&apos;s {problems.length} problems</h2>
      <dl className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(["solved", "reduced", "unchanged", "worse"] as const).map((k) => (
          <div key={k} className="rounded-2xl border border-line bg-surface p-5">
            <dt className="text-[13px] text-ink-3">Problems {OUTCOME[k].label.toLowerCase()}</dt>
            <dd className={cx("display num mt-2 text-[56px]", counts[k] ? OUTCOME[k].ink : "text-ink-3")}><CountUp value={counts[k] || 0} /></dd>
          </div>
        ))}
      </dl>

      <div className="mt-8">
        <section>
          <h3 className="text-[15px] font-medium text-ink-2">Every problem, measured again</h3>
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {problems.map((p) => (
              <li key={p.id} className="flex items-center gap-4 py-3 text-[14px]">
                <span className="num w-8 shrink-0 text-ink-3">{p.id}</span>
                <span className="min-w-0 flex-1 truncate text-ink" title={p.title}>{p.title}</span>
                <span className="num shrink-0 text-ink-2">{measure(p, p.before)} → {measure(p, p.after)}</span>
                {p.outcome && <span className={cx("w-24 shrink-0 text-right text-[13px] font-medium", OUTCOME[p.outcome].ink)}>{p.outcome === "external" ? "Emergency" : OUTCOME[p.outcome].label}</span>}
              </li>
            ))}
          </ul>
        </section>

      </div>

      {ex.attack_simulation_id && ex.defended_simulation_id && (
        <section className="mt-14">
          <h2 className="display text-[30px]">Both nights, side by side</h2>
          <div className="mt-5"><DualReplay left={{ simId: ex.attack_simulation_id, title: "Without fixes" }} right={{ simId: ex.defended_simulation_id, title: "With Blue Team fixes" }} /></div>
        </section>
      )}

      {error && <div className="mt-6"><ErrorState message={error} /></div>}
      <div className="mt-12 flex flex-wrap gap-3">
        <Button variant="primary" href="/mission" icon={<RotateCcw className="size-4" />}>Start another drill</Button>
        <Button onClick={report} pending={pending} icon={<FileText className="size-4" />}>Create report</Button>
      </div>
    </div>
  );
}

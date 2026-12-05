"use client";

import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { PlanLink, ThreatDetail, ThreatRow } from "@/components/intel";
import { DEFAULT_FILTERS } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Button, cx, Drawer, Empty, ErrorState, Field, inputCls, Loading, PageHeader, Segmented } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { age, CATEGORY, minutesSince, Environment, Sources, Threat, threatFeatures, WeatherSummary } from "@/lib/intel";
import { useToast } from "@/lib/toast";
import type { NetworkView } from "@/lib/types";
import { Advanced } from "@/lib/view-mode";

type Cat = "all" | Threat["category"];

export default function Monitoring() {
  const [scope, setScope] = useState<"region" | "all">("region");
  const [cat, setCat] = useState<Cat>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const threats = useApi<{ threats: Threat[] }>(`/api/intelligence/threats?scope=${scope}`, 60_000);
  const env = useApi<Environment>("/api/intelligence/environment", 120_000);
  const src = useApi<Sources>("/api/intelligence/sources", 60_000);
  const net = useApi<NetworkView>("/api/network?view=initial");
  const toast = useToast();

  const list = useMemo(() => (threats.data?.threats || []).filter((t) => cat === "all" || t.category === cat), [threats.data, cat]);
  const sel = list.find((t) => t.id === open) || threats.data?.threats.find((t) => t.id === open) || null;
  const hazards = useMemo(() => (net.data ? threatFeatures(list.filter((t) => t.exposure.in_region || t.nature === "simulated"), net.data) : null), [list, net.data]);
  const minutes = minutesSince(src.data?.last_refresh);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await api.post("/api/intelligence/refresh");
      await Promise.all([threats.reload(), env.reload(), src.reload()]);
    } catch (e) {
      toast.toast({ tone: "error", title: "Could not refresh", body: errorText(e) });
    } finally {
      setRefreshing(false);
    }
  };
  const remove = async (id: string) => {
    await api.del(`/api/intelligence/simulated-threats/${encodeURIComponent(id)}`).catch(() => {});
    setOpen(null);
    threats.reload();
  };

  const counts = (threats.data?.threats || []).reduce<Record<string, number>>((m, t) => ({ ...m, [t.category]: (m[t.category] || 0) + 1 }), {});

  return (
    <>
      <PageHeader title="Emergency Monitoring"
        description="Weather, disasters and disruptions that could affect hospitals, ambulances and supplies in the network."
        meta={<span className="text-[13px] text-ink-3">Checked {age(minutes)}{src.data?.refresh_minutes ? `, rechecked every ${src.data.refresh_minutes} min` : ""}</span>}
        actions={<>
          <Button onClick={() => setAdding(true)} icon={<Plus className="size-4" />}>Add a simulated disruption</Button>
          <Button onClick={refresh} pending={refreshing} icon={<RefreshCw className="size-4" />}>Check now</Button>
        </>} />

      <Conditions env={env.data} />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Segmented label="Show" value={cat} onChange={(v) => setCat(v as Cat)} options={[
          { value: "all", label: `All (${threats.data?.threats.length ?? 0})` },
          ...(Object.keys(CATEGORY) as Threat["category"][]).map((k) => ({ value: k, label: `${CATEGORY[k]}${counts[k] ? ` (${counts[k]})` : ""}` })),
        ]} />
        <span className="ml-auto" />
        <Segmented label="Area" value={scope} onChange={setScope} options={[{ value: "region", label: "Network and nearby" }, { value: "all", label: "Wider region" }]} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section aria-label="Threats" className="flex flex-col gap-3">
          {threats.error && !threats.data ? <ErrorState message={threats.error} onRetry={threats.reload} />
            : !threats.data ? <Loading label="Checking live sources" />
            : list.length === 0 ? (
              <Empty title="Nothing is threatening the network right now">
                TWINCARE is watching the weather forecast, air quality, river levels, earthquakes, global disaster alerts and NASA natural-event reports.
                You can still test a what-if with a simulated disruption.
              </Empty>
            ) : list.map((t) => (
              <ThreatRow key={t.id} t={t} active={t.id === open} onOpen={() => setOpen(t.id)}
                action={t.risk.level !== "none" ? <PlanLink id={t.id}>Plan</PlanLink> : undefined} />
            ))}
        </section>
        <section aria-label="Map" className="relative h-[640px] overflow-hidden rounded-2xl border border-line bg-[var(--map-bg)] xl:sticky xl:top-20">
          {net.data && <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact hazards={hazards} className="absolute! inset-0 h-full w-full" />}
          <div className="absolute bottom-3 left-3 rounded-xl border border-line bg-[rgb(13_21_36/0.86)] px-3 py-2 text-[12px] text-ink-2 backdrop-blur">
            <div className="flex items-center gap-2"><span className="size-3 rounded-sm border-2 border-warn bg-warn/20" />Affected area</div>
            <div className="mt-1 flex items-center gap-2"><span className="size-3 rounded-sm border-2 border-dashed border-warn" />Estimated reach (no mapped boundary)</div>
          </div>
        </section>
      </div>

      <Drawer open={!!sel} onClose={() => setOpen(null)} title={sel?.title || ""}>
        {sel && <ThreatDetail t={sel} footer={
          <div className="flex flex-wrap gap-3">
            {sel.risk.level !== "none" && <PlanLink id={sel.id} />}
            {sel.nature === "simulated" && <Button onClick={() => remove(sel.id)} icon={<Trash2 className="size-4" />}>Remove this simulated disruption</Button>}
          </div>} />}
      </Drawer>
      <Drawer open={adding} onClose={() => setAdding(false)} title="Add a simulated disruption">
        {adding && net.data && <SimulatedForm view={net.data} onDone={(id) => { setAdding(false); threats.reload(); setOpen(id); }} />}
      </Drawer>
    </>
  );
}

function Conditions({ env }: { env?: Environment }) {
  const w = env?.weather?.data as WeatherSummary | undefined;
  const aq = env?.air_quality?.data as { current_pm2_5?: number | null } | undefined;
  if (!w) return null;
  const c = w.current;
  const h24 = w.horizons["24"];
  const cell = (label: string, value: string, hint?: string) => (
    <div className="px-5 py-4">
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd className="display num mt-1 text-[30px] text-ink">{value}</dd>
      {hint && <dd className="text-[12px] text-ink-3">{hint}</dd>}
    </div>
  );
  return (
    <section aria-label="Weather now" className="overflow-hidden rounded-2xl border border-line bg-surface">
      <dl className="grid grid-cols-2 divide-line sm:grid-cols-3 lg:grid-cols-6 lg:divide-x">
        {cell("Temperature now", c.temp != null ? `${Math.round(c.temp)}°C` : "–", c.feels != null ? `feels like ${Math.round(c.feels)}°C` : undefined)}
        {cell("Humidity", c.rh != null ? `${Math.round(c.rh)}%` : "–")}
        {cell("Wind", c.wind != null ? `${Math.round(c.wind)} km/h` : "–", c.gust != null ? `gusts ${Math.round(c.gust)} km/h` : "gusts not available")}
        {cell("Rain, next 24 h", h24?.rain_mm != null ? `${h24.rain_mm} mm` : "–")}
        {cell("Hottest, next 72 h", w.horizons["72"]?.max_temp != null ? `${Math.round(w.horizons["72"].max_temp!)}°C` : "–")}
        {cell("Air (PM2.5)", aq?.current_pm2_5 != null ? `${Math.round(aq.current_pm2_5)}` : "–", "µg/m³; India's 24-h limit is 60")}
      </dl>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-line px-5 py-2.5 text-[12.5px] text-ink-3">
        {w.daily.slice(0, 4).map((d) => (
          <span key={d.date} className="num">{new Date(d.date).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })}: {d.min_temp != null ? Math.round(d.min_temp) : "–"}–{d.max_temp != null ? Math.round(d.max_temp) : "–"}°C, {d.rain_mm} mm</span>
        ))}
        <span className="ml-auto">{w.provider_used}{w.resolution === "city point" ? " (one point for the city)" : " (each district)"} · {age(minutesSince(env?.weather?.fetched_at))}</span>
      </div>
      <Advanced>{env?.weather?.fallback && <p className="border-t border-line px-5 py-2 text-[12px] text-warn-ink">{env.weather.fallback}</p>}</Advanced>
    </section>
  );
}

const SIM_TYPES = [
  { value: "power_outage", label: "Power outage", kind: "hospital", hint: "Usable beds lost at the chosen hospitals" },
  { value: "water_supply", label: "Water supply failure", kind: "hospital", hint: "Modelled as 60% of the severity in lost beds" },
  { value: "facility_capacity", label: "Hospital capacity loss", kind: "hospital", hint: "For example a ward closure" },
  { value: "communications", label: "Communications outage", kind: "zone", hint: "Slower ambulance dispatch in the chosen districts" },
  { value: "road_closure", label: "Road closure", kind: "zone", hint: "Roads into the chosen districts close" },
  { value: "depot_failure", label: "Supply depot failure", kind: "depot", hint: "The depot loses distribution capacity" },
  { value: "delivery_delay", label: "Delivery delays", kind: "depot", hint: "Modelled as 60% of the severity in lost capacity" },
] as const;

function SimulatedForm({ view, onDone }: { view: NetworkView; onDone: (id: string) => void }) {
  const [type, setType] = useState<(typeof SIM_TYPES)[number]["value"]>("power_outage");
  const [targets, setTargets] = useState<string[]>([]);
  const [severity, setSeverity] = useState(0.5);
  const [start, setStart] = useState(0);
  const [duration, setDuration] = useState(12);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const spec = SIM_TYPES.find((s) => s.value === type)!;
  const options = spec.kind === "hospital" ? view.hospitals : spec.kind === "zone" ? view.zones : view.depots;
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<Threat>("/api/intelligence/simulated-threats", { subtype: type, targets, severity, starts_in_hours: start, duration_hours: duration, note });
      onDone(r.id);
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <p className="rounded-xl border border-[rgb(139_92_246/0.45)] px-3 py-2 text-[13px] text-ink-2">
        There is no public live feed for power, water, communications or stock levels here, so these are what-if inputs. They are marked as simulated everywhere.
      </p>
      <Field label="What happens" hint={spec.hint}>
        <select className={inputCls} value={type} onChange={(e) => { setType(e.target.value as typeof type); setTargets([]); }}>
          {SIM_TYPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </Field>
      <fieldset>
        <legend className="text-[13px] text-ink-2">Where ({spec.kind === "hospital" ? "hospitals" : spec.kind === "zone" ? "districts" : "depots"})</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {options.map((o) => {
            const on = targets.includes(o.id);
            return (
              <button key={o.id} type="button" aria-pressed={on} onClick={() => setTargets((t) => (on ? t.filter((x) => x !== o.id) : [...t, o.id]))}
                className={cx("rounded-full border px-3 py-1 text-[13px] transition-colors", on ? "border-accent bg-accent/15 text-ink" : "border-line text-ink-2 hover:border-line-strong")}>
                {o.name}
              </button>
            );
          })}
        </div>
      </fieldset>
      <Field label={`How bad: ${Math.round(severity * 100)}% of capacity lost`}>
        <input type="range" min={0.05} max={1} step={0.05} value={severity} onChange={(e) => setSeverity(+e.target.value)} className="w-full accent-[var(--accent)]" />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Starts in (hours)"><input type="number" min={0} max={72} className={inputCls} value={start} onChange={(e) => setStart(Math.max(0, Math.min(72, +e.target.value)))} /></Field>
        <Field label="Lasts (hours)"><input type="number" min={1} max={72} className={inputCls} value={duration} onChange={(e) => setDuration(Math.max(1, Math.min(72, +e.target.value)))} /></Field>
      </div>
      <Field label="Note (optional)"><input className={inputCls} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: substation fault reported" /></Field>
      {error && <ErrorState message={error} />}
      <Button variant="primary" onClick={submit} pending={pending} disabled={!targets.length}>Add simulated disruption</Button>
    </div>
  );
}

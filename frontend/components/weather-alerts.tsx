"use client";

import { ChevronDown, CloudRain, Play, ThermometerSun, Tornado, Waves, Wind } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { Button, Card, cx, Segmented } from "./ui";

type Level = "low" | "moderate" | "high" | "severe";
type Alert = {
  id: string; kind: "heat" | "rain" | "wind" | "flood" | "flood_event" | "cyclone"; title: string; level: Level; peak: number | null; unit: string;
  starts_at: string; ends_at: string; starts_in_hours: number; hours: number; basis: string; strength?: string;
  source: "forecast" | "GDACS"; source_url?: string;
  where: { lat: number; lon: number; km_from_city: number } | null;
  hospitals: { id: string; name: string; km: number }[] | null;
  risk: Record<string, { level: Level | "none"; text: string }>;
};
type Weather = { available: boolean; message?: string; checked_at: string; source: string; source_url: string; now: { temp: number | null; feels: number | null; wind: number | null }; alerts: Alert[]; notes?: string[]; note: string };

const ICON = { heat: ThermometerSun, rain: CloudRain, wind: Wind, flood: Waves, flood_event: Waves, cyclone: Tornado };
const DOT: Record<Level | "none", string> = { none: "bg-ink-3", low: "bg-ink-3", moderate: "bg-warn", high: "bg-serious", severe: "bg-crit" };
const WORD: Record<Level | "none", string> = { none: "No risk", low: "Low risk", moderate: "Moderate risk", high: "High risk", severe: "Severe risk" };

const ist = (iso: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Live weather alerts for the city, their risk over the next 24–72 hours, and a button to simulate one. */
export function WeatherAlerts() {
  const w = useApi<Weather>("/api/weather", 30 * 60_000);
  const [horizon, setHorizon] = useState<"24" | "48" | "72">("48");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const router = useRouter();

  const simulate = async (a: Alert) => {
    setBusy(a.id);
    setError(null);
    try {
      const sc = await api.post<{ id: string }>(`/api/weather/alerts/${encodeURIComponent(a.id)}/simulate`);
      const ex = await api.post<{ id: string }>("/api/exercises", { scenario_id: sc.id });
      router.push(`/mission?exercise=${ex.id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };

  const d = w.data?.available ? w.data : undefined;
  const offline = w.data && !w.data.available;
  const now = d?.now;
  return (
    <Card className="mb-4" title="Weather and disaster alerts"
      subtitle={d ? <>Now {now?.temp != null ? `${Math.round(now.temp)}°C` : "–"}{now?.feels != null ? `, feels like ${Math.round(now.feels)}°C` : ""} · forecast from <a href={d.source_url} target="_blank" rel="noreferrer" className="hover:text-accent">{d.source}</a>, checked {ist(d.checked_at)}</> : "Live forecast for Bengaluru"}
      actions={d && d.alerts.length > 0 ? <Segmented label="Forecast period" value={horizon} onChange={setHorizon} options={[{ value: "24", label: "Next 24 h" }, { value: "48", label: "48 h" }, { value: "72", label: "72 h" }]} /> : undefined}>
      {(w.error && !w.data) || offline ? (
        <p className="text-[14px] text-ink-3">Live weather isn&apos;t available right now. Everything else keeps working; it will try again shortly.</p>
      ) : !d ? (
        <div className="h-12 animate-pulse rounded-lg bg-surface-2" />
      ) : d.alerts.length === 0 ? (
        <p className="text-[14px] text-ink-2">No weather alerts for the next 72 hours, and no cyclones or floods nearby.</p>
      ) : (
        <ul className="divide-y divide-line">
          {d.alerts.map((a) => {
            const I = ICON[a.kind];
            const r = a.risk[horizon];
            return (
              <li key={a.id} className="py-3">
                <div className="flex flex-wrap items-center gap-4">
                <I className="size-5 shrink-0 text-ink-2" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-medium text-ink">{a.title}</div>
                  <div className="text-[13px] text-ink-3">
                    {a.source === "GDACS"
                      ? <>{a.strength || "Active now"} · <a href={a.source_url} target="_blank" rel="noreferrer" className="hover:text-accent">GDACS {a.kind === "cyclone" ? "storm" : "flood"} alert</a></>
                      : <>Peak {a.peak} {a.unit} · {a.starts_in_hours <= 0 ? "now" : `from ${ist(a.starts_at)}`}, about {a.hours} h</>}
                  </div>
                  <div className="mt-0.5 text-[13px] text-ink-2">
                    {a.hospitals?.length
                      ? <>{a.hospitals[0].km.toLocaleString("en-IN")} km from the nearest hospital, {a.hospitals[0].name}</>
                      : "Affects the whole city"}
                  </div>
                </div>
                <div className="min-w-0 basis-72 text-[13.5px]">
                  <span className="inline-flex items-center gap-2 font-medium text-ink"><span className={cx("size-2 rounded-full", DOT[r.level])} aria-hidden />{WORD[r.level]}</span>
                  <p className="text-ink-2">{r.text}</p>
                </div>
                <Button size="sm" icon={<Play className="size-3.5" />} pending={busy === a.id} disabled={!!busy} onClick={() => simulate(a)}>Simulate this</Button>
                </div>
                {a.hospitals?.length ? (
                  <div className="mt-2 pl-9">
                    <button type="button" onClick={() => setOpen(open === a.id ? null : a.id)} aria-expanded={open === a.id}
                      className="inline-flex items-center gap-1 rounded text-[13px] text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                      <ChevronDown className={cx("size-3.5 transition-transform", open === a.id && "rotate-180")} aria-hidden />
                      {open === a.id ? "Hide hospitals" : "See all hospitals"}
                    </button>
                    {open === a.id && (
                      <ul className="mt-2 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
                        {a.hospitals.map((h) => (
                          <li key={h.id} className="flex justify-between gap-3 border-b border-line/60 py-1">
                            <span className="truncate text-ink-2">{h.name}</span>
                            <span className="tabular-nums text-ink-3">{h.km.toLocaleString("en-IN")} km</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-2 text-[13px] text-crit-ink">{error}</p>}
      {d?.notes?.map((n) => <p key={n} className="mt-2 text-[12px] text-ink-3">{n}</p>)}
      {d && <p className="mt-3 text-[12px] text-ink-3">{d.note} Distances are straight-line.</p>}
    </Card>
  );
}

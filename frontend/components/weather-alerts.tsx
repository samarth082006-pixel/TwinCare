"use client";

import { CloudRain, Play, ThermometerSun, Wind } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { Button, Card, cx, Segmented } from "./ui";

type Level = "low" | "moderate" | "high" | "severe";
type Alert = {
  id: string; kind: "heat" | "rain" | "wind"; title: string; level: Level; peak: number; unit: string;
  starts_at: string; ends_at: string; starts_in_hours: number; hours: number; basis: string;
  risk: Record<string, { level: Level | "none"; text: string }>;
};
type Weather = { available: boolean; message?: string; checked_at: string; source: string; source_url: string; now: { temp: number | null; feels: number | null; wind: number | null }; alerts: Alert[]; note: string };

const ICON = { heat: ThermometerSun, rain: CloudRain, wind: Wind };
const DOT: Record<Level | "none", string> = { none: "bg-ink-3", low: "bg-ink-3", moderate: "bg-warn", high: "bg-serious", severe: "bg-crit" };
const WORD: Record<Level | "none", string> = { none: "No risk", low: "Low risk", moderate: "Moderate risk", high: "High risk", severe: "Severe risk" };

const ist = (iso: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Live weather alerts for the city, their risk over the next 24–72 hours, and a button to simulate one. */
export function WeatherAlerts() {
  const w = useApi<Weather>("/api/weather", 30 * 60_000);
  const [horizon, setHorizon] = useState<"24" | "48" | "72">("48");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
    <Card className="mb-4" title="Weather alerts"
      subtitle={d ? <>Now {now?.temp != null ? `${Math.round(now.temp)}°C` : "–"}{now?.feels != null ? `, feels like ${Math.round(now.feels)}°C` : ""} · forecast from <a href={d.source_url} target="_blank" rel="noreferrer" className="hover:text-accent">{d.source}</a>, checked {ist(d.checked_at)}</> : "Live forecast for Bengaluru"}
      actions={d && d.alerts.length > 0 ? <Segmented label="Forecast period" value={horizon} onChange={setHorizon} options={[{ value: "24", label: "Next 24 h" }, { value: "48", label: "48 h" }, { value: "72", label: "72 h" }]} /> : undefined}>
      {(w.error && !w.data) || offline ? (
        <p className="text-[14px] text-ink-3">Live weather isn&apos;t available right now. Everything else keeps working; it will try again shortly.</p>
      ) : !d ? (
        <div className="h-12 animate-pulse rounded-lg bg-surface-2" />
      ) : d.alerts.length === 0 ? (
        <p className="text-[14px] text-ink-2">No weather alerts for the next 72 hours.</p>
      ) : (
        <ul className="divide-y divide-line">
          {d.alerts.map((a) => {
            const I = ICON[a.kind];
            const r = a.risk[horizon];
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-4 py-3">
                <I className="size-5 shrink-0 text-ink-2" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-medium text-ink">{a.title}</div>
                  <div className="text-[13px] text-ink-3">
                    Peak {a.peak} {a.unit} · {a.starts_in_hours <= 0 ? "now" : `from ${ist(a.starts_at)}`}, about {a.hours} h
                  </div>
                </div>
                <div className="min-w-0 basis-72 text-[13.5px]">
                  <span className="inline-flex items-center gap-2 font-medium text-ink"><span className={cx("size-2 rounded-full", DOT[r.level])} aria-hidden />{WORD[r.level]}</span>
                  <p className="text-ink-2">{r.text}</p>
                </div>
                <Button size="sm" icon={<Play className="size-3.5" />} pending={busy === a.id} disabled={!!busy} onClick={() => simulate(a)}>Simulate this</Button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-2 text-[13px] text-crit-ink">{error}</p>}
      {d && <p className="mt-3 text-[12px] text-ink-3">{d.note}</p>}
    </Card>
  );
}

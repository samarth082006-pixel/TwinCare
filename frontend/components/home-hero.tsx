"use client";

/* Home hero: the live city map, edge to edge, with the state of the city written over it.
   When a drill has run, the map replays it live (one simulated hour per real minute, like the
   City Map page) and the headline and figures follow the hour on screen, so words and map agree.
   Weather and disaster alerts are drawn onto the map: located events (cyclones, floods) as a
   bearing marker at the map's edge, city-wide forecasts as a tint around the edge. */

import { motion, useReducedMotion } from "framer-motion";
import { AlertOctagon, AlertTriangle, ArrowUpRight, CheckCircle2, CircleDashed, Navigation, Play } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { CountUp } from "./animated";
import { DEFAULT_FILTERS } from "./network-graph";
import { TwinMap } from "./twin-map";
import { cx } from "./ui";
import { useApi } from "@/lib/hooks";
import type { NetworkView, Overview } from "@/lib/types";
import { useBusyAmbulances, useClock, useNewClock, usePlaybackData, usePlaybackView } from "@/lib/use-playback";

type Level = "low" | "moderate" | "high" | "severe";
type WAlert = { id: string; kind: string; title: string; level: Level; starts_in_hours: number; where: { lat: number; lon: number; km_from_city: number } | null };
type Weather = { available: boolean; alerts: WAlert[] };

const CITY = { lat: 12.9716, lon: 77.5946 };

const HEAD: Record<string, { text: string; ink: string; Icon: typeof CheckCircle2; line: string }> = {
  normal: { text: "Bengaluru is calm", ink: "text-ok-ink", Icon: CheckCircle2, line: "No hospital critical, no supply shortages, and every patient admitted." },
  under_pressure: { text: "Hospitals under pressure", ink: "text-warn-ink", Icon: AlertTriangle, line: "Some hospitals are nearly full, supplies are short, or patients are waiting." },
  critical: { text: "Bengaluru in crisis", ink: "text-crit-ink", Icon: AlertOctagon, line: "Hospitals are critical or offline, and patients are not being admitted." },
  recovering: { text: "Bengaluru is recovering", ink: "text-accent", Icon: CircleDashed, line: "Back to normal after a hard few hours." },
};

const LEVEL_HEX: Record<Level, string> = { low: "#7b8aa3", moderate: "#f0b13c", high: "#f2884a", severe: "#f2545b" };

/** Compass bearing from the city to a point, in degrees (0 = north, clockwise). */
function bearing(lat: number, lon: number) {
  const r = Math.PI / 180, p1 = CITY.lat * r, p2 = lat * r, dl = (lon - CITY.lon) * r;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / r + 360) % 360;
}

/** Where a bearing meets the map's edge, as left/top percentages (kept clear of the corners). */
function edgeSpot(deg: number) {
  const a = (deg * Math.PI) / 180, dx = Math.sin(a), dy = -Math.cos(a);
  const s = 0.5 / Math.max(Math.abs(dx), Math.abs(dy));
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  // Inside a safe area: clear of the edges, the map credits (bottom right) and the City Map button.
  return { left: `${clamp(50 + dx * s * 100, 14, 86)}%`, top: `${clamp(50 + dy * s * 100, 16, 84)}%` };
}

export function HomeHero({ ov }: { ov: Overview }) {
  const reduce = useReducedMotion();
  const active = ov.active_simulation;
  const simId = active?.status === "completed" ? active.id : null;

  // Live replay of the drill on show, or the plain network when there is none.
  const clock = useNewClock();
  const pbData = usePlaybackData(simId);
  const { view: liveView, legsBy } = usePlaybackView(clock, pbData.data);
  const pb = pbData.data?.pb;
  useEffect(() => { if (pb) clock.goLive(); }, [pb, clock]);
  const busy = useBusyAmbulances(clock, pb ? legsBy : null);
  const hourNow = useClock(clock, (c) => Math.floor(c.time + 1e-6));
  const still = useApi<NetworkView>(pb ? null : simId ? `/api/network?simulation_id=${simId}&hour=${ov.view.hour}` : "/api/network?view=initial");
  const view = (pb && liveView) || still.data || null;

  const weather = useApi<Weather>("/api/weather", 30 * 60_000);
  const alerts = weather.data?.available ? weather.data.alerts : [];
  const located = alerts.filter((a) => a.where);
  const citywide = alerts.filter((a) => !a.where && a.starts_in_hours < 72 && a.level !== "low");
  const tint = citywide.length ? LEVEL_HEX[citywide.reduce((m, a) => (["low", "moderate", "high", "severe"].indexOf(a.level) > ["low", "moderate", "high", "severe"].indexOf(m) ? a.level : m), "low" as Level)] : null;

  // Headline and figures follow the hour on screen.
  const sum = view?.summary || ov.summary;
  const status = (pb && liveView?.network_status) || ov.summary.network_status;
  const h = HEAD[status] || HEAD.normal;
  const ambFree = busy != null ? Math.max(0, sum.ambulances - busy) : sum.available_ambulances;

  const rise = (delay: number) => (reduce ? {} : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.5, delay, ease: [0.2, 0, 0, 1] as const } });

  return (
    <section aria-label="Bengaluru now" className="relative mb-4 overflow-hidden rounded-3xl border border-line bg-[var(--map-bg)] shadow-[var(--shadow-float)]">
      <div className="relative h-[620px] max-md:h-[360px]">
        {view && <TwinMap view={view} filters={DEFAULT_FILTERS} compact clock={pb ? clock : undefined} legsBy={pb ? legsBy : undefined} className="absolute! inset-0 h-full w-full" />}
        {!view && <div className="absolute inset-0 animate-pulse bg-surface-2" />}

        {/* Readability: darken the left, where the headline sits; tint the edges for a city-wide forecast. */}
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgb(13_21_36/0.88)_0%,rgb(13_21_36/0.55)_32%,transparent_58%)] max-md:hidden" />
        {tint && <div className="pointer-events-none absolute inset-0" style={{ boxShadow: `inset 0 0 120px 10px ${tint}55` }} aria-hidden />}

        {/* Located events: a marker at the edge, pointing the way to them. */}
        {located.map((a) => {
          const deg = bearing(a.where!.lat, a.where!.lon);
          return (
            <div key={a.id} className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 max-md:hidden" style={edgeSpot(deg)}>
              <div className="flex items-center gap-2 rounded-full border border-[rgb(120_150_200/0.2)] bg-[rgb(13_21_36/0.9)] py-1.5 pr-3 pl-2 text-[12.5px] whitespace-nowrap shadow-[var(--shadow-float)] backdrop-blur-md">
                <Navigation className="size-4" style={{ transform: `rotate(${deg - 45}deg)`, color: LEVEL_HEX[a.level] }} aria-hidden />
                <span className="text-ink">{a.title}</span>
                <span className="num text-ink-3">{a.where!.km_from_city.toLocaleString("en-IN")} km</span>
              </div>
            </div>
          );
        })}

        <Link href="/digital-twin" className="absolute top-4 right-4 z-10 flex items-center gap-1.5 rounded-lg border border-[rgb(120_150_200/0.16)] bg-[rgb(13_21_36/0.84)] px-3 py-2 text-[13.5px] text-ink backdrop-blur-md transition-colors hover:text-accent">
          Open City Map <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      </div>

      {/* The state of the city, over the map on wide screens and under it on phones. */}
      <div className="z-10 flex max-w-[520px] flex-col p-8 md:pointer-events-none md:absolute md:inset-y-0 md:left-0 md:justify-center max-md:p-5">
        <motion.p {...rise(0)} className="flex items-center gap-2 text-[13.5px] text-ink-2">
          {pb ? <><span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60 motion-reduce:hidden" /><span className="relative inline-flex size-2 rounded-full bg-ok" /></span>
            Live replay of &ldquo;{active?.scenario_name}&rdquo; · hour {hourNow} of {pb.duration}</>
            : "Bengaluru today, before any emergency"}
        </motion.p>
        <motion.h2 {...rise(0.08)} className={cx("display mt-3 flex items-start gap-3 text-[60px] leading-[0.95] max-md:text-[40px]", h.ink)}>
          <h.Icon className="mt-2 size-11 shrink-0 max-md:mt-1 max-md:size-8" strokeWidth={2.25} aria-hidden />
          <span>{h.text}</span>
        </motion.h2>
        <motion.p {...rise(0.16)} className="mt-4 max-w-md text-[16px] leading-relaxed text-ink-2">{h.line}</motion.p>

        <motion.dl {...rise(0.24)} className="mt-6 flex flex-wrap gap-x-9 gap-y-4">
          <div><dt className="text-[13px] text-ink-3">Beds free</dt>
            <dd className="display num mt-0.5 text-[34px] text-ink"><CountUp value={sum.available_beds} /><span className="text-[15px] text-ink-3"> of {sum.total_beds.toLocaleString("en-GB")}</span></dd></div>
          <div><dt className="text-[13px] text-ink-3">Ambulances free</dt>
            <dd className="display num mt-0.5 text-[34px] text-ink"><CountUp value={ambFree} /><span className="text-[15px] text-ink-3"> of {sum.ambulances}</span></dd></div>
          <div><dt className="text-[13px] text-ink-3">Emergency calls</dt>
            <dd className="display num mt-0.5 text-[34px] text-ink"><CountUp value={sum.demand_rate} format={(v) => v.toFixed(0)} /><span className="text-[15px] text-ink-3"> an hour</span></dd></div>
        </motion.dl>

        <motion.div {...rise(0.32)} className="mt-8 md:pointer-events-auto">
          <Link href="/mission" className="inline-flex h-12 items-center gap-2.5 rounded-xl bg-accent px-6 text-[15.5px] font-semibold text-[var(--accent-ink)] shadow-[0_8px_24px_rgb(79_157_255/0.25)] transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_86%,white)]">
            <Play className="size-4" aria-hidden /> Run an emergency drill
          </Link>
        </motion.div>
      </div>
    </section>
  );
}

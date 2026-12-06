"use client";

/* The pieces that turn the twin map into a replayable simulator: moving vehicles, an operations
   clock, transport controls, a timeline track and a live event feed. All of them read the shared
   Clock, so they stay in step with each other and with any other map on the page. */

import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { memo, useMemo, useRef } from "react";
import { DEFAULT_FILTERS, type Projection, type Selection } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Segmented, StatusBadge } from "@/components/ui";
import { clock as fmtClock, FeedEvent, Leg, Playback, VEHICLE_LABEL, Vehicle, VehicleState, vehiclesAt } from "@/lib/playback";
import type { NetworkView } from "@/lib/types";
import { Clock, SPEEDS, useBusyAmbulances, useClock, useNewClock, usePlaybackData, usePlaybackView } from "@/lib/use-playback";

export const VEHICLE_INK: Record<VehicleState, string> = {
  available: "#16a34a", dispatched: "#f2a900", on_scene: "#f97316", transporting: "#e5484d", returning: "#3b82f6",
};

const STATUS_BAND: Record<string, string> = {
  normal: "var(--surface-3)", under_pressure: "color-mix(in oklab, var(--warn) 55%, var(--surface-3))",
  critical: "var(--crit)", recovering: "color-mix(in oklab, var(--accent) 45%, var(--surface-3))",
};

/* ------------------------------------------------------------------ vehicles */

export function VehicleLayer({ clock, legsBy, view, P, k, selection, onSelect }: {
  clock: Clock; legsBy: Map<string, Leg[]>; view: NetworkView; P: Projection; k: number; selection: Selection; onSelect?: (s: Selection) => void;
}) {
  // quantise to ~1 simulated minute: smooth at every speed without needless renders
  const t = useClock(clock, (c) => Math.round(c.time * 60) / 60);
  const km = useMemo(() => {
    const m = new Map<string, [number, number]>();
    for (const e of [...view.zones, ...view.hospitals, ...view.depots]) m.set(e.id, [e.x_km, e.y_km]);
    return m;
  }, [view.zones, view.hospitals, view.depots]);
  const coord = (id: string) => { const p = km.get(id); return p ? P(p[0], p[1]) : undefined; };
  const vs = vehiclesAt(t, legsBy, view.ambulances, coord);
  // Parked vehicles at the same place fan out in a small ring so each one stays clickable.
  const parked = new Map<string, Vehicle[]>();
  for (const v of vs) if (v.state === "available" || v.state === "on_scene") {
    const key = `${v.to}`;
    parked.set(key, [...(parked.get(key) || []), v]);
  }
  const r = Math.max(4, Math.min(6.5, k * 0.11)); // half-size of the vehicle square
  const ring = Math.max(9, r * 3.2);
  return (
    <g aria-label="Ambulances">
      {vs.map((v) => {
        let { x, y } = v;
        const group = parked.get(v.to);
        if (group && (v.state === "available" || v.state === "on_scene") && group.length > 0) {
          const i = group.indexOf(v), n = group.length;
          const a = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2;
          x += Math.cos(a) * ring; y += Math.sin(a) * ring;
        }
        const sel = selection?.kind === "ambulance" && selection.id === v.id;
        const moving = v.state === "dispatched" || v.state === "transporting" || v.state === "returning";
        const tgt = moving ? coord(v.to) : undefined;
        return (
          <g key={v.id}>
            {tgt && <line x1={x} y1={y} x2={tgt[0]} y2={tgt[1]} stroke={VEHICLE_INK[v.state]} strokeOpacity={sel ? 0.9 : 0.35} strokeWidth={sel ? 1.5 : 1} strokeDasharray="2 3" pointerEvents="none" />}
            <rect
              x={x - (sel ? r + 1.5 : r)} y={y - (sel ? r + 1.5 : r)} width={2 * (sel ? r + 1.5 : r)} height={2 * (sel ? r + 1.5 : r)} rx={2}
              fill={v.state === "available" ? "var(--map-bg)" : VEHICLE_INK[v.state]}
              stroke={v.state === "available" ? "var(--ink-2)" : "var(--map-bg)"} strokeWidth={1.5}
              className="map-hit cursor-pointer" role="button" tabIndex={-1}
              aria-label={`${v.id}: ${VEHICLE_LABEL[v.state]}`}
              onClick={(e) => { e.stopPropagation(); onSelect?.({ kind: "ambulance", id: v.id }); }}
            >
              <title>{`${v.id} · ${VEHICLE_LABEL[v.state]}`}</title>
            </rect>
            {sel && <rect x={x - r - 5} y={y - r - 5} width={2 * r + 10} height={2 * r + 10} rx={4} fill="none" stroke="var(--accent)" strokeWidth={1.5} pointerEvents="none" />}
            {sel && <text x={x + r + 7} y={y + 4} fontSize={11} fill="var(--ink)" className="num" pointerEvents="none" style={{ paintOrder: "stroke", stroke: "var(--map-bg)", strokeWidth: 3 }}>{v.id}</text>}
          </g>
        );
      })}
    </g>
  );
}

export function VehicleLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-ink-3">
      {(Object.keys(VEHICLE_LABEL) as VehicleState[]).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <svg width="10" height="10" aria-hidden><rect x="1" y="1" width="8" height="8" rx="2" fill={s === "available" ? "none" : VEHICLE_INK[s]} stroke={s === "available" ? "var(--ink-2)" : "none"} strokeWidth="1.5" /></svg>
          {VEHICLE_LABEL[s]}
        </span>
      ))}
      <span className="text-ink-3">Vehicle positions between logged dispatch and arrival times are interpolated.</span>
    </div>
  );
}

export function VehicleDetail({ clock, legsBy, view, id }: { clock: Clock; legsBy: Map<string, Leg[]>; view: NetworkView; id: string }) {
  const t = useClock(clock, (c) => Math.round(c.time * 60) / 60);
  const a = view.ambulances.find((x) => x.id === id);
  if (!a) return <p className="text-[13px] text-ink-3">Not found.</p>;
  const [v] = vehiclesAt(t, new Map([[id, legsBy.get(id) || []]]), [a], () => [0, 0]);
  const name = (x: string) => view.hospitals.find((h) => h.id === x)?.name || view.zones.find((z) => z.id === x)?.name || x;
  const legs = (legsBy.get(id) || []).filter((l) => l[1] <= t).slice(-8).reverse();
  const done = (legsBy.get(id) || []).filter((l) => l[5] === "transporting" && l[2] <= t).length;
  return (
    <div className="flex flex-col gap-5 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-surface-2 px-2 text-[12px] font-medium text-ink-2">
          <span className="size-2 rounded-full" style={{ background: VEHICLE_INK[v.state] }} />{VEHICLE_LABEL[v.state]}
        </span>
        <span className="text-ink-3">Recorded status at hour {Math.floor(t)}: {a.availability_status.replace("_", " ")}</span>
      </div>
      <dl className="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1.5">
        <dt className="text-ink-3">Base</dt><dd className="text-ink-2">{name(a.base_zone)}</dd>
        <dt className="text-ink-3">{v.state === "available" || v.state === "on_scene" ? "Location" : "From"}</dt><dd className="text-ink-2">{name(v.state === "available" || v.state === "on_scene" ? v.to : v.from)}</dd>
        {(v.state === "dispatched" || v.state === "transporting" || v.state === "returning") && <><dt className="text-ink-3">Destination</dt><dd className="text-ink">{name(v.to)}</dd></>}
        {v.legEnd !== null && <><dt className="text-ink-3">Arrives</dt><dd className="num text-ink-2">in {Math.max(0, Math.round((v.legEnd - t) * 60))} min</dd></>}
        <dt className="text-ink-3">Patients delivered</dt><dd className="num text-ink-2">{done}</dd>
      </dl>
      <div>
        <h3 className="mb-1.5 text-[13px] font-medium text-ink-2">Recent movements</h3>
        {legs.length === 0 ? <p className="text-ink-3">No movements yet.</p> : (
          <ol className="space-y-1.5 border-l border-line pl-3 text-[12px]">
            {legs.map((l, i) => (
              <li key={i} className="text-ink-2">
                <span className="num mr-2 text-ink-3">{fmtClock(l[1]).tplus}</span>
                {l[5] === "dispatched" ? "Dispatched to" : l[5] === "transporting" ? "Carried a patient to" : "Returned to"} {name(l[4])}
                <span className="num ml-1 text-ink-3">({Math.round((l[2] - l[1]) * 60)} min)</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ clock and controls */

export function ClockFace({ clock, view, label }: { clock: Clock; view: NetworkView | null; label?: string }) {
  const minute = useClock(clock, (c) => Math.floor(c.time * 60));
  const c = fmtClock(minute / 60);
  return (
    <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-3 rounded-lg border border-line bg-[color-mix(in_oklab,var(--surface)_88%,transparent)] px-3 py-2 backdrop-blur">
      <div>
        {label && <div className="text-[11px] text-ink-3">{label}</div>}
        <div className="num text-[20px] leading-6 font-medium text-ink">{c.hhmm}</div>
        <div className="num text-[11px] text-ink-3">Day {c.day} · {c.tplus}</div>
      </div>
      {view && <StatusBadge status={view.network_status} label={view.network_status.replace("_", " ")} />}
    </div>
  );
}

export function Transport({ clock, liveOption = false }: { clock: Clock; liveOption?: boolean }) {
  const playing = useClock(clock, (c) => c.playing);
  const speed = useClock(clock, (c) => c.speed);
  const live = useClock(clock, (c) => c.live);
  const options = [...(liveOption ? [{ value: "live", label: "Live" }] : []), ...SPEEDS.map((s) => ({ value: s.value as string, label: s.label as string }))];
  const current = live ? "live" : String(SPEEDS.find((s) => Math.abs(+s.value - speed) < 1e-3)?.value ?? (liveOption ? "" : "0.5"));
  const btn = "flex size-8 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <div className="flex items-center gap-1">
      <button className={btn} onClick={() => clock.step(-1)} aria-label="Back one hour" title="Back one hour (←)"><ChevronLeft className="size-4" /></button>
      <button
        className="flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[13px] font-medium text-bg transition-transform active:scale-[0.97]"
        onClick={() => clock.toggle()} aria-label={playing ? "Pause" : "Play"} title="Play or pause (space)"
      >
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}{playing ? "Pause" : "Play"}
      </button>
      <button className={btn} onClick={() => clock.step(1)} aria-label="Forward one hour" title="Forward one hour (→)"><ChevronRight className="size-4" /></button>
      <span className="ml-2" />
      <Segmented label="Replay speed" value={current} onChange={(v) => (v === "live" ? clock.goLive() : clock.setSpeed(+v))} options={options} />
    </div>
  );
}

/* ------------------------------------------------------------------ timeline */

export const Timeline = memo(function Timeline({ clock, pb, legend = true }: { clock: Clock; pb: Playback; legend?: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const D = pb.duration;
  const unmet = useMemo(() => pb.frames.map((f) => Object.values(f.zones).reduce((a, z) => a + z.unmet, 0)), [pb]);
  const maxU = Math.max(1, ...unmet);
  const W = 1000, H = 64, bandY = 40, bandH = 8;
  const x = (t: number) => (t / D) * W;
  const seek = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    clock.pause();
    clock.seek(Math.round(((clientX - r.left) / r.width) * D * 4) / 4);
  };
  const area = `M0 ${bandY - 4} ` + unmet.map((u, i) => `L${x(i).toFixed(1)} ${(bandY - 4 - (u / maxU) * 28).toFixed(1)}`).join(" ") + ` L${x(unmet.length - 1).toFixed(1)} ${bandY - 4} Z`;
  return (
    <div className="relative">
      <svg
        ref={ref} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-16 w-full cursor-pointer touch-none select-none"
        role="slider" aria-label="Simulated time" aria-valuemin={0} aria-valuemax={D} aria-valuenow={Math.floor(clock.time)} tabIndex={0}
        onPointerDown={(e) => { try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* synthetic or already released */ } seek(e.clientX); }}
        onPointerMove={(e) => { if (e.buttons === 1) seek(e.clientX); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); clock.step(-1); }
          if (e.key === "ArrowRight") { e.preventDefault(); clock.step(1); }
          if (e.key === "Home") clock.seek(0);
          if (e.key === "End") clock.seek(D);
        }}
      >
        {pb.disruptions.map((d, i) => (
          <rect key={i} x={x(d.start)} y={0} width={Math.max(2, x(d.end) - x(d.start))} height={bandY - 2} fill="color-mix(in oklab, var(--warn) 9%, transparent)" />
        ))}
        <path d={area} fill="color-mix(in oklab, var(--crit) 35%, transparent)" stroke="none" />
        {pb.frames.slice(0, -1).map((f, i) => (
          <rect key={i} x={x(i)} y={bandY} width={x(1) + 0.5} height={bandH} fill={STATUS_BAND[f.network_status] || "var(--surface-3)"} />
        ))}
        {Array.from({ length: Math.floor(D / 12) + 1 }, (_, i) => i * 12).map((t) => (
          <line key={t} x1={x(t)} x2={x(t)} y1={bandY + bandH + 2} y2={bandY + bandH + 6} stroke="var(--axis)" vectorEffect="non-scaling-stroke" />
        ))}
        <Playhead clock={clock} x={x} H={H} />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-ink-3">
        {Array.from({ length: Math.floor(D / 12) + 1 }, (_, i) => i * 12).map((t) => <span key={t} className="num">{t}h</span>)}
      </div>
      {legend && <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-3">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: "color-mix(in oklab, var(--crit) 35%, transparent)" }} />Patients not admitted per hour (peak {maxU})</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: "color-mix(in oklab, var(--warn) 18%, transparent)" }} />Disruption window</span>
        {(["normal", "under_pressure", "critical", "recovering"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: STATUS_BAND[s] }} />{s.replace("_", " ")}</span>
        ))}
      </div>}
    </div>
  );
});

function Playhead({ clock, x, H }: { clock: Clock; x: (t: number) => number; H: number }) {
  const t = useClock(clock, (c) => Math.round(c.time * 20) / 20);
  return <line x1={x(t)} x2={x(t)} y1={0} y2={H} stroke="var(--ink)" strokeWidth={2} vectorEffect="non-scaling-stroke" />;
}

/* ------------------------------------------------------------------ live feed */

const FEED_TONE: Record<string, string> = {
  disruption_start: "var(--warn)", disruption_end: "var(--ok)", overload_start: "var(--crit)", overload_end: "var(--ok)",
  status_change: "var(--accent-2)", supply_delivery: "var(--ink-3)", patient_unmet: "var(--crit)", intervention: "var(--accent)",
};

export function EventFeed({ clock, feed, onPick }: { clock: Clock; feed: FeedEvent[]; onPick?: (e: FeedEvent) => void }) {
  const t = useClock(clock, (c) => Math.floor(c.time * 4) / 4);
  const shown = useMemo(() => {
    const out: FeedEvent[] = [];
    for (let i = feed.length - 1; i >= 0 && out.length < 60; i--) if (feed[i].t <= t + 1e-9) out.push(feed[i]);
    return out;
  }, [feed, t]);
  if (!shown.length) return <p className="px-1 text-[13px] text-ink-3">Nothing has happened yet. Press play.</p>;
  return (
    <ol className="flex flex-col" aria-live="polite">
      {shown.map((e, i) => {
        const id = e.entity && !e.entity.includes(",") ? e.entity : null;
        return (
          <li key={`${e.t}-${i}-${e.type}`}>
            <button
              className="grid w-full grid-cols-[52px_8px_1fr] items-baseline gap-2 rounded-md px-1.5 py-1.5 text-left text-[12px] transition-colors hover:bg-surface-2 disabled:cursor-default disabled:hover:bg-transparent"
              disabled={!id} onClick={() => onPick?.(e)}
            >
              <span className="num text-ink-3">{fmtClock(e.t).tplus}</span>
              <span className="size-2 translate-y-[-1px] rounded-full" style={{ background: FEED_TONE[e.type] || "var(--ink-3)" }} />
              <span className="text-ink-2">{e.detail}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------------ side-by-side replay */


function ReplayPane({ clock, simId, title }: { clock: Clock; simId: string; title: string }) {
  const d = usePlaybackData(simId);
  const { view, legsBy } = usePlaybackView(clock, d.data);
  const busy = useBusyAmbulances(clock, d.data ? legsBy : null);
  if (d.error) return <p className="text-[13px] text-crit-ink">{d.error}</p>;
  if (!view) return <div className="h-[440px] animate-pulse rounded-xl border border-line bg-[var(--map-bg)]" />;
  const unmet = Object.values(d.data!.pb.frames[Math.min(d.data!.pb.frames.length - 1, view.hour)].zones).reduce((a, z) => a + z.unmet, 0);
  return (
    <div className="min-w-0">
      <TwinMap view={view} filters={DEFAULT_FILTERS} clock={clock} legsBy={legsBy} compact className="relative h-[440px] rounded-xl border border-line">
        <div className="pointer-events-none absolute top-3 left-3 z-10"><ClockFace clock={clock} view={view} label={title} /></div>
      </TwinMap>
      <p className="mt-2 text-[12px] text-ink-3">
        Hour {view.hour}: <span className="num text-ink-2">{view.summary.overloaded_hospitals.length}</span> overloaded ·{" "}
        <span className="num text-ink-2">{view.summary.short_hospitals.length}</span> short of supplies ·{" "}
        <span className="num text-ink-2">{busy ?? view.summary.active_ambulances}/{view.summary.ambulances}</span> ambulances busy ·{" "}
        <span className="num text-ink-2">{unmet}</span> unmet this hour
      </p>
    </div>
  );
}

/** Two recorded runs of the same scenario and seed, replayed on one clock. */
export function DualReplay({ left, right }: { left: { simId: string; title: string }; right: { simId: string; title: string } }) {
  const clock = useNewClock();
  const data = usePlaybackData(left.simId);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <ReplayPane clock={clock} simId={left.simId} title={left.title} />
        <ReplayPane clock={clock} simId={right.simId} title={right.title} />
      </div>
      {data.data && (
        <div className="rounded-xl border border-line px-5 py-4">
          <div className="mb-3"><Transport clock={clock} /></div>
          <Timeline clock={clock} pb={data.data.pb} />
        </div>
      )}
    </div>
  );
}

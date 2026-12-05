"use client";

/* A replay clock for recorded simulations.

   Time lives outside React state so that only the parts that need sub-hour precision (vehicles,
   the clock face, the playhead) re-render every animation frame. Everything else subscribes to
   the whole hour, which is when recorded facility state actually changes. Several maps can share
   one clock, which is how the Arena shows the attacked and defended runs side by side. */

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, errorText } from "./api";
import { busyAt, indexLegs, Leg, Playback, viewAt, withDerived } from "./playback";
import type { NetworkView } from "./types";

export const SPEEDS = [
  { value: "0.167", label: "10 min/s" },
  { value: "0.5", label: "30 min/s" },
  { value: "1", label: "1 h/s" },
  { value: "3", label: "3 h/s" },
] as const;

/** Live pace: one simulated hour per real minute. */
export const LIVE_SPEED = 1 / 60;

export class Clock {
  time = 0;
  playing = false;
  speed = 0.5; // simulated hours per real second
  max = 0;
  /** Live: runs by itself at LIVE_SPEED, in step with the wall clock, looping at the end. */
  live = false;
  private listeners = new Set<() => void>();
  private raf = 0;
  private last = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  private emit() { this.listeners.forEach((l) => l()); }

  setMax(max: number) { this.max = max; if (this.time > max) this.seek(max); }
  seek(t: number) { this.live = false; this.time = Math.max(0, Math.min(this.max, t)); this.emit(); }
  step(dh: number) { this.pause(); this.seek(Math.floor(this.time + 1e-6) + dh); }
  setSpeed(s: number) { this.live = false; this.speed = s; this.emit(); }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  /** Where a live run is right now: the same moment for everyone who opens it. */
  liveTime() { return this.max ? ((Date.now() / 1000) * LIVE_SPEED) % this.max : 0; }
  goLive() {
    if (!this.max) return;
    this.pause();
    this.time = this.liveTime();
    this.speed = LIVE_SPEED;
    this.live = true;
    this.play();
  }
  play() {
    if (this.playing || !this.max) return;
    if (this.time >= this.max - 1e-6) this.time = 0;
    this.playing = true;
    this.last = performance.now();
    const tick = (now: number) => {
      if (!this.playing) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.time = Math.min(this.max, this.time + dt * this.speed);
      if (this.time >= this.max) {
        if (this.live) this.time = this.liveTime(); // loop, staying in step with the wall clock
        else this.playing = false;
      }
      this.emit();
      if (this.playing) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.emit();
  }
  pause() { this.playing = false; this.live = false; cancelAnimationFrame(this.raf); this.emit(); }
}

/** Subscribe to a value derived from the clock; re-renders only when that value changes. */
export function useClock<T>(clock: Clock, pick: (c: Clock) => T): T {
  return useSyncExternalStore(clock.subscribe, () => pick(clock), () => pick(clock));
}

export function useNewClock() {
  const [clock] = useState(() => new Clock());
  useEffect(() => () => clock.pause(), [clock]);
  return clock;
}

type Loaded = { pb: Playback; base: NetworkView };

// Completed runs never change, so one request per run serves every pane that shows it.
const cache = new Map<string, Promise<[Playback, NetworkView]>>();
function load(simId: string, fresh: boolean) {
  if (fresh || !cache.has(simId)) {
    const p = Promise.all([api.get<Playback>(`/api/simulations/${simId}/playback`), api.get<NetworkView>("/api/network?view=initial")]);
    p.catch(() => cache.delete(simId));
    cache.set(simId, p);
  }
  return cache.get(simId)!;
}

/** Fetch a run's playback data plus the base network it ran on. */
export function usePlaybackData(simId: string | null) {
  const [state, setState] = useState<{ id: string | null; data: Loaded | null; error: string | null }>({ id: null, data: null, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!simId) return;
    let live = true;
    load(simId, nonce > 0)
      .then(([pb, base]) => { if (live) setState({ id: simId, data: { pb, base }, error: null }); })
      .catch((e) => { if (live) setState({ id: simId, data: null, error: errorText(e) }); });
    return () => { live = false; };
  }, [simId, nonce]);
  const current = state.id === simId;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: !!simId && (!current || (!state.data && !state.error)),
    reload: () => setNonce((n) => n + 1),
  };
}

/** The recorded network view at the clock's current whole hour. */
export function usePlaybackView(clock: Clock, data: Loaded | null) {
  const hour = useClock(clock, (c) => Math.floor(c.time + 1e-6));
  const legsBy = useMemo(() => (data ? indexLegs(data.pb.ambulance_legs) : new Map()), [data]);
  const views = useMemo(() => (data ? data.pb.frames.map((f) => withDerived(viewAt(data.base, f))) : []), [data]);
  useEffect(() => { if (data) clock.setMax(data.pb.duration); }, [clock, data]);
  const view = views.length ? views[Math.min(views.length - 1, hour)] : null;
  return { hour, view, views, legsBy };
}

/** Ambulances busy at the clock's current minute, from the trip log. */
export function useBusyAmbulances(clock: Clock, legsBy: Map<string, Leg[]> | null | undefined) {
  const minute = useClock(clock, (c) => Math.floor(c.time * 60));
  return useMemo(() => (legsBy ? busyAt(minute / 60, legsBy) : null), [minute, legsBy]);
}

"use client";

import {
  AlertTriangle, Building2, CloudLightning, CloudRain, CloudSun, ExternalLink, Flame, Mountain, Package, Plug, Radio, Route, ShieldAlert,
  ThermometerSun, Truck, Waves, Wind,
} from "lucide-react";
import Link from "next/link";
import { ReactNode } from "react";
import { age, clock, EFFECT_LABEL, EXPOSURE, Figure, HORIZONS, Impact, NATURE, RISK, SEVERITY, Source, Threat, when } from "@/lib/intel";
import { Advanced } from "@/lib/view-mode";
import { cx } from "./ui";

export const SUBTYPE_ICON: Record<string, typeof Flame> = {
  heat: ThermometerSun, heavy_rain: CloudRain, intense_rain: CloudRain, strong_wind: Wind, flood_indicator: Waves, flood: Waves,
  air_quality: CloudSun, cyclone: CloudLightning, severe_storm: CloudLightning, earthquake: Mountain, wildfire: Flame, landslide: Mountain,
  volcano: Mountain, drought: ThermometerSun, road_incident: Route, road_closure: Route, power_outage: Plug, water_supply: Waves,
  communications: Radio, facility_capacity: Building2, depot_failure: Truck, delivery_delay: Truck, inventory_shortage: Package,
};

export function ThreatIcon({ subtype, className }: { subtype: string; className?: string }) {
  const I = SUBTYPE_ICON[subtype] || ShieldAlert;
  return <I className={className || "size-4"} aria-hidden />;
}

export function SeverityTag({ severity }: { severity: Threat["severity"] }) {
  const s = SEVERITY[severity];
  return <span className={cx("inline-flex items-center gap-1.5 text-[12.5px] font-medium", s.ink)}><span className={cx("size-2 rounded-full", s.bar)} aria-hidden />{s.label}</span>;
}

export function NatureTag({ nature }: { nature: Threat["nature"] }) {
  const n = NATURE[nature];
  return (
    <span title={n.note} className={cx("inline-flex h-6 items-center rounded-full border px-2.5 text-[12px] whitespace-nowrap",
      nature === "simulated" ? "border-[rgb(139_92_246/0.45)] text-[#b9a4ff]" : nature === "forecast" ? "border-line-strong text-ink-2" : "border-line text-ink-2")}>
      {n.label}
    </span>
  );
}

export function RiskTag({ risk }: { risk: Threat["risk"] }) {
  return <span className={cx("text-[13px] font-medium", RISK[risk.level].ink)}>{RISK[risk.level].label}</span>;
}

/** Where the information came from, and how old it is. */
export function SourceLine({ sources, freshness, className }: { sources: Source[]; freshness?: Threat["freshness"]; className?: string }) {
  return (
    <p className={cx("text-[12.5px] leading-relaxed text-ink-3", className)}>
      Source: {sources.map((s, i) => (
        <span key={i}>{i > 0 && ", "}{s.url ? <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-ink-2 hover:text-accent">{s.name}<ExternalLink className="size-3" aria-hidden /></a> : <span className="text-ink-2">{s.name}</span>}</span>
      ))}
      {freshness && <> · updated {age(freshness.age_minutes)}{freshness.state !== "fresh" && <span className="text-warn-ink"> ({freshness.state === "stale" ? "may be out of date" : "out of date"})</span>}</>}
    </p>
  );
}

/** One row in a threat list. */
export function ThreatRow({ t, onOpen, active, action }: { t: Threat; onOpen?: () => void; active?: boolean; action?: ReactNode }) {
  const exp = t.exposure;
  const hospitals = exp.summary.hospital?.inside || 0;
  return (
    <div className={cx("relative flex gap-4 overflow-hidden rounded-2xl border bg-surface p-4 pl-5 transition-colors", active ? "border-accent" : "border-line hover:border-line-strong")}>
      <span className={cx("absolute inset-y-0 left-0 w-1", SEVERITY[t.severity].bar)} aria-hidden />
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2"><ThreatIcon subtype={t.subtype} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SeverityTag severity={t.severity} />
          <NatureTag nature={t.nature} />
          <RiskTag risk={t.risk} />
        </div>
        {onOpen ? (
          <button onClick={onOpen} className="mt-1.5 block text-left text-[16px] leading-snug font-semibold text-ink hover:text-accent">{t.title}</button>
        ) : <div className="mt-1.5 text-[16px] leading-snug font-semibold text-ink">{t.title}</div>}
        <p className="mt-1 text-[13.5px] text-ink-2">
          {t.status === "active" ? "Happening now" : t.status === "forecast" ? `Starts ${when(t.starts_at)}` : t.status === "monitoring" ? "Being watched" : "Ended"}
          {" · "}
          {exp.in_region
            ? `${hospitals} hospital${hospitals === 1 ? "" : "s"} and ${exp.zones_exposed.length} district${exp.zones_exposed.length === 1 ? "" : "s"} in the affected area`
            : exp.distance_to_network_km != null ? `${Math.round(exp.distance_to_network_km).toLocaleString("en-GB")} km from the network` : "outside the network"}
        </p>
        <SourceLine sources={t.sources} freshness={t.freshness} className="mt-1" />
      </div>
      {action && <div className="flex shrink-0 items-start">{action}</div>}
    </div>
  );
}

export function HorizonPicker({ value, onChange }: { value: number; onChange: (h: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Forecast period" className="flex h-9 items-center rounded-xl border border-line bg-surface-2 p-0.5">
      {HORIZONS.map((h) => (
        <button key={h} role="radio" aria-checked={value === h} onClick={() => onChange(h)}
          className={cx("num h-full rounded-[10px] px-3 text-[13px] transition-colors", value === h ? "bg-surface-3 text-ink" : "text-ink-3 hover:text-ink")}>
          {h} h
        </button>
      ))}
    </div>
  );
}

function fig(f: Figure) {
  return typeof f.value === "number" ? `${f.value.toLocaleString("en-GB")}${f.unit && f.unit !== "patients" && f.unit !== "beds" && f.unit !== "hospitals" ? ` ${f.unit}` : ""}` : String(f.value);
}

/** The estimated impact within a forecast period. */
export function ImpactBlock({ impact }: { impact: Impact }) {
  if (!impact.effects.length || impact.hours_in_window <= 0) {
    return <p className="text-[14px] text-ink-2">{impact.headline}</p>;
  }
  return (
    <div>
      <p className="text-[14px] text-ink-2">{impact.headline}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {impact.figures.map((f, i) => (
          <div key={i} className="rounded-xl border border-line bg-surface-2 px-4 py-3">
            <dt className="text-[12.5px] text-ink-3">{f.label}</dt>
            <dd className="display num mt-1 text-[28px] text-ink">{fig(f)}</dd>
            <Advanced><dd className="mt-1 text-[11.5px] leading-snug text-ink-3">{f.how}</dd></Advanced>
          </div>
        ))}
      </dl>
      <Advanced>
        <div className="mt-3 rounded-xl border border-line px-4 py-3 text-[12.5px] text-ink-3">
          <div className="font-medium text-ink-2">Simulation effects</div>
          <ul className="mt-1 space-y-0.5">
            {impact.effects.map((e, i) => (
              <li key={i} className="num">{e.type} → {e.targets.join(", ")} {e.severity != null ? `severity ${e.severity}` : `× ${e.demand_multiplier}`}</li>
            ))}
          </ul>
          <div className="mt-2 font-medium text-ink-2">Assumptions</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">{impact.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </div>
      </Advanced>
    </div>
  );
}

/** Facilities in the affected area, with distances. */
export function ExposureList({ t, limit = 8 }: { t: Threat; limit?: number }) {
  const rows = [...t.exposure.hospitals, ...t.exposure.depots].filter((r) => r.class !== "outside").slice(0, limit);
  const zones = t.exposure.zones.filter((z) => z.class !== "outside");
  if (!rows.length && !zones.length) {
    const nearest = t.exposure.hospitals[0];
    return <p className="text-[14px] text-ink-2">No facility is in or near the affected area.{nearest?.distance_km != null && ` Nearest hospital: ${nearest.name}, ${nearest.distance_km.toLocaleString("en-GB")} km away.`}</p>;
  }
  return (
    <div>
      {rows.length > 0 && (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2.5 text-[14px]">
              {r.kind === "depot" ? <Truck className="size-4 text-ink-3" aria-hidden /> : <Building2 className="size-4 text-ink-3" aria-hidden />}
              <span className="min-w-0 flex-1 truncate text-ink">{r.name}</span>
              {r.distance_km != null && t.geometry.type !== "Zones" && t.geometry.type !== "Entities" && <span className="num text-[13px] text-ink-2">{r.distance_km.toLocaleString("en-GB")} km</span>}
              <span className={cx("w-36 text-right text-[13px]", EXPOSURE[r.class].ink)}>{EXPOSURE[r.class].label}</span>
            </li>
          ))}
        </ul>
      )}
      {zones.length > 0 && (
        <p className="mt-3 text-[13.5px] text-ink-2">
          Districts: {zones.map((z) => z.name).join(", ")} · about <span className="num text-ink">{t.exposure.population_exposed.toLocaleString("en-GB")}</span> people (synthetic population)
        </p>
      )}
      <Advanced><p className="mt-2 text-[12px] text-ink-3">{t.exposure.method} {t.exposure.coordinates_note}</p></Advanced>
    </div>
  );
}

/** Everything about one threat: when, where, what it could do, what to do. */
export function ThreatDetail({ t, horizon = 24, footer }: { t: Threat; horizon?: number; footer?: ReactNode }) {
  const imp = t.impact[String(horizon)];
  return (
    <div className="flex flex-col gap-7">
      <div>
        <div className="flex flex-wrap items-center gap-3"><SeverityTag severity={t.severity} /><NatureTag nature={t.nature} /><RiskTag risk={t.risk} /></div>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{t.summary}</p>
        {t.disclaimer && <p className="mt-3 flex gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />{t.disclaimer}</p>}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-[13.5px]">
          <div><dt className="text-ink-3">Starts</dt><dd className="text-ink">{clock(t.starts_at)}</dd></div>
          <div><dt className="text-ink-3">Ends</dt><dd className="text-ink">{t.ends_at ? clock(t.ends_at) : "Not given"}</dd></div>
          <div><dt className="text-ink-3">How sure</dt><dd className="text-ink capitalize">{t.confidence} confidence</dd></div>
          {t.magnitude?.value != null && <div><dt className="text-ink-3">Strength</dt><dd className="text-ink">{t.magnitude.text || `${t.magnitude.value} ${t.magnitude.unit || ""}`}</dd></div>}
        </dl>
      </div>
      <section>
        <h3 className="text-[15px] font-semibold text-ink">Facilities in the affected area</h3>
        <div className="mt-3"><ExposureList t={t} /></div>
      </section>
      {imp && (
        <section>
          <h3 className="text-[15px] font-semibold text-ink">What it could do in the next {horizon} hours</h3>
          <div className="mt-3"><ImpactBlock impact={imp} /></div>
        </section>
      )}
      <section>
        <h3 className="text-[15px] font-semibold text-ink">Recommended actions</h3>
        <ul className="mt-3 space-y-2">
          {t.actions.map((a, i) => <li key={i} className="flex gap-3 text-[14px] text-ink-2"><span className="num mt-0.5 text-[12px] text-ink-3">{i + 1}</span>{a}</li>)}
        </ul>
      </section>
      <section className="border-t border-line pt-4">
        <SourceLine sources={t.sources} freshness={t.freshness} />
        <p className="mt-1 text-[12.5px] text-ink-3">{t.data_quality}</p>
        <Advanced>
          <div className="mt-3 rounded-xl border border-line px-4 py-3 text-[12px] text-ink-3">
            <div className="num">id {t.id}{t.merged_ids?.length ? ` · merged ${t.merged_ids.join(", ")}` : ""}</div>
            <div className="mt-1">Risk {t.risk.score} = {t.risk.formula}: {Object.entries(t.risk.factors).map(([k, v]) => `${k} ${v}`).join(", ")}</div>
            {Object.keys(t.details || {}).length > 0 && <pre className="mt-2 max-h-48 overflow-auto text-[11px] whitespace-pre-wrap">{JSON.stringify(t.details, null, 1)}</pre>}
          </div>
        </Advanced>
      </section>
      {footer}
    </div>
  );
}

export function EffectChips({ impact }: { impact: Impact }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {[...new Set(impact.effects.map((e) => e.type))].map((t) => <span key={t} className="rounded-full bg-surface-2 px-2.5 py-0.5 text-[12px] text-ink-2">{EFFECT_LABEL[t] || t}</span>)}
    </span>
  );
}

export function PlanLink({ id, children = "Create a preparedness plan" }: { id: string; children?: ReactNode }) {
  return (
    <Link href={`/prepare?threat=${encodeURIComponent(id)}`} className="inline-flex h-9 items-center gap-2 rounded-xl bg-accent px-4 text-[13.5px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_84%,white)]">
      {children}
    </Link>
  );
}

"use client";

import { Layers } from "lucide-react";
import { useState } from "react";
import { EffectChips, HorizonPicker, ImpactBlock, NatureTag, PlanLink, RiskTag, SeverityTag, SourceLine, ThreatIcon } from "@/components/intel";
import { Empty, ErrorState, Loading, PageHeader } from "@/components/ui";
import { useApi } from "@/lib/hooks";
import { clock, EXPOSURE, Forecast, SEVERITY } from "@/lib/intel";
import { Advanced } from "@/lib/view-mode";
import { cx } from "@/components/ui";

export default function RiskForecasts() {
  const [h, setH] = useState(24);
  const f = useApi<Forecast>(`/api/intelligence/forecast?horizon=${h}`, 120_000);
  const list = f.data?.projections || [];
  const withEffect = list.filter((p) => p.impact.effects.length);

  return (
    <>
      <PageHeader title="Risk Forecasts"
        description="What the network could face over the chosen period, worked out from live forecasts and alerts, the network's synthetic facilities and documented rules."
        actions={<HorizonPicker value={h} onChange={setH} />} />

      {f.error && !f.data ? <ErrorState message={f.error} onRetry={f.reload} /> : !f.data ? <Loading label="Working out risks" /> : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label={`Threats in the next ${h} h`} value={list.length} />
            <Tile label="Expected to affect the network" value={withEffect.length} tone={withEffect.length ? "warn" : undefined} />
            <Tile label="Extra patients expected" value={withEffect.reduce((a, p) => a + (p.impact.extra_patients || 0), 0)} />
            <Tile label="Usable beds at risk" value={withEffect.reduce((a, p) => a + (p.impact.beds_lost || 0), 0)} />
          </dl>

          {f.data.compound && (
            <section className="mt-6 flex flex-wrap items-start gap-4 rounded-2xl border border-[rgb(242_84_91/0.4)] bg-surface p-5">
              <Layers className="mt-1 size-5 shrink-0 text-crit-ink" aria-hidden />
              <div className="min-w-0 flex-1">
                <h2 className="text-[17px] font-semibold text-ink">{f.data.compound.threat_ids.length} threats overlap: a compound emergency is possible</h2>
                <p className="mt-1 text-[14px] text-ink-2">{f.data.compound.titles.join(" · ")}</p>
                <p className="mt-2 text-[13.5px] text-ink-2">
                  Together: about <span className="num text-ink">{f.data.compound.extra_patients}</span> extra patients,
                  {" "}<span className="num text-ink">{f.data.compound.beds_lost}</span> usable beds lost
                  {f.data.compound.max_added_trip_minutes ? <>, ambulance trips up to <span className="num text-ink">{f.data.compound.max_added_trip_minutes}</span> min longer</> : null}.
                </p>
                <p className="mt-1 text-[12.5px] text-ink-3">{f.data.compound.note}</p>
              </div>
              <PlanLink id={f.data.compound.threat_ids.join(",")}>Plan for all of them</PlanLink>
            </section>
          )}

          <div className="mt-6 flex flex-col gap-4">
            {list.length === 0 ? (
              <Empty title={`No threat falls inside the next ${h} hours`}>Try a longer period, or add a simulated disruption from Emergency Monitoring.</Empty>
            ) : list.map((p) => (
              <article key={p.threat_id} className="relative overflow-hidden rounded-2xl border border-line bg-surface p-5 pl-6">
                <span className={cx("absolute inset-y-0 left-0 w-1", SEVERITY[p.severity].bar)} aria-hidden />
                <div className="flex flex-wrap items-start gap-4">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2"><ThreatIcon subtype={p.subtype} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-3"><SeverityTag severity={p.severity} /><NatureTag nature={p.nature} /><RiskTag risk={p.risk} /></div>
                    <h2 className="mt-1.5 text-[18px] leading-snug font-semibold text-ink">{p.title}</h2>
                    <p className="mt-1 text-[13.5px] text-ink-2">{clock(p.period.from)} to {clock(p.period.to)} · {p.confidence} confidence</p>
                  </div>
                  {p.impact.effects.length > 0 && <PlanLink id={p.threat_id}>Plan</PlanLink>}
                </div>
                <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
                  <div>
                    <h3 className="text-[13px] text-ink-3">Estimated effect</h3>
                    <div className="mt-2"><ImpactBlock impact={p.impact} /></div>
                    {p.impact.effects.length > 0 && <div className="mt-3"><EffectChips impact={p.impact} /></div>}
                  </div>
                  <div>
                    <h3 className="text-[13px] text-ink-3">Affected area</h3>
                    <p className="mt-2 text-[14px] text-ink-2">
                      {p.area.zones.length ? <>{p.area.zones.join(", ")} · about <span className="num text-ink">{p.area.population.toLocaleString("en-GB")}</span> people</> : "No district in the affected area."}
                    </p>
                    {p.facilities.length > 0 && (
                      <ul className="mt-2 text-[13.5px]">
                        {p.facilities.slice(0, 5).map((x) => <li key={x.id} className="flex justify-between gap-3 py-0.5"><span className="truncate text-ink">{x.name}</span><span className={EXPOSURE[x.class].ink}>{EXPOSURE[x.class].label}</span></li>)}
                      </ul>
                    )}
                    <h3 className="mt-4 text-[13px] text-ink-3">What to do</h3>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-[13.5px] text-ink-2">{p.actions.slice(0, 3).map((a) => <li key={a}>{a}</li>)}</ul>
                  </div>
                </div>
                <SourceLine sources={p.sources} className="mt-4 border-t border-line pt-3" />
                {p.disclaimer && <p className="mt-1 text-[12.5px] text-ink-3">{p.disclaimer}</p>}
                <Advanced>
                  <p className="mt-2 text-[12px] text-ink-3">
                    Risk {p.risk.score} ({p.risk.formula}): {Object.entries(p.risk_factors).map(([k, v]) => `${k} ${v}`).join(", ")}. {p.data_quality}
                  </p>
                </Advanced>
              </article>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-5 py-4">
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd className={cx("display num mt-1 text-[36px]", tone ? "text-warn-ink" : "text-ink")}>{value.toLocaleString("en-GB")}</dd>
    </div>
  );
}

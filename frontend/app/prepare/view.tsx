"use client";

import { ArrowLeft, ArrowRight, Check, ShieldCheck, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ExposureList, HorizonPicker, ImpactBlock, NatureTag, SeverityTag, SourceLine, ThreatIcon } from "@/components/intel";
import { DEFAULT_FILTERS } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Button, cx, Empty, ErrorState, Loading, PageHeader } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { clock, EFFECT_LABEL, Proposal, Threat, threatFeatures } from "@/lib/intel";
import type { NetworkView } from "@/lib/types";
import { Advanced } from "@/lib/view-mode";

const STEPS = ["Choose the threat", "Affected locations", "Time period", "Expected impact", "Recommended actions", "Approve and run"];

export default function Planner() {
  const params = useSearchParams();
  const router = useRouter();
  const threats = useApi<{ threats: Threat[] }>("/api/intelligence/threats");
  const pending = useApi<Proposal[]>("/api/intelligence/proposals?status=awaiting_approval");
  const net = useApi<NetworkView>("/api/network?view=initial");
  const [step, setStep] = useState(0);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [horizon, setHorizon] = useState(48);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Arriving with ?threat=a,b preselects; ?proposal=id opens a waiting proposal at the approval step.
  const preset = params.get("threat");
  const presetProposal = params.get("proposal");
  useEffect(() => {
    if (!presetProposal) return;
    api.get<Proposal>(`/api/intelligence/proposals/${presetProposal}`).then((p) => {
      setProposal(p); setChosen(p.threat_ids); setHorizon(p.horizon_hours); setStep(5);
    }, () => {});
  }, [presetProposal]);

  const candidates = useMemo(() => (threats.data?.threats || []).filter((t) => t.exposure.in_region || t.nature === "simulated"), [threats.data]);
  const ids = chosen ?? (preset ? preset.split(",").filter((id) => candidates.some((t) => t.id === id)) : []);
  const sel = candidates.filter((t) => ids.includes(t.id));
  const hazards = useMemo(() => (net.data && sel.length ? threatFeatures(sel, net.data) : null), [net.data, sel]);
  const toggle = (id: string) => { setChosen(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]); setProposal(null); };

  const propose = async () => {
    setBusy(true); setError(null);
    try {
      setProposal(await api.post<Proposal>("/api/intelligence/proposals", { threat_ids: ids, horizon_hours: horizon }));
      setStep(4);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const approve = async () => {
    if (!proposal) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ scenario: { id: string } }>(`/api/intelligence/proposals/${proposal.id}/approve`);
      const ex = await api.post<{ id: string }>("/api/exercises", { scenario_id: r.scenario.id });
      router.push(`/mission?exercise=${ex.id}`);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const reject = async () => {
    if (!proposal) return;
    await api.post(`/api/intelligence/proposals/${proposal.id}/reject`).catch(() => {});
    setProposal(null); setStep(0); pending.reload();
  };

  const next = () => {
    setError(null);
    if (step === 3) { propose(); return; }
    setStep((s) => Math.min(5, s + 1));
  };
  const canNext = step === 0 ? ids.length > 0 : step === 3 ? sel.some((t) => t.impact[String(horizon)]?.effects.length) : true;

  return (
    <>
      <PageHeader title="Preparedness Planner" description="Turn a detected threat into a tested plan. Nothing runs until you approve it." />

      {(pending.data?.length || 0) > 0 && step === 0 && (
        <section className="mb-6 rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-[15px] font-semibold text-ink">Waiting for your approval</h2>
          <ul className="mt-3 divide-y divide-line">
            {pending.data!.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[14px]">
                <span className="min-w-0 flex-1 truncate text-ink">{p.name}<span className="block truncate text-[12.5px] text-ink-3">{p.threat_titles.join(" · ")} · next {p.horizon_hours} h</span></span>
                <Button size="sm" onClick={() => { setProposal(p); setChosen(p.threat_ids); setHorizon(p.horizon_hours); setStep(5); }}>Review</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ol className="mb-8 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button disabled={i > step} onClick={() => setStep(i)} aria-current={i === step ? "step" : undefined}
              className={cx("flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13.5px] transition-colors",
                i === step ? "border-accent bg-accent/15 text-ink" : i < step ? "border-line text-ink-2 hover:border-line-strong" : "border-line text-ink-3 opacity-60")}>
              <span className={cx("num flex size-5 items-center justify-center rounded-full text-[11.5px]", i < step ? "bg-ok-ink/20 text-ok-ink" : "bg-surface-3")}>{i < step ? <Check className="size-3" /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>

      {threats.error && !threats.data ? <ErrorState message={threats.error} onRetry={threats.reload} /> : !threats.data ? <Loading label="Loading threats" /> : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <section className="min-w-0">
            {step === 0 && (
              candidates.length === 0 ? (
                <Empty title="No threat to plan for">Nothing detected is in or near the network. You can add a simulated disruption in Emergency Monitoring, or build a scenario by hand.</Empty>
              ) : (
                <>
                  <h2 className="display text-[28px]">Which threat are you preparing for?</h2>
                  <p className="mt-1 text-[14px] text-ink-2">Choose one, or several to plan for them together.</p>
                  <ul className="mt-5 flex flex-col gap-2">
                    {candidates.map((t) => {
                      const on = ids.includes(t.id);
                      return (
                        <li key={t.id}>
                          <button onClick={() => toggle(t.id)} aria-pressed={on}
                            className={cx("flex w-full items-start gap-4 rounded-2xl border p-4 text-left transition-colors", on ? "border-accent bg-accent/10" : "border-line bg-surface hover:border-line-strong")}>
                            <span className={cx("mt-1 flex size-5 shrink-0 items-center justify-center rounded-md border", on ? "border-accent bg-accent text-[var(--accent-ink)]" : "border-line-strong")}>{on && <Check className="size-3.5" />}</span>
                            <ThreatIcon subtype={t.subtype} className="mt-1 size-4 shrink-0 text-ink-3" />
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-3"><SeverityTag severity={t.severity} /><NatureTag nature={t.nature} /></span>
                              <span className="mt-1 block text-[15.5px] font-semibold text-ink">{t.title}</span>
                              <span className="mt-0.5 block text-[13px] text-ink-2">{clock(t.starts_at)}{t.ends_at ? ` to ${clock(t.ends_at)}` : ""}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )
            )}
            {step === 1 && (
              <>
                <h2 className="display text-[28px]">Who and what is in the affected area</h2>
                <div className="mt-5 flex flex-col gap-6">
                  {sel.map((t) => (
                    <div key={t.id} className="rounded-2xl border border-line bg-surface p-5">
                      <h3 className="text-[15.5px] font-semibold text-ink">{t.title}</h3>
                      <div className="mt-3"><ExposureList t={t} limit={12} /></div>
                    </div>
                  ))}
                </div>
              </>
            )}
            {step === 2 && (
              <>
                <h2 className="display text-[28px]">How far ahead should the plan look?</h2>
                <p className="mt-1 text-[14px] text-ink-2">The simulation covers this period from now, plus a day to show recovery.</p>
                <div className="mt-5"><HorizonPicker value={horizon} onChange={(h) => { setHorizon(h); setProposal(null); }} /></div>
                <ul className="mt-5 space-y-2">
                  {sel.map((t) => {
                    const imp = t.impact[String(horizon)];
                    return (
                      <li key={t.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[14px]">
                        <span className="truncate text-ink">{t.title}</span>
                        <span className={imp?.hours_in_window ? "text-ink-2" : "text-ink-3"}>{imp?.hours_in_window ? `${imp.hours_in_window} h inside this period` : "Outside this period"}</span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {step === 3 && (
              <>
                <h2 className="display text-[28px]">What could happen in the next {horizon} hours</h2>
                <div className="mt-5 flex flex-col gap-5">
                  {sel.map((t) => (
                    <div key={t.id} className="rounded-2xl border border-line bg-surface p-5">
                      <h3 className="text-[15.5px] font-semibold text-ink">{t.title}</h3>
                      <div className="mt-3"><ImpactBlock impact={t.impact[String(horizon)]} /></div>
                      <SourceLine sources={t.sources} freshness={t.freshness} className="mt-3" />
                    </div>
                  ))}
                </div>
                {!canNext && <p className="mt-4 text-[14px] text-warn-ink">None of the chosen threats affects the network in this period, so there is nothing to simulate. Try a longer period.</p>}
              </>
            )}
            {step === 4 && proposal && (
              <>
                <h2 className="display text-[28px]">Recommended actions</h2>
                <ul className="mt-5 space-y-2.5">
                  {proposal.actions.map((a, i) => <li key={a} className="flex gap-3 text-[15px] text-ink-2"><span className="num mt-0.5 text-[12.5px] text-ink-3">{i + 1}</span>{a}</li>)}
                </ul>
                <h3 className="mt-8 text-[17px] font-semibold text-ink">The emergency TWINCARE will simulate</h3>
                <p className="mt-1 text-[14px] text-ink-2">The Red Team will look for weak points under these conditions; the Blue Team will propose fixes and test them.</p>
                <ul className="mt-4 divide-y divide-line border-y border-line">
                  {proposal.scenario.disruption_events.map((e, i) => (
                    <li key={i} className="py-2.5 text-[14px]">
                      <span className="text-ink">{EFFECT_LABEL[e.type] || e.type}</span>
                      <span className="text-ink-2"> · {e.targets.length} place{e.targets.length === 1 ? "" : "s"} · from hour {e.start_hour} for {e.duration_hours} h</span>
                      <Advanced><span className="num block text-[12px] text-ink-3">{e.type} {e.targets.join(", ")} {e.severity != null ? `severity ${e.severity}` : `× ${e.demand_multiplier}`}</span></Advanced>
                    </li>
                  ))}
                </ul>
                {proposal.skipped.length > 0 && <p className="mt-3 text-[13px] text-ink-3">Left out: {proposal.skipped.join(" ")}</p>}
              </>
            )}
            {step === 5 && proposal && (
              <>
                <h2 className="display text-[28px]">Approve and run</h2>
                <p className="mt-2 text-[15px] text-ink-2">
                  Approving saves <span className="text-ink">{proposal.scenario.name}</span> as an emergency scenario and starts a simulation of the next {proposal.horizon_hours} hours.
                  The AI agents then find problems, propose fixes, and the fixes are tested on the same night.
                </p>
                <dl className="mt-5 grid grid-cols-2 gap-3 text-[14px]">
                  <div className="rounded-xl bg-surface px-4 py-3"><dt className="text-ink-3">Threats</dt><dd className="text-ink">{proposal.threat_titles.length}</dd></div>
                  <div className="rounded-xl bg-surface px-4 py-3"><dt className="text-ink-3">Simulated hours</dt><dd className="num text-ink">{proposal.scenario.simulation_duration}</dd></div>
                </dl>
                {!proposal.validation.valid && <div className="mt-4"><ErrorState message={`The proposed scenario failed validation: ${proposal.validation.errors.join(" ")}`} /></div>}
                {proposal.status !== "awaiting_approval" && <p className="mt-4 text-[14px] text-warn-ink">This proposal was already {proposal.status.replace("_", " ")}.</p>}
                <div className="mt-6 flex flex-wrap gap-3">
                  <Button variant="primary" onClick={approve} pending={busy} disabled={!proposal.validation.valid || proposal.status !== "awaiting_approval"} icon={<ShieldCheck className="size-4" />}>Approve and run simulation</Button>
                  <Button onClick={reject} disabled={proposal.status !== "awaiting_approval"} icon={<X className="size-4" />}>Reject</Button>
                </div>
                <Advanced>
                  <pre className="mt-6 max-h-72 overflow-auto rounded-xl border border-line p-3 text-[11.5px] text-ink-3">{JSON.stringify(proposal.scenario, null, 1)}</pre>
                </Advanced>
              </>
            )}
            {error && <div className="mt-5"><ErrorState message={error} /></div>}
            <div className="mt-8 flex items-center gap-3">
              {step > 0 && <Button onClick={() => setStep((s) => s - 1)} icon={<ArrowLeft className="size-4" />}>Back</Button>}
              {step < 5 && (step !== 4 || proposal) && (step === 0 ? candidates.length > 0 : true) && (
                <Button variant="primary" onClick={next} pending={busy} disabled={!canNext} icon={<ArrowRight className="size-4" />}>{step === 3 ? "See recommended actions" : step === 4 ? "Continue to approval" : "Continue"}</Button>
              )}
            </div>
          </section>
          <section aria-label="Map" className="relative h-[620px] overflow-hidden rounded-2xl border border-line bg-[var(--map-bg)] xl:sticky xl:top-20">
            {net.data && <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact hazards={hazards} className="absolute! inset-0 h-full w-full" />}
          </section>
        </div>
      )}
    </>
  );
}

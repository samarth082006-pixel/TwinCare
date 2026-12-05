import type { Metadata } from "next";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Documentation" };

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "journey", title: "Getting started",
    body: (
      <ol className="list-decimal space-y-1 pl-5">
        <li>Emergency Scenarios: pick a template (for example Heatwave) and adjust the disruptions, or let the Red Team design an emergency.</li>
        <li>Start a Red / Blue exercise. The Red Team lists what went wrong in the emergency; the Blue Team proposes fixes. Choose the fixes to test and compare before and after.</li>
        <li>Or run a scenario once and watch it in Live Situation: scrub through simulated hours and select places to see why their status changed.</li>
        <li>Compare Response Plans: repeat a scenario many times to compare strategies; generate a report from the results.</li>
        <li>Intelligence Reports: read, print, or export CSV/JSON. Reports persist across refreshes.</li>
      </ol>
    ),
  },
  {
    id: "simulation", title: "Simulation model",
    body: (
      <>
        <p>Discrete-event simulation (SimPy) in hours. Demand arrives per zone as a Poisson process with a diurnal profile; all demand for a seed is generated up front so every strategy faces identical arrivals (common random numbers).</p>
        <p className="mt-2">A hospital admits a patient only if it has a usable bed, staff within the patients-per-staff ratio, ICU room for critical cases, intake capacity this hour, and supplies. Otherwise the patient waits or is redirected (at most three redirects). Supplies are delivered from depots every 8 hours.</p>
        <p className="mt-2">Cascades are recorded, not scripted: each propagation record names its cause (disruption, under-delivery, supply shortage, demand redirect, overload from redirects, access loss) and its depth in the chain.</p>
      </>
    ),
  },
  {
    id: "status", title: "Network status levels",
    body: (
      <ul className="list-disc space-y-1 pl-5">
        <li><b>Normal</b>: no facility critical, no shortages, no unmet demand.</li>
        <li><b>Under pressure</b>: 3+ facilities at or above 90% occupancy, any supply shortage, waiting queue above 10, or some unmet demand.</li>
        <li><b>Critical</b>: 2+ facilities critical or offline, or at least 10% of demand unmet over the last 6 hours.</li>
        <li><b>Recovering</b>: back within normal thresholds after a period of pressure.</li>
      </ul>
    ),
  },
  {
    id: "strategies", title: "Strategies",
    body: (
      <ul className="list-disc space-y-1 pl-5">
        <li><b>Independent baseline</b>: patients go to the nearest eligible hospital; each hospital is resupplied only by its own depot.</li>
        <li><b>Coordinated optimisation</b>: every 4 hours a linear programme (OR-Tools GLOP) assigns expected demand to hospitals with quotas and reservations; supplies are allocated across depots.</li>
        <li><b>Equity-aware optimisation</b>: as coordinated, with demand weighted by zone vulnerability and a penalty on the gap between the best- and worst-served zones.</li>
      </ul>
    ),
  },
  {
    id: "objective", title: "Optimisation objective",
    body: (
      <>
        <pre className="overflow-x-auto rounded border border-line bg-surface-2 p-3 text-[13px]">minimise  α·Σ w_z (2·u_crit + u_gen) + β·Σ travel·x + γ·Σ cost_h·x + δ·D</pre>
        <p className="mt-2">Subject to zone demand, facility capacity (beds, staff, intake, supplies), critical capacity, eligibility and route availability, ambulance hours and non-negativity. Defaults: α = 10, β = 0.02, γ = 0.5; equity adds δ = 25 and vulnerability weight λ = 1.5. Every solution is re-checked by an independent validator. With &ldquo;require full coverage&rdquo;, impossible problems are reported as infeasible.</p>
      </>
    ),
  },
  {
    id: "agents", title: "Red Team and Blue Team",
    body: (
      <>
        <p>The Red Team reads the emergency run, in which every hospital works on its own, and lists the problems it finds: hospitals over safe capacity or short of staff or supplies, areas where patients could not be admitted or no ambulance was free, roads cut off, and failures that spread from one facility to another. Each problem carries the number it was found with.</p>
        <p className="mt-2">The Blue Team proposes fixes for those problems: coordinating admissions across hospitals, surge beds, moving staff or ambulances, and sharing supplies. Fixes must stay within fixed safety limits (surge beds at most 15% of a hospital&apos;s beds, at most 10% of a hospital&apos;s staff moved, at most 6 ambulances moved); a fix outside them is rejected, never trimmed to fit.</p>
        <p className="mt-2">When you test the fixes, the same emergency runs again with the same random events, and every problem is measured again the same way. Whether a problem was solved is decided by that measurement, not by the teams.</p>
      </>
    ),
  },
  {
    id: "metrics", title: "Metrics",
    body: (
      <ul className="list-disc space-y-1 pl-5">
        <li><b>Unmet demand</b>: synthetic demand units not admitted within the maximum wait of 8 simulated hours. Demand still waiting at the horizon is censored and excluded.</li>
        <li><b>Average wait</b>: arrival to admission in simulated hours, over admitted demand, including ambulance wait and travel.</li>
        <li><b>Overload / shortage hours</b>: facility-hours at or above 90% of effective beds / with any resource below 25% of par.</li>
        <li><b>Recovery time</b>: hours after the last disruption ends until, for 3 consecutive hours, no facility is critical, offline or short; at most two are above safe occupancy; network occupancy is below 85%; no demand goes unmet; and the waiting queue is at most 10. Censored if never reached.</li>
        <li><b>Access disparity</b>: highest minus lowest zone unmet share, over zones with at least 10 resolved demand units (percentage points).</li>
        <li><b>Vulnerable gap</b>: unmet share in the most vulnerable third of zones minus the share in the other zones.</li>
      </ul>
    ),
  },
  {
    id: "stats", title: "Statistics",
    body: <p>Each experiment trial runs every condition on the same seed (paired). Summaries report mean, median, standard deviation, min, max and a 95% t-interval. Paired differences against the baseline use a two-sided Wilcoxon signed-rank test when there are at least 6 trials. p-values are not corrected for multiple comparisons.</p>,
  },
  {
    id: "api", title: "API",
    body: <p>The backend serves interactive OpenAPI documentation at <code>/docs</code> on the API host. Errors use the shape <code>{"{ error: { code, message, details } }"}</code>. Long jobs (simulations, experiments, Red Team search) stream progress as server-sent events.</p>,
  },
];

export default function Docs() {
  return (
    <>
      <PageHeader title="Documentation" description="How the model works, what each number means, and how to run the research workflow." />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_1fr]">
        <nav aria-label="Documentation sections" className="lg:sticky lg:top-20 lg:self-start">
          <ul className="space-y-1 text-[13px]">{SECTIONS.map((s) => <li key={s.id}><a className="text-ink-2 hover:text-accent" href={`#${s.id}`}>{s.title}</a></li>)}</ul>
        </nav>
        <div className="flex max-w-3xl flex-col gap-4">
          {SECTIONS.map((s) => (
            <div key={s.id} id={s.id} className="scroll-mt-20"><Card title={s.title}><div className="text-[14px] leading-relaxed text-ink-2">{s.body}</div></Card></div>
          ))}
        </div>
      </div>
    </>
  );
}

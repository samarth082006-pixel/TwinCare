import type { Metadata } from "next";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "About" };

export default function About() {
  return (
    <>
      <PageHeader title="About TWINCARE" description="Healthcare Infrastructure Digital Twin and AI-Powered Resilience Intelligence Platform. A research prototype built for the I-SHC hackathon." />
      <div className="grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="What it is">
          <p className="text-[14px] text-ink-2">TWINCARE models a synthetic healthcare network over real Bengaluru neighbourhoods (8 hospitals, 15 population zones, 20 ambulances, 2 supply depots) and lets researchers stress it with disruptions, watch failures propagate, and compare coordination strategies under controlled, reproducible conditions.</p>
        </Card>
        <Card title="What it is not">
          <ul className="list-disc space-y-1 pl-5 text-[14px] text-ink-2">
            <li>Not a clinical or operational decision system, and not clinically validated.</li>
            <li>Not calibrated to any real region, hospital or population. All data is synthetic.</li>
            <li>Results are evidence about the model, not predictions about real systems.</li>
            <li>No environmental or cost benefit is claimed: neither is modelled.</li>
          </ul>
        </Card>
        <Card title="Research questions">
          <ul className="space-y-2 text-[14px] text-ink-2">
            <li><b className="text-ink">H1</b> Coordinated optimisation reduces patients not admitted and recovery time compared with independent operation.</li>
            <li><b className="text-ink">H2</b> Equity-aware optimisation reduces access disparity with at most a small loss of efficiency.</li>
            <li><b className="text-ink">H3</b> Compound disruptions cause more harm than the sum of their individual components.</li>
          </ul>
        </Card>
        <Card title="Built with">
          <p className="text-[14px] text-ink-2">FastAPI, SimPy, NetworkX, OR-Tools, LangGraph and Pydantic on the backend; Next.js, TypeScript, Tailwind CSS, Framer Motion, Recharts, Lucide and MapLibre on the frontend. Every displayed number comes from the simulation engine or the optimiser; language models never generate numbers, cascades or actions.</p>
        </Card>
      </div>
    </>
  );
}

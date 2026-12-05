"use client";

import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button, Card, ConfirmDialog, ErrorState, KV, Loading, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { api, API_URL, errorText } from "@/lib/api";
import { when } from "@/lib/format";
import { useTwin } from "@/lib/twin-context";

export default function Settings() {
  const { health, healthError, overview, reloadOverview } = useTwin();
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const reset = async () => {
    setConfirm(false);
    try {
      await api.post("/api/network/reset");
      setMsg("The digital twin now shows the initial network state.");
      reloadOverview();
    } catch (e) {
      setErr(errorText(e));
    }
  };

  return (
    <>
      <PageHeader title="System Settings" description="Connection, model versions and runtime configuration. Secrets are configured on the server through environment variables and are never shown here." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Backend connection">
          {healthError ? <ErrorState message={`${healthError} (API at ${API_URL})`} /> : !health ? <Loading /> : (
            <KV rows={[
              ["API base URL", API_URL], ["Status", <StatusBadge key="s" status={health.status === "ok" ? "ok" : "degraded"} label={health.status} />],
              ["API version", health.version], ["Database", health.database], ["LP solver (OR-Tools GLOP)", health.solver],
              ["Server time", when(health.time)],
            ]} />
          )}
          <p className="mt-3 text-[12px] text-ink-3">The frontend reads the API address from <code className="text-ink-2">NEXT_PUBLIC_API_URL</code> at build time.</p>
        </Card>
        <Card title="Models and agents">
          {!health ? <Loading /> : (
            <KV rows={[
              ["Simulation model", health.simulation], ["Agent orchestrator", health.agents.orchestrator],
              ["Narrative LLM layer", health.agents.llm], ["LLM model", health.agents.llm_model || "–"],
            ]} />
          )}
          <p className="mt-3 text-[12px] text-ink-3">To enable the optional narrative layer, set <code className="text-ink-2">ANTHROPIC_API_KEY</code> on the backend host. Agents remain deterministic either way; the LLM only rewrites decision records in words.</p>
        </Card>
        <Card title="Stored records">
          {!overview ? <Loading /> : <KV rows={Object.entries(overview.counts).map(([k, v]) => [k.replace(/_/g, " "), v])} />}
        </Card>
        <Card title="Digital twin state">
          <p className="mb-3 text-[13px] text-ink-2">Currently showing: {overview?.active_simulation ? `${overview.active_simulation.scenario_name} (${overview.active_simulation.id})` : "initial network state"}.</p>
          <Button variant="danger" icon={<RotateCcw className="size-4" />} onClick={() => setConfirm(true)} disabled={!overview?.active_simulation}>Reset twin to initial state</Button>
          {msg && <div className="mt-3"><Notice tone="ok">{msg}</Notice></div>}
          {err && <div className="mt-3"><ErrorState message={err} /></div>}
        </Card>
      </div>
      <ConfirmDialog open={confirm} danger title="Reset the digital twin?" confirmLabel="Reset" onCancel={() => setConfirm(false)} onConfirm={reset}
        body="Stored scenarios, simulations, experiments and reports are kept; only the state shown on the dashboard changes." />
    </>
  );
}

"use client";

import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button, Card, ConfirmDialog, ErrorState, KV, Loading, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { api, errorText } from "@/lib/api";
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
      <PageHeader title="Settings" description="Whether the server is connected, what is saved, and what the Live City Map is showing." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Server">
          {healthError ? <ErrorState message={healthError} /> : !health ? <Loading /> : (
            <KV rows={[
              ["Status", <StatusBadge key="s" status={health.status === "ok" ? "ok" : "degraded"} label={health.status === "ok" ? "Connected" : health.status} />],
              ["Version", health.version], ["Last checked", when(health.time)],
            ]} />
          )}
          <p className="mt-3 text-[12px] text-ink-3">The server sleeps when nobody has used it for a while. The first page you open afterwards can take up to a minute while it starts.</p>
        </Card>
        <Card title="Stored records">
          {!overview ? <Loading /> : <KV rows={Object.entries(overview.counts).map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " "), v])} />}
        </Card>
        <Card title="Digital twin state">
          <p className="mb-3 text-[13px] text-ink-2">Currently showing: {overview?.active_simulation ? overview.active_simulation.scenario_name : "initial network state"}.</p>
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

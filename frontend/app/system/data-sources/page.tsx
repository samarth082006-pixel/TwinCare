"use client";

import { ExternalLink, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button, Card, cx, ErrorState, Loading, PageHeader } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { age, minutesSince, Sources } from "@/lib/intel";
import { Advanced } from "@/lib/view-mode";

const STATUS: Record<string, { label: string; ink: string; dot: string }> = {
  ok: { label: "Working", ink: "text-ok-ink", dot: "bg-ok" }, degraded: { label: "Working on a backup source", ink: "text-warn-ink", dot: "bg-warn" },
  error: { label: "Not answering", ink: "text-crit-ink", dot: "bg-crit" }, rate_limited: { label: "Busy (rate limit)", ink: "text-warn-ink", dot: "bg-warn" },
  not_configured: { label: "Needs a key", ink: "text-ink-3", dot: "bg-ink-3" }, offline: { label: "Off (offline mode)", ink: "text-ink-3", dot: "bg-ink-3" },
  on_demand: { label: "Used on request", ink: "text-ink-2", dot: "bg-accent" }, pending: { label: "Not checked yet", ink: "text-ink-3", dot: "bg-ink-3" },
};

export default function DataSources() {
  const s = useApi<Sources>("/api/intelligence/sources", 30000);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => {
    setPending(true); setError(null);
    try { await api.post("/api/intelligence/refresh"); await s.reload(); } catch (e) { setError(errorText(e)); } finally { setPending(false); }
  };
  return (
    <>
      <PageHeader title="Data Sources" description="Where TWINCARE's live information comes from, whether each source is answering, and how fresh its data is. If a source fails, the others and every simulation keep working."
        actions={<Button onClick={refresh} pending={pending} icon={<RefreshCw className="size-4" />}>Check all now</Button>}
        meta={s.data && <span className="text-[13px] text-ink-3">Last check {age(minutesSince(s.data.last_refresh))}{s.data.refresh_minutes > 0 ? `, automatic every ${s.data.refresh_minutes} min` : ", automatic checks off"}</span>} />
      {error && <div className="mb-4"><ErrorState message={error} /></div>}
      {s.error && !s.data ? <ErrorState message={s.error} onRetry={s.reload} /> : !s.data ? <Loading /> : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {s.data.providers.map((p) => {
            const st = STATUS[p.status] || STATUS.pending;
            return (
              <Card key={p.id} title={<span className="flex items-center gap-2">{p.name}{p.homepage && <a href={p.homepage} target="_blank" rel="noreferrer" aria-label={`${p.name} website`} className="text-ink-3 hover:text-accent"><ExternalLink className="size-3.5" /></a>}</span>}
                actions={<span className={cx("flex items-center gap-2 text-[13px]", st.ink)}><span className={cx("size-2 rounded-full", st.dot)} aria-hidden />{st.label}</span>}>
                <p className="text-[13.5px] text-ink-2">{p.covers}</p>
                <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[12.5px] text-ink-3">
                  {p.data_age_minutes !== undefined && <div>Data from {age(p.data_age_minutes)}{p.freshness && p.freshness !== "fresh" ? <span className="text-warn-ink"> ({p.freshness})</span> : null}</div>}
                  {p.records != null && <div>{p.records ? `${p.records} alert${p.records === 1 ? "" : "s"} raised` : "No alerts raised"}</div>}
                  {p.ttl_minutes != null && <div>Rechecked every {p.ttl_minutes >= 60 ? `${p.ttl_minutes / 60} h` : `${p.ttl_minutes} min`}</div>}
                  {p.requires_key && <div>Key: <span className="num">{p.requires_key}</span>{p.configured ? " (set)" : " (not set)"}</div>}
                </dl>
                {(p.error || p.message || p.fallback) && <p className={cx("mt-2 text-[12.5px]", p.error ? "text-crit-ink" : "text-warn-ink")}>{p.error || p.message || p.fallback}</p>}
                <Advanced><p className="num mt-2 text-[11.5px] text-ink-3">{p.id} · category {p.category}{p.latency_ms != null ? ` · ${p.latency_ms} ms` : ""}{p.last_success ? ` · last success ${p.last_success}` : ""}</p></Advanced>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

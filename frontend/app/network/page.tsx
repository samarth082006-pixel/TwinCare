"use client";

import { useMemo, useState } from "react";
import { DEFAULT_FILTERS } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Card, cx, ErrorState, Loading, PageHeader, Toggle } from "@/components/ui";
import { useApi } from "@/lib/hooks";
import type { NetworkView } from "@/lib/types";
import { Advanced } from "@/lib/view-mode";

type Analysis = {
  zone_access: { zone_id: string; name: string; population: number; vulnerability: number; nearest_hospital: string; nearest_hospital_km: number; nearest_by_time?: string; nearest_minutes: number; tertiary_minutes: number | null; beds_within_5km: number; beds_within_10km: number; hospitals_within_10km: number }[];
  bed_concentration_hhi: number; bed_concentration_note: string; articulation_points: string[]; bridge_links: string[];
  hospital_loss_impact: { hospital_id: string; name: string; beds: number; share_of_beds: number; zones_with_longer_trips_if_lost: number; largest_added_minutes: number | null }[];
  depot_dependency: { depot_id: string; name: string; hospitals_served: number; beds_served: number; share_of_beds: number; hospitals: { hospital_id: string; name: string; backup_depot: string | null; primary_minutes: number; backup_minutes: number | null }[] }[];
  bottleneck_links: { link: string; names: string[]; betweenness: number; minutes: number }[];
  stock_cover: { hospital_id: string; name: string; depot_id: string; resources: Record<string, { stock: number; par: number; use_per_hour: number; hours_of_cover: number | null; hours_to_shortage: number | null }> }[];
  method: string;
};
type Real = { facilities: { osm_id: string; name: string; lat: number; lon: number; emergency?: string | null }[]; fetched_at: string | null; note: string; attribution: string };

export default function HealthcareNetwork() {
  const a = useApi<Analysis>("/api/intelligence/geo/network");
  const net = useApi<NetworkView>("/api/network?view=initial");
  const real = useApi<Real>("/api/intelligence/geo/facilities");
  const [showReal, setShowReal] = useState(false);
  const marks = useMemo(() => (showReal ? (real.data?.facilities || []).map((f) => ({ lon: f.lon, lat: f.lat, color: "#a78bfa", r: 4 })) : undefined), [showReal, real.data]);

  if (a.error) return <><PageHeader title="Healthcare Network" /><ErrorState message={a.error} onRetry={a.reload} /></>;
  if (!a.data || !net.data) return <><PageHeader title="Healthcare Network" /><Loading /></>;
  const d = a.data;
  const worstAccess = [...d.zone_access].sort((x, y) => y.nearest_minutes - x.nearest_minutes);
  const critical = d.hospital_loss_impact.filter((h) => h.zones_with_longer_trips_if_lost > 0);

  return (
    <>
      <PageHeader title="Healthcare Network"
        description="How the network's hospitals, districts and supply depots depend on each other, and where a single failure would hurt most. All facilities are synthetic, placed in real Bengaluru neighbourhoods." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="flex flex-col gap-4">
          <Card title="Hospitals the network relies on most" subtitle="If this hospital were lost, patients in these districts would travel further">
            <ul className="divide-y divide-line">
              {critical.length === 0 ? <li className="py-2 text-[14px] text-ink-3">No single hospital loss lengthens any district&apos;s nearest trip.</li> : critical.map((h) => (
                <li key={h.hospital_id} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                  <span className="min-w-0 truncate text-ink">{h.name}<span className="block text-[12.5px] text-ink-3">{h.beds} beds · {Math.round(h.share_of_beds * 100)}% of the network</span></span>
                  <span className="shrink-0 text-right text-ink-2"><span className="num text-ink">{h.zones_with_longer_trips_if_lost}</span> district{h.zones_with_longer_trips_if_lost === 1 ? "" : "s"}{h.largest_added_minutes ? <span className="block text-[12.5px] text-ink-3">up to +{h.largest_added_minutes} min</span> : null}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Supply depots" subtitle="Which hospitals depend on each depot, and the backup if it fails">
            {d.depot_dependency.map((dep) => (
              <div key={dep.depot_id} className="mb-4 last:mb-0">
                <div className="flex justify-between text-[14px]"><span className="font-medium text-ink">{dep.name}</span><span className="text-ink-2">{dep.hospitals_served} hospitals · {Math.round(dep.share_of_beds * 100)}% of beds</span></div>
                <ul className="mt-1.5 text-[13px] text-ink-2">
                  {dep.hospitals.map((h) => <li key={h.hospital_id} className="flex justify-between gap-2 py-0.5"><span className="truncate">{h.name}</span><span className="num shrink-0 text-ink-3">{h.primary_minutes} min{h.backup_minutes != null ? `, backup ${h.backup_minutes} min` : ", no backup"}</span></li>)}
                </ul>
              </div>
            ))}
          </Card>
          <Card title="Stock cover" subtitle="Hours each hospital's stock would last at normal demand if deliveries stopped">
            <ul className="divide-y divide-line">
              {d.stock_cover.map((s) => {
                const c = s.resources.consumables;
                return (
                  <li key={s.hospital_id} className="flex items-center justify-between gap-3 py-2 text-[13.5px]">
                    <span className="truncate text-ink">{s.name}</span>
                    <span className={cx("num shrink-0", (c?.hours_to_shortage ?? 99) < 24 ? "text-warn-ink" : "text-ink-2")}>{c?.hours_to_shortage ?? "–"} h to the shortage line</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-[12.5px] text-ink-3">Synthetic stock and the simulation&apos;s consumption model, not real inventories.</p>
          </Card>
        </div>
        <div className="flex flex-col gap-4">
          <section className="relative h-[460px] overflow-hidden rounded-2xl border border-line bg-[var(--map-bg)]">
            <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact marks={marks} className="absolute! inset-0 h-full w-full" />
            <div className="absolute top-3 left-3 rounded-xl border border-line bg-[rgb(13_21_36/0.86)] px-3 py-2 backdrop-blur">
              <Toggle checked={showReal} onChange={setShowReal} label={`Real hospitals from OpenStreetMap${real.data ? ` (${real.data.facilities.length})` : ""}`} />
              {showReal && <p className="mt-1 max-w-72 text-[11.5px] text-ink-3">{real.data?.facilities.length ? `${real.data.note} ${real.data.attribution}` : "Not loaded yet: the OpenStreetMap service did not answer. See Data Sources."}</p>}
            </div>
          </section>
          <Card title="Access by district" subtitle="Longest trip to the nearest hospital first">
            <div className="max-h-[440px] overflow-y-auto">
              <table className="w-full text-[13.5px]">
                <thead className="sticky top-0 bg-surface text-left text-[12px] text-ink-3"><tr><th className="py-1 font-normal">District</th><th className="py-1 font-normal">Nearest hospital</th><th className="py-1 text-right font-normal">Trip</th><th className="py-1 text-right font-normal">Beds within 10 km</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {worstAccess.map((z) => (
                    <tr key={z.zone_id}><td className="py-2 text-ink">{z.name}</td><td className="py-2 text-ink-2">{z.nearest_by_time ?? z.nearest_hospital}</td>
                      <td className="num py-2 text-right text-ink">{z.nearest_minutes} min</td><td className="num py-2 text-right text-ink-2">{z.beds_within_10km}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Advanced>
            <Card title="Structure (technical)">
              <ul className="space-y-1.5 text-[13px] text-ink-2">
                <li>Bed concentration (Herfindahl): <span className="num text-ink">{d.bed_concentration_hhi}</span>. {d.bed_concentration_note}</li>
                <li>Articulation points: {d.articulation_points.length ? d.articulation_points.join(", ") : "none"}; bridge links: {d.bridge_links.length ? d.bridge_links.join(", ") : "none"}.</li>
                <li>Busiest links: {d.bottleneck_links.map((b) => `${b.names.join("–")} (${b.betweenness})`).join("; ")}</li>
              </ul>
              <p className="mt-2 text-[12px] text-ink-3">{d.method}</p>
            </Card>
          </Advanced>
        </div>
      </div>
    </>
  );
}

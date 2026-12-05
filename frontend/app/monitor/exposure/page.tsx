"use client";

import { ArrowRight, Route as RouteIcon } from "lucide-react";
import { useState } from "react";
import { DEFAULT_FILTERS } from "@/components/network-graph";
import { TwinMap } from "@/components/twin-map";
import { Button, Card, cx, ErrorState, Field, inputCls, Loading, PageHeader, Segmented } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { EXPOSURE, Threat, threatFeatures } from "@/lib/intel";
import type { NetworkView } from "@/lib/types";
import { Advanced } from "@/lib/view-mode";

type RouteResult = {
  from: { id: string; name: string }; to: { id: string; name: string }; straight_line_km: number; road_km: number | null; road_minutes_estimate: number | null;
  detour_ratio?: number | null; road_minus_straight_km?: number; synthetic_graph_minutes: number | null; road_source: string; road_note?: string;
  routes: { distance_km: number; duration_min: number; geometry: number[][] }[]; method: Record<string, string>; coordinates_note: string;
  hazards_on_route?: { route: number; threat: string; closest_km: number; crosses_footprint: boolean }[];
};
type Nearest = { results: { id: string; name: string; kind: string; straight_line_km: number; road_km?: number; road_minutes_estimate?: number; position_note?: string }[]; road_note: string | null; method: string };
const ROUTE_COLORS = ["#4f9dff", "#a78bfa", "#94a3b8"];

export default function Exposure() {
  const net = useApi<NetworkView>("/api/network?view=initial");
  const threats = useApi<{ threats: Threat[] }>("/api/intelligence/threats");
  const [tid, setTid] = useState<string>("");
  const [from, setFrom] = useState("Z05");
  const [to, setTo] = useState("H04");
  const [route, setRoute] = useState<RouteResult | null>(null);
  const [routeErr, setRouteErr] = useState<string | null>(null);
  const [routing, setRouting] = useState(false);
  const [origin, setOrigin] = useState("Z01");
  const [kind, setKind] = useState<"hospital" | "ambulance" | "depot">("hospital");
  const [near, setNear] = useState<Nearest | null>(null);
  const [nearPending, setNearPending] = useState(false);

  const inRegion = (threats.data?.threats || []).filter((t) => t.exposure.in_region || t.nature === "simulated");
  const t = inRegion.find((x) => x.id === tid) || inRegion[0] || null;
  const hazards = net.data && t ? threatFeatures([t], net.data) : null;
  const places = net.data ? [...net.data.zones.map((z) => ({ id: z.id, name: `${z.name} (district)`, lat: z.latitude, lon: z.longitude })),
    ...net.data.hospitals.map((h) => ({ id: h.id, name: h.name, lat: h.latitude, lon: h.longitude })),
    ...net.data.depots.map((d) => ({ id: d.id, name: d.name, lat: d.latitude, lon: d.longitude }))] : [];
  const o = places.find((p) => p.id === origin);
  const marks = o && near ? [{ lon: o.lon, lat: o.lat, color: "#4f9dff", label: "Start", r: 8 }] : undefined;

  const runRoute = async () => {
    setRouting(true);
    setRouteErr(null);
    try {
      setRoute(await api.get<RouteResult>(`/api/intelligence/geo/route?from=${from}&to=${to}`));
    } catch (e) {
      setRouteErr(errorText(e));
    } finally {
      setRouting(false);
    }
  };
  const runNear = async () => {
    const o = places.find((p) => p.id === origin);
    if (!o) return;
    setNearPending(true);
    try {
      setNear(await api.get<Nearest>(`/api/intelligence/geo/nearest?lat=${o.lat}&lon=${o.lon}&kind=${kind}&limit=5&road=true`));
    } finally {
      setNearPending(false);
    }
  };

  if (net.error) return <><PageHeader title="Facilities in the Affected Area" /><ErrorState message={net.error} onRetry={net.reload} /></>;
  if (!net.data) return <><PageHeader title="Facilities in the Affected Area" /><Loading /></>;

  return (
    <>
      <PageHeader title="Facilities in the Affected Area"
        description="How far each facility is from a threat, which are inside it, and how long the roads between places really take." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="flex flex-col gap-4">
          <Card title="Distance from a threat" subtitle="Straight-line distance from the threat's area to every synthetic facility">
            {inRegion.length === 0 ? <p className="text-[14px] text-ink-3">No threat is in or near the network right now. Add a simulated disruption in Emergency Monitoring to try this.</p> : (
              <>
                <Field label="Threat">
                  <select className={inputCls} value={t?.id || ""} onChange={(e) => setTid(e.target.value)}>
                    {inRegion.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                  </select>
                </Field>
                {t && (
                  <div className="mt-4 max-h-[340px] overflow-y-auto">
                    <table className="w-full text-[13.5px]">
                      <thead className="sticky top-0 bg-surface text-left text-[12px] text-ink-3"><tr><th className="py-1.5 font-normal">Facility</th><th className="py-1.5 text-right font-normal">Distance</th><th className="py-1.5 text-right font-normal">Status</th></tr></thead>
                      <tbody className="divide-y divide-line">
                        {[...t.exposure.hospitals, ...t.exposure.depots].map((r) => (
                          <tr key={r.id}>
                            <td className="py-2 text-ink">{r.name}</td>
                            <td className="num py-2 text-right text-ink-2">{r.distance_km != null ? `${r.distance_km} km` : "–"}</td>
                            <td className={cx("py-2 text-right", EXPOSURE[r.class].ink)}>{EXPOSURE[r.class].label}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <Advanced><p className="mt-2 text-[12px] text-ink-3">{t.exposure.method} {t.exposure.coordinates_note}</p></Advanced>
                  </div>
                )}
              </>
            )}
          </Card>

          <Card title="Road check" subtitle="Straight line versus the real road between two places">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From"><select className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <ArrowRight className="mb-2.5 size-4 text-ink-3" aria-hidden />
              <Field label="To"><select className={inputCls} value={to} onChange={(e) => setTo(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Button onClick={runRoute} pending={routing} icon={<RouteIcon className="size-4" />} disabled={from === to}>Check the road</Button>
            </div>
            {routeErr && <div className="mt-3"><ErrorState message={routeErr} /></div>}
            {route && (
              <div className="mt-4">
                <dl className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl bg-surface-2 px-4 py-3"><dt className="text-[12px] text-ink-3">Straight line</dt><dd className="display num mt-1 text-[26px]">{route.straight_line_km} km</dd></div>
                  <div className="rounded-xl bg-surface-2 px-4 py-3"><dt className="text-[12px] text-ink-3">By road</dt><dd className="display num mt-1 text-[26px]">{route.road_km != null ? `${route.road_km} km` : "–"}</dd>
                    {route.detour_ratio && <dd className="text-[12px] text-ink-3">{route.detour_ratio}× the straight line</dd>}</div>
                  <div className="rounded-xl bg-surface-2 px-4 py-3"><dt className="text-[12px] text-ink-3">Drive time (estimate)</dt><dd className="display num mt-1 text-[26px]">{route.road_minutes_estimate != null ? `${Math.round(route.road_minutes_estimate)} min` : "–"}</dd>
                    <dd className="text-[12px] text-ink-3">no live traffic</dd></div>
                </dl>
                {route.routes.length > 1 && (
                  <ul className="mt-3 space-y-1 text-[13px] text-ink-2">
                    {route.routes.map((r, i) => <li key={i} className="flex items-center gap-2"><span className="h-1 w-5 rounded" style={{ background: ROUTE_COLORS[i] }} />{i === 0 ? "Fastest" : `Alternative ${i}`}: {r.distance_km} km, about {Math.round(r.duration_min)} min</li>)}
                  </ul>
                )}
                {route.hazards_on_route && route.hazards_on_route.length > 0 ? (
                  <ul className="mt-3 space-y-1 text-[13px]">
                    {route.hazards_on_route.map((h, i) => <li key={i} className={h.crosses_footprint ? "text-crit-ink" : "text-warn-ink"}>{h.route === 0 ? "Fastest route" : `Alternative ${h.route}`} {h.crosses_footprint ? "passes through" : `passes ${h.closest_km} km from`}: {h.threat}</li>)}
                  </ul>
                ) : route.routes.length > 0 && <p className="mt-3 text-[13px] text-ok-ink">No current threat lies on these routes.</p>}
                <p className="mt-3 text-[12.5px] text-ink-3">{route.road_note || route.method.road}</p>
                <Advanced><p className="mt-1 text-[12px] text-ink-3">{route.method.straight_line} Synthetic road graph: {route.synthetic_graph_minutes} min. {route.coordinates_note}</p></Advanced>
              </div>
            )}
          </Card>

          <Card title="Nearest help" subtitle="The closest hospitals, ambulances or depots to a place, ranked by drive time">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From"><select className={inputCls} value={origin} onChange={(e) => setOrigin(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Segmented label="Find" value={kind} onChange={setKind} options={[{ value: "hospital", label: "Hospitals" }, { value: "ambulance", label: "Ambulances" }, { value: "depot", label: "Depots" }]} />
              <Button onClick={runNear} pending={nearPending}>Find</Button>
            </div>
            {near && (
              <div className="mt-4">
                <table className="w-full text-[13.5px]">
                  <thead className="text-left text-[12px] text-ink-3"><tr><th className="py-1 font-normal">Name</th><th className="py-1 text-right font-normal">Straight</th><th className="py-1 text-right font-normal">Road</th><th className="py-1 text-right font-normal">Drive</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {near.results.map((r) => (
                      <tr key={r.id}><td className="py-2 text-ink">{r.name}{r.position_note && <span className="block text-[12px] text-ink-3">{r.position_note}</span>}</td>
                        <td className="num py-2 text-right text-ink-2">{r.straight_line_km} km</td>
                        <td className="num py-2 text-right text-ink-2">{r.road_km != null ? `${r.road_km} km` : "–"}</td>
                        <td className="num py-2 text-right text-ink">{r.road_minutes_estimate != null ? `${Math.round(r.road_minutes_estimate)} min` : "–"}</td></tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[12.5px] text-ink-3">{near.road_note || near.method}</p>
              </div>
            )}
          </Card>
        </div>
        <section aria-label="Map" className="relative h-[760px] overflow-hidden rounded-2xl border border-line bg-[var(--map-bg)] xl:sticky xl:top-20">
          <TwinMap view={net.data} filters={DEFAULT_FILTERS} compact hazards={hazards} marks={marks}
            routes={(route?.routes || []).map((r, i) => ({ coordinates: r.geometry, color: ROUTE_COLORS[i] || "#94a3b8", dashed: i > 0 })).reverse()}
            className="absolute! inset-0 h-full w-full" />
        </section>
      </div>
    </>
  );
}

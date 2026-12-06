export const STRATEGY_LABEL: Record<string, string> = {
  baseline: "Each hospital on its own",
  coordinated: "Coordinated city plan",
  equity: "City plan, neediest areas first",
  agents_only: "Blue Team fixes only",
  full_system: "Blue Team fixes with city plan",
};

// Fixed categorical order (validated on the dark surface). Colour follows the entity.
export const STRATEGY_COLOR: Record<string, string> = {
  baseline: "var(--s1)",
  coordinated: "var(--s2)",
  equity: "var(--s3)",
  agents_only: "var(--s4)",
  full_system: "var(--s5)",
};

export const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];

export function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString("en-GB");
  return v.toLocaleString("en-GB", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  return `${(v * 100).toFixed(digits)}%`;
}

export function hours(v: number | null | undefined): string {
  if (v === null || v === undefined) return "–";
  return `${fmt(v, 2)} h`;
}

export function when(iso?: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function titleCase(s: string): string {
  return s.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

export function sentence(s: string): string {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export const METRIC_FORMAT: Record<string, (v: number | null | undefined) => string> = {
  unmet_demand: (v) => fmt(v, 1),
  unmet_fraction: (v) => pct(v),
  avg_wait_hours: (v) => hours(v),
  p90_wait_hours: (v) => hours(v),
  overload_hours: (v) => fmt(v, 1),
  shortage_hours: (v) => fmt(v, 1),
  recovery_hours: (v) => hours(v),
  resource_utilisation: (v) => pct(v),
  access_disparity: (v) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)} pp`),
  vulnerable_gap: (v) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)} pp`),
  transport_minutes: (v) => fmt(v, 0),
  ambulance_minutes: (v) => fmt(v, 0),
  redirects: (v) => fmt(v, 0),
  cascade_max_depth: (v) => fmt(v, 0),
};

export function metric(name: string, v: number | null | undefined): string {
  return (METRIC_FORMAT[name] || ((x) => fmt(x, 2)))(v);
}

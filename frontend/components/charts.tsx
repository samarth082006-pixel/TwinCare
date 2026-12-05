"use client";

import { ReactNode } from "react";
import { SwatchDot } from "./ui";

export const axisProps = {
  stroke: "var(--axis)",
  tick: { fill: "var(--ink-3)", fontSize: 12 },
  tickLine: false,
  axisLine: { stroke: "var(--axis)" },
} as const;

export const gridProps = { stroke: "var(--grid)", strokeDasharray: "0", vertical: false } as const;

export const tooltipProps = {
  contentStyle: {
    background: "var(--surface-2)",
    border: "1px solid var(--line-strong)",
    borderRadius: 6,
    fontSize: 12,
    color: "var(--ink)",
    padding: "8px 10px",
  },
  labelStyle: { color: "var(--ink-2)", marginBottom: 4 },
  itemStyle: { color: "var(--ink)", padding: 0 },
  cursor: { stroke: "var(--line-strong)", strokeWidth: 1, fill: "color-mix(in oklab, var(--ink) 4%, transparent)" },
} as const;

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  if (items.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          {i.dashed ? <span className="inline-block h-0 w-4 border-t-2 border-dashed" style={{ borderColor: i.color }} aria-hidden /> : <SwatchDot color={i.color} />}
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartFrame({ title, unit, legend, children, height = 220, empty, note }: {
  title: string; unit?: string; legend?: { label: string; color: string; dashed?: boolean }[]; children: ReactNode; height?: number; empty?: ReactNode; note?: ReactNode;
}) {
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-ink">
          {title}
          {unit && <span className="ml-1.5 font-normal text-ink-3">({unit})</span>}
        </span>
        {legend && <Legend items={legend} />}
      </figcaption>
      <div style={{ height }} className="min-w-0">
        {empty ? <div className="flex h-full items-center justify-center rounded border border-dashed border-line text-[13px] text-ink-3">{empty}</div> : children}
      </div>
      {note && <div className="text-[12px] text-ink-3">{note}</div>}
    </figure>
  );
}

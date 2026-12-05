import { cx } from "./ui";

/** Renders structured data without inventing anything: values shown exactly as recorded. */
export function DataView({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span className="text-ink-3">–</span>;
  if (typeof value === "number") return <span className="num text-ink">{Number.isInteger(value) ? value : +value.toFixed(4)}</span>;
  if (typeof value === "boolean") return <span className="text-ink">{value ? "yes" : "no"}</span>;
  if (typeof value === "string") return <span className="text-ink-2">{value}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-ink-3">none</span>;
    if (value.every((v) => typeof v !== "object" || v === null)) return <span className="text-ink-2">{value.map(String).join(", ")}</span>;
    return (
      <ul className="space-y-1.5">
        {value.slice(0, 40).map((v, i) => (
          <li key={i} className="rounded border border-line/70 px-2 py-1.5"><DataView value={v} depth={depth + 1} /></li>
        ))}
        {value.length > 40 && <li className="text-ink-3">… {value.length - 40} more</li>}
      </ul>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <span className="text-ink-3">none</span>;
  return (
    <dl className={cx("grid grid-cols-[minmax(0,max-content)_1fr] gap-x-3 gap-y-1", depth > 0 && "text-[12px]")}>
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k.replace(/_/g, " ")}</dt>
          <dd className="min-w-0 break-words"><DataView value={v} depth={depth + 1} /></dd>
        </div>
      ))}
    </dl>
  );
}

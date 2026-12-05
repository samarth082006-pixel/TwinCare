"use client";

import Link from "next/link";
import { Button, Card, Empty, ErrorState, Loading, PageHeader, Table, Td, Tag } from "@/components/ui";
import { when } from "@/lib/format";
import { useApi } from "@/lib/hooks";

type Brief = { id: string; kind: "experiment" | "arena"; title: string; source_id: string; scenario_id: string; generated_at: string; summary?: string };

export default function Reports() {
  const list = useApi<Brief[]>("/api/reports");
  return (
    <>
      <PageHeader
        title="Intelligence Reports"
        description="Reports built only from recorded experiments and Red / Blue exercises. Every number comes from a simulation run."
        actions={<><Button href="/experiments">From an experiment</Button><Button href="/scenarios">From a Red / Blue exercise</Button></>}
      />
      <Card bodyClass="p-0">
        {list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.reload} /></div> : !list.data ? <div className="px-4"><Loading /></div> : list.data.length === 0 ? (
          <div className="p-4"><Empty title="No reports yet">Generate one from a completed experiment in Compare Response Plans, or from a finished Red / Blue exercise in the Emergency Scenarios.</Empty></div>
        ) : (
          <Table head={["Report", "Source", "Generated", ""]}>
            {list.data.map((r) => (
              <tr key={r.id} className="hover:bg-surface-2/50">
                <Td>
                  <Link href={`/reports/${r.id}`} className="font-medium text-ink hover:text-accent">{r.title}</Link>
                  {r.summary && <p className="mt-0.5 line-clamp-2 max-w-3xl text-[12px] text-ink-3">{r.summary}</p>}
                </Td>
                <Td><Tag>{r.kind === "experiment" ? "Experiment" : "Red / Blue exercise"}</Tag></Td>
                <Td className="whitespace-nowrap text-ink-3">{when(r.generated_at)}</Td>
                <Td><Button size="sm" href={`/reports/${r.id}`}>Open</Button></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

"use client";

/* The LangGraph orchestration drawn as it runs: four specialists in parallel, then Red Team,
   Defence and the Scientific Evaluator. Node state comes from /api/agents; edges animate while
   the agent upstream of them is working. */

import { Background, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useMemo } from "react";
import { StatusBadge } from "@/components/ui";
import type { AgentInfo, Decision } from "@/lib/types";

type AgentNodeData = { agent: AgentInfo; decision?: Decision; selected: boolean; onPick: (id: string) => void };

const COL = 240, ROW = 100;
const LAYOUT: Record<string, [number, number]> = {
  population: [0, 0], hospital: [0, 1], supply: [0, 2], mobility: [0, 3],
  red_team: [1, 1.5], defence: [2, 1.5], evaluator: [3, 1.5],
};
const EDGES: [string, string][] = [
  ["population", "red_team"], ["hospital", "red_team"], ["supply", "red_team"], ["mobility", "red_team"],
  ["population", "defence"], ["hospital", "defence"], ["supply", "defence"], ["mobility", "defence"],
  ["red_team", "defence"], ["defence", "evaluator"],
];

function AgentNode({ data }: NodeProps<Node<AgentNodeData>>) {
  const { agent, decision, selected, onPick } = data;
  const working = agent.state === "analysing";
  return (
    <button
      onClick={() => onPick(agent.id)}
      className={`h-[62px] w-[220px] rounded-xl border bg-surface px-3 py-2.5 text-left transition-colors hover:bg-surface-2 ${selected ? "border-accent" : working ? "border-warn" : "border-line"}`}
      aria-pressed={selected}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-line-strong" />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-medium text-ink">{agent.name.replace(" Agent", "")}</span>
        <StatusBadge status={agent.state || "idle"} />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-3">
        <span className="truncate">{decision ? decision.execution_status.replace("_", " ") : "no record yet"}</span>
        {decision?.confidence != null && (
          <span className="flex items-center gap-1.5">
            <span className="h-1 w-10 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent" style={{ width: `${Math.round(decision.confidence * 100)}%` }} /></span>
            <span className="num">{Math.round(decision.confidence * 100)}%</span>
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-line-strong" />
    </button>
  );
}

const nodeTypes = { agent: AgentNode };

export function AgentGraph({ agents, decisions, selected, onPick, busy }: {
  agents: AgentInfo[]; decisions: Decision[]; selected: string; onPick: (id: string) => void; busy: boolean;
}) {
  const byAgent = useMemo(() => new Map(decisions.map((d) => [d.agent_id, d])), [decisions]);
  const nodes: Node<AgentNodeData>[] = agents.filter((a) => LAYOUT[a.id]).map((a) => ({
    id: a.id, type: "agent", position: { x: LAYOUT[a.id][0] * COL, y: LAYOUT[a.id][1] * ROW },
    data: { agent: a, decision: byAgent.get(a.id), selected: selected === a.id, onPick },
    draggable: false,
    // Fixed size: the graph is read-only, so nodes never need to be measured or stored.
    width: 220, height: 62, measured: { width: 220, height: 62 },
  }));
  const state = new Map(agents.map((a) => [a.id, a.state]));
  const edges: Edge[] = EDGES.map(([s, t]) => {
    const live = busy && (state.get(s) === "analysing" || state.get(t) === "analysing");
    const done = state.get(s) === "completed" || byAgent.has(s);
    return {
      id: `${s}-${t}`, source: s, target: t, animated: live,
      style: { stroke: live ? "var(--warn)" : done ? "var(--accent)" : "var(--line-strong)", strokeWidth: live ? 1.75 : 1.25, opacity: s === "red_team" || t === "red_team" || live ? 1 : 0.7 },
    };
  });
  return (
    <div className="h-[460px] overflow-hidden rounded-xl border border-line bg-[var(--map-bg)]" aria-label="Agent orchestration graph">
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.12 }}
        nodesConnectable={false} elementsSelectable={false} panOnScroll={false} zoomOnScroll={false} preventScrolling={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background color="var(--grid)" gap={24} size={1} />
      </ReactFlow>
    </div>
  );
}

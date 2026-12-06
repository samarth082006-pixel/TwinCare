"use client";

import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, cx, Empty, ErrorState, Field, inputCls, Loading, Notice, PageHeader, Progress, StatusBadge, Table, Td, Toggle } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { STRATEGY_LABEL, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Experiment, Scenario } from "@/lib/types";

const STRATS = ["baseline", "coordinated", "equity"] as const;
const HYP = [
  { key: "H1", text: "Does a coordinated city plan leave fewer patients without a bed, and help the city recover faster, than hospitals acting on their own?" },
  { key: "H2", text: "Does putting the neediest areas first make care fairer between areas, without making things much worse overall?" },
  { key: "H3", text: "Do several problems at once cause more harm than each one alone? (Tested by Red Team exercises in Emergency Scenarios.)" },
];

export default function Experiments() {
  const router = useRouter();
  const list = useApi<Experiment[]>("/api/experiments", 3000);
  const scenarios = useApi<Scenario[]>("/api/scenarios");
  const valid = (scenarios.data || []).filter((s) => s.validation?.valid);
  const [name, setName] = useState("");
  const [pickedScenario, setScenarioId] = useState("");
  const scenarioId = pickedScenario || (valid.find((s) => s.disruption_events.length > 0) || valid[0])?.id || "";
  const sc = valid.find((s) => s.id === scenarioId);
  const [strategies, setStrategies] = useState<string[]>([...STRATS]);
  const [trials, setTrials] = useState(6);
  const [seed, setSeed] = useState(1000);
  const [durationSet, setDuration] = useState<number | null>(null);
  const duration = durationSet ?? sc?.simulation_duration ?? 72;
  const [ablation, setAblation] = useState(false);
  const [hyp, setHyp] = useState<string[]>(["H1", "H2"]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const start = async () => {
    setPending(true);
    setError(null);
    try {
      const e = await api.post<Experiment>("/api/experiments/run", {
        name: name.trim() || `${sc?.name || "Scenario"}: strategy comparison`, scenario_id: scenarioId, strategies, trial_count: trials,
        random_seed: seed, simulation_duration: duration, include_ablation: ablation, hypotheses: hyp,
      });
      router.push(`/experiments/${e.id}`);
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  };

  const runs = trials * (strategies.length + (ablation ? 2 : 0));

  return (
    <>
      <PageHeader title="Compare Plans" description="Run the same emergency many times, each with different random events, and see which response plan does best on average." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[440px_1fr]">
        <Card title="New experiment">
          {scenarios.data && valid.length === 0 ? (
            <Empty title="No validated scenarios" action={<Button href="/scenarios?new=1" variant="primary">Create a scenario</Button>}>Experiments run a saved, validated scenario.</Empty>
          ) : (
            <div className="flex flex-col gap-4">
              <Field label="Name" htmlFor="ex-name" hint="Optional. A name is generated from the scenario otherwise.">
                <input id="ex-name" className={inputCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={sc ? `${sc.name}: plan comparison` : ""} />
              </Field>
              <Field label="Scenario" htmlFor="ex-sc">
                <select id="ex-sc" className={inputCls} value={scenarioId} onChange={(e) => { setScenarioId(e.target.value); setDuration(null); }}>
                  {valid.map((s) => <option key={s.id} value={s.id}>{s.origin === "red_team" ? "[Red Team] " : ""}{s.name}</option>)}
                </select>
              </Field>
              <Field label="Response plans to compare">
                <div className="flex flex-col gap-2">
                  {STRATS.map((s) => <Toggle key={s} checked={strategies.includes(s)} label={STRATEGY_LABEL[s]} onChange={(v) => setStrategies((cur) => (v ? STRATS.filter((x) => cur.includes(x) || x === s) : cur.filter((x) => x !== s)))} />)}
                </div>
              </Field>
              <Toggle checked={ablation} onChange={setAblation} label="Also test the Blue Team fixes, alone and together with the city plan" />
              {ablation && <p className="-mt-2 text-[12px] text-ink-3">Uses the Blue Team fixes from a Red / Blue exercise on this scenario. Run one in the Emergency Scenarios first.</p>}
              <div className="grid grid-cols-3 gap-3">
                <Field label="Runs per plan" htmlFor="ex-n" hint="1–30; 6 or more to tell if a difference is real"><input id="ex-n" type="number" min={1} max={30} className={inputCls} value={trials} onChange={(e) => setTrials(Math.max(1, Math.min(30, +e.target.value || 1)))} /></Field>
                <Field label="Random events no." htmlFor="ex-seed" hint="Same number, same events"><input id="ex-seed" type="number" min={0} className={inputCls} value={seed} onChange={(e) => setSeed(Math.max(0, +e.target.value || 0))} /></Field>
                <Field label="Hours" htmlFor="ex-h"><input id="ex-h" type="number" min={12} max={168} className={inputCls} value={duration} onChange={(e) => setDuration(Math.max(12, Math.min(168, +e.target.value || 12)))} /></Field>
              </div>
              <Field label="Questions to answer">
                <div className="flex flex-col gap-2">
                  {HYP.map((h) => (
                    <label key={h.key} className="flex items-start gap-2 text-[13px] text-ink-2">
                      <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={hyp.includes(h.key)} onChange={(e) => setHyp((cur) => (e.target.checked ? [...cur, h.key] : cur.filter((x) => x !== h.key)))} />
                      <span><b className="font-medium text-ink">{h.key}</b> {h.text}</span>
                    </label>
                  ))}
                </div>
              </Field>
              <p className="text-[12px] text-ink-3">{runs} simulation runs in total. Every plan faces exactly the same random events, so the comparison is fair.</p>
              <Button variant="primary" icon={<FlaskConical className="size-4" />} pending={pending} disabled={!scenarioId || strategies.length === 0} onClick={start}>Run experiment</Button>
              {error && <ErrorState message={error} />}
            </div>
          )}
        </Card>

        <Card title="Experiments" bodyClass="p-0">
          {list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.reload} /></div> : !list.data ? <div className="px-4"><Loading /></div> : list.data.length === 0 ? (
            <div className="p-4"><Empty title="No experiments yet">Set one up on the left. You will see which plan did best on average, and how sure that result is, compared with the baseline.</Empty></div>
          ) : (
            <Table head={["Experiment", "Emergency", "Plans compared", "Runs per plan", "Status", "Created"]}>
              {list.data.map((e) => (
                <tr key={e.id} className="hover:bg-surface-2/50">
                  <Td><Link href={`/experiments/${e.id}`} className="font-medium text-ink hover:text-accent">{e.name}</Link></Td>
                  <Td className="text-ink-2">{e.scenario_name}</Td>
                  <Td className="text-ink-2">{e.selected_strategies.map((s) => STRATEGY_LABEL[s] || s).join(", ")}</Td>
                  <Td num>{e.trial_count}</Td>
                  <Td>
                    <div className={cx("flex flex-col gap-1", e.status === "running" && "min-w-40")}>
                      <StatusBadge status={e.status} />
                      {e.status === "running" && e.progress && <Progress value={e.progress.done / Math.max(1, e.progress.total)} />}
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-ink-3">{when(e.created_at)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
      <div className="mt-4"><Notice>Results describe the synthetic model only. They are evidence about this simulation, not about any real health system.</Notice></div>
    </>
  );
}

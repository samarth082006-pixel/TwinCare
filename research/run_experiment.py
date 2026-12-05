"""Reproduce a TWINCARE strategy comparison from the command line, without the API or UI.

Usage (from the repository root, with the backend virtualenv):

    backend/.venv/Scripts/python research/run_experiment.py --template heatwave --trials 10 --seed 1000

Prints mean, 95% CI and paired difference vs the baseline for the key metrics, and
optionally writes per-trial metrics to CSV. Same arguments produce identical output.
"""
from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.experiments.metrics import compute_metrics, describe, paired_difference  # noqa: E402
from app.simulation.engine import run_simulation  # noqa: E402
from app.simulation.network import default_network  # noqa: E402
from app.simulation.scenarios import TEMPLATES, template  # noqa: E402

METRICS = ["unmet_demand", "avg_wait_hours", "overload_hours", "shortage_hours", "recovery_hours", "access_disparity", "vulnerable_gap"]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--template", default="heatwave", choices=[t["key"] for t in TEMPLATES])
    ap.add_argument("--strategies", default="baseline,coordinated,equity")
    ap.add_argument("--trials", type=int, default=6)
    ap.add_argument("--seed", type=int, default=1000, help="seed of trial 1; trial k uses seed + k - 1")
    ap.add_argument("--hours", type=int, default=72, help="simulated hours per run")
    ap.add_argument("--csv", type=Path, default=None, help="write per-trial metrics here")
    args = ap.parse_args()

    network = default_network()
    tpl = template(args.template)
    scenario = {"simulation_duration": args.hours, "disruption_events": tpl["disruption_events"]}
    strategies = [s.strip() for s in args.strategies.split(",") if s.strip()]
    rows: list[dict] = []
    by: dict[str, list[dict]] = {s: [] for s in strategies}
    for k in range(args.trials):
        seed = args.seed + k
        for s in strategies:
            m = compute_metrics(run_simulation(network, scenario, s, seed))
            by[s].append(m)
            rows.append({"trial": k + 1, "seed": seed, "strategy": s, **{x: m.get(x) for x in METRICS}})
            print(f"trial {k + 1}/{args.trials} seed {seed} {s}: unmet {m['unmet_demand']}", file=sys.stderr)

    print(f"\nScenario: {tpl["name"]} · {args.trials} paired trials · seeds {args.seed}-{args.seed + args.trials - 1}\n")
    for metric in METRICS:
        print(metric)
        for s in strategies:
            d = describe([m.get(metric) for m in by[s]])
            ci = f"[{d['ci95'][0]:.3f}, {d['ci95'][1]:.3f}]" if d["ci95"] else "n/a"
            line = f"  {s:<12} mean {d['mean'] if d['mean'] is not None else 'n/a':>10}  95% CI {ci}"
            if s != "baseline" and "baseline" in by:
                p = paired_difference([m.get(metric) for m in by["baseline"]], [m.get(metric) for m in by[s]])
                line += f"  diff vs baseline {p['mean']}" + (f" (Wilcoxon p = {p['p_value']})" if p["p_value"] is not None else "")
            print(line)
    if args.csv:
        with args.csv.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)
        print(f"\nWrote {len(rows)} rows to {args.csv}")


if __name__ == "__main__":
    main()

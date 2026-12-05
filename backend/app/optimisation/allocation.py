"""Demand allocation strategies.

Strategy A - independent baseline: each zone sends demand to its nearest eligible
facility and spills to the next nearest when full (max 3 options). It never sees
the network-wide objective. Zones are processed in a fixed order (by id), so the
result is deterministic.

Strategy B - coordinated: a linear program (OR-Tools GLOP) over the whole network.

Strategy C - equity-aware: strategy B with equity weights w_i = 1 + lambda * v_i on
unmet demand and a disparity term delta * z, where z >= unmet_i / d_i for every zone
(minimises the worst zone's unmet fraction).

Objective (B, C):
    minimise  alpha * sum_i w_i * (2 u_i,crit + u_i,gen)
            + beta  * sum_ijg t_ij * x_ijg
            + gamma * sum_ijg cost_j * x_ijg
            + delta * z * D
subject to
    sum_j x_ijg + u_ig = d_ig                   (demand balance)
    sum_ig x_ijg <= cap_j                       (facility capacity: beds, staff, intake, supplies)
    sum_i x_ij,crit <= capcrit_j                (critical capacity: ICU and critical kits)
    x_ijg = 0 when j is ineligible for g or unreachable (eligibility, route availability)
    sum_ijg tau_g * x_ijg * 2 t_ij / 60 <= ambulance_hours   (transportation capacity)
    x, u >= 0
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

from ortools.linear_solver import pywraplp

GROUPS = ("critical", "general")
TRANSPORT_SHARE = {"critical": 1.0, "general": 0.2}  # share of demand needing an ambulance
FACILITY_COST = {"tertiary": 1.0, "secondary": 0.7, "primary": 0.4}  # relative resource cost per unit
CRITICAL_ELIGIBLE = {"secondary", "tertiary"}
MAX_TRAVEL_MIN = 75.0
EPS = 1e-6


@dataclass
class Weights:
    alpha: float = 10.0  # unmet demand
    beta: float = 0.02  # travel minutes
    gamma: float = 0.5  # resource cost
    delta: float = 0.0  # access disparity
    equity_lambda: float = 0.0  # vulnerability weighting

    @classmethod
    def for_strategy(cls, strategy: str, overrides: dict[str, float] | None = None) -> "Weights":
        w = cls()
        if strategy == "equity":
            w.delta, w.equity_lambda = 25.0, 1.5
        for k, v in (overrides or {}).items():
            if v is not None and hasattr(w, k):
                setattr(w, k, float(v))
        if strategy != "equity":
            w.delta, w.equity_lambda = 0.0, 0.0
        return w

    def as_dict(self) -> dict[str, float]:
        return dict(alpha=self.alpha, beta=self.beta, gamma=self.gamma, delta=self.delta, equity_lambda=self.equity_lambda)


@dataclass
class AllocationProblem:
    zones: list[str]
    hospitals: list[str]
    demand: dict[str, dict[str, float]]  # zone -> group -> units
    capacity: dict[str, float]  # hospital -> units
    critical_capacity: dict[str, float]
    facility_type: dict[str, str]
    travel: dict[str, dict[str, float]]  # zone -> hospital -> minutes
    vulnerability: dict[str, float]
    ambulance_hours: float
    require_full_coverage: bool = False
    meta: dict[str, Any] = field(default_factory=dict)

    def eligible(self, i: str, j: str, g: str) -> bool:
        t = self.travel.get(i, {}).get(j, math.inf)
        if not math.isfinite(t) or t > MAX_TRAVEL_MIN:
            return False
        if g == "critical" and self.facility_type[j] not in CRITICAL_ELIGIBLE:
            return False
        return True


def _empty_x(p: AllocationProblem) -> dict[str, dict[str, dict[str, float]]]:
    return {i: {j: {g: 0.0 for g in GROUPS} for j in p.hospitals} for i in p.zones}


def solve_baseline(p: AllocationProblem) -> dict[str, Any]:
    x = _empty_x(p)
    cap = dict(p.capacity)
    ccap = dict(p.critical_capacity)
    amb = p.ambulance_hours
    unmet = {i: {g: 0.0 for g in GROUPS} for i in p.zones}
    for i in sorted(p.zones):
        for g in GROUPS:
            need = p.demand[i][g]
            options = sorted((j for j in p.hospitals if p.eligible(i, j, g)), key=lambda j: (p.travel[i][j], j))[:3]
            for j in options:
                if need <= EPS:
                    break
                room = cap[j] if g == "general" else min(cap[j], ccap[j])
                per_unit_amb = TRANSPORT_SHARE[g] * 2 * p.travel[i][j] / 60
                if per_unit_amb > 0:
                    room = min(room, amb / per_unit_amb)
                take = max(0.0, min(need, room))
                if take <= EPS:
                    continue
                x[i][j][g] += take
                cap[j] -= take
                if g == "critical":
                    ccap[j] -= take
                amb -= take * per_unit_amb
                need -= take
            unmet[i][g] = max(0.0, need)
    status = "feasible"
    if p.require_full_coverage and sum(unmet[i][g] for i in p.zones for g in GROUPS) > 1e-4:
        status = "infeasible"
    return {"status": status, "x": x, "unmet": unmet, "solver": "greedy-nearest", "objective": None}


def solve_lp(p: AllocationProblem, weights: Weights) -> dict[str, Any]:
    solver = pywraplp.Solver.CreateSolver("GLOP")
    if solver is None:  # pragma: no cover
        raise RuntimeError("OR-Tools GLOP solver unavailable")
    inf = solver.infinity()
    x: dict[tuple[str, str, str], Any] = {}
    for i in p.zones:
        for j in p.hospitals:
            for g in GROUPS:
                if p.eligible(i, j, g) and p.demand[i][g] > EPS:
                    x[i, j, g] = solver.NumVar(0, inf, f"x_{i}_{j}_{g}")
    u = {}
    for i in p.zones:
        for g in GROUPS:
            ub = 0.0 if p.require_full_coverage else inf
            u[i, g] = solver.NumVar(0, ub, f"u_{i}_{g}")
            terms = [x[i, j, g] for j in p.hospitals if (i, j, g) in x]
            solver.Add(solver.Sum(terms) + u[i, g] == p.demand[i][g], f"demand_{i}_{g}")
    for j in p.hospitals:
        solver.Add(solver.Sum([v for (i, jj, g), v in x.items() if jj == j]) <= max(0.0, p.capacity[j]), f"cap_{j}")
        solver.Add(
            solver.Sum([v for (i, jj, g), v in x.items() if jj == j and g == "critical"]) <= max(0.0, p.critical_capacity[j]),
            f"ccap_{j}",
        )
    solver.Add(
        solver.Sum([v * TRANSPORT_SHARE[g] * 2 * p.travel[i][j] / 60 for (i, j, g), v in x.items()]) <= max(0.0, p.ambulance_hours),
        "ambulance_hours",
    )
    obj = []
    for (i, g), var in u.items():
        w = 1.0 + weights.equity_lambda * p.vulnerability.get(i, 0.0)
        obj.append(weights.alpha * w * (2.0 if g == "critical" else 1.0) * var)
    for (i, j, g), var in x.items():
        obj.append((weights.beta * p.travel[i][j] + weights.gamma * FACILITY_COST[p.facility_type[j]]) * var)
    total_d = sum(p.demand[i][g] for i in p.zones for g in GROUPS)
    if weights.delta > 0:
        z = solver.NumVar(0, 1, "z")
        for i in p.zones:
            d_i = sum(p.demand[i].values())
            if d_i > EPS:
                solver.Add(z * d_i >= u[i, "critical"] + u[i, "general"], f"disparity_{i}")
        obj.append(weights.delta * max(total_d, 1.0) * z)
    solver.Minimize(solver.Sum(obj))
    status = solver.Solve()
    if status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        return {"status": "infeasible", "x": None, "unmet": None, "solver": "or-tools-glop", "objective": None}
    out_x = _empty_x(p)
    for (i, j, g), var in x.items():
        out_x[i][j][g] = max(0.0, var.solution_value())
    unmet = {i: {g: max(0.0, u[i, g].solution_value()) for g in GROUPS} for i in p.zones}
    return {"status": "optimal", "x": out_x, "unmet": unmet, "solver": "or-tools-glop", "objective": solver.Objective().Value()}


def solve(p: AllocationProblem, strategy: str, weights: Weights | None = None) -> dict[str, Any]:
    if strategy == "baseline":
        res = solve_baseline(p)
    else:
        res = solve_lp(p, weights or Weights.for_strategy(strategy))
    res["strategy"] = strategy
    return res


def validate(p: AllocationProblem, res: dict[str, Any], tol: float = 1e-4) -> list[dict[str, Any]]:
    """Independent hard-constraint check of an allocation (does not trust the solver)."""
    if res.get("x") is None:
        return [{"constraint": "solution", "satisfied": False, "detail": "No feasible solution was found."}]
    x, unmet = res["x"], res["unmet"]
    checks = []

    worst = 0.0
    for i in p.zones:
        for g in GROUPS:
            alloc = sum(x[i][j][g] for j in p.hospitals)
            worst = max(worst, alloc - p.demand[i][g], abs(alloc + unmet[i][g] - p.demand[i][g]))
    checks.append({"constraint": "Allocated demand does not exceed zone demand", "satisfied": worst <= tol, "max_violation": round(worst, 6)})

    worst = 0.0
    for j in p.hospitals:
        used = sum(x[i][j][g] for i in p.zones for g in GROUPS)
        worst = max(worst, used - p.capacity[j])
    checks.append({"constraint": "Facility capacity (beds, staff, intake, supplies) respected", "satisfied": worst <= tol, "max_violation": round(max(worst, 0), 6)})

    worst = 0.0
    for j in p.hospitals:
        used = sum(x[i][j]["critical"] for i in p.zones)
        worst = max(worst, used - p.critical_capacity[j])
    checks.append({"constraint": "Critical capacity (ICU, critical kits) respected", "satisfied": worst <= tol, "max_violation": round(max(worst, 0), 6)})

    worst = 0.0
    for i in p.zones:
        for j in p.hospitals:
            for g in GROUPS:
                if not p.eligible(i, j, g):
                    worst = max(worst, x[i][j][g])
    checks.append({"constraint": "Facility eligibility and route availability respected", "satisfied": worst <= tol, "max_violation": round(worst, 6)})

    hours = sum(
        x[i][j][g] * TRANSPORT_SHARE[g] * 2 * p.travel[i][j] / 60
        for i in p.zones for j in p.hospitals for g in GROUPS if x[i][j][g] > 0
    )
    checks.append({
        "constraint": "Ambulance transport capacity respected", "satisfied": hours <= p.ambulance_hours + tol,
        "max_violation": round(max(0.0, hours - p.ambulance_hours), 6),
    })
    neg = min([x[i][j][g] for i in p.zones for j in p.hospitals for g in GROUPS] + [unmet[i][g] for i in p.zones for g in GROUPS])
    checks.append({"constraint": "Non-negativity", "satisfied": neg >= -tol, "max_violation": round(max(0.0, -neg), 6)})
    if p.require_full_coverage:
        tot = sum(unmet[i][g] for i in p.zones for g in GROUPS)
        checks.append({"constraint": "Full demand coverage (hard)", "satisfied": tot <= tol, "max_violation": round(tot, 6)})
    return checks


def summarise(p: AllocationProblem, res: dict[str, Any]) -> dict[str, Any]:
    if res.get("x") is None:
        return {}
    x, unmet = res["x"], res["unmet"]
    total_d = sum(p.demand[i][g] for i in p.zones for g in GROUPS)
    total_u = sum(unmet[i][g] for i in p.zones for g in GROUPS)
    served = total_d - total_u
    travel = sum(x[i][j][g] * p.travel[i][j] for i in p.zones for j in p.hospitals for g in GROUPS if x[i][j][g] > 0)
    util = {}
    for j in p.hospitals:
        used = sum(x[i][j][g] for i in p.zones for g in GROUPS)
        util[j] = round(used / p.capacity[j], 4) if p.capacity[j] > EPS else None
    frac = {}
    for i in p.zones:
        d_i = sum(p.demand[i].values())
        frac[i] = (sum(unmet[i].values()) / d_i) if d_i > EPS else 0.0
    vul_sorted = sorted(p.zones, key=lambda i: -p.vulnerability.get(i, 0))
    third = max(1, len(p.zones) // 3)
    hi, lo = vul_sorted[:third], vul_sorted[third:]

    def mean_frac(zs):
        d = sum(sum(p.demand[i].values()) for i in zs)
        return sum(sum(unmet[i].values()) for i in zs) / d if d > EPS else 0.0

    return {
        "total_demand": round(total_d, 3),
        "unmet_demand": round(total_u, 3),
        "unmet_fraction": round(total_u / total_d, 4) if total_d > EPS else 0.0,
        "weighted_unmet": round(sum((1 + p.vulnerability.get(i, 0)) * sum(unmet[i].values()) for i in p.zones), 3),
        "avg_travel_minutes": round(travel / served, 2) if served > EPS else None,
        "transport_minutes_total": round(travel, 1),
        "facility_utilisation": util,
        "mean_utilisation": round(sum(v for v in util.values() if v is not None) / max(1, len([v for v in util.values() if v is not None])), 4),
        "resource_cost": round(sum(x[i][j][g] * FACILITY_COST[p.facility_type[j]] for i in p.zones for j in p.hospitals for g in GROUPS), 3),
        "access_disparity": round(max(frac.values()) - min(frac.values()), 4) if frac else 0.0,
        "vulnerable_gap": round(mean_frac(hi) - mean_frac(lo), 4),
        "zone_unmet_fraction": {i: round(v, 4) for i, v in frac.items()},
    }


# ---------------------------------------------------------------- supply allocation


def allocate_supply(
    depots: dict[str, dict[str, float]],  # depot -> resource -> dispatchable units
    needs: dict[str, dict[str, float]],  # hospital -> resource -> requested units
    routes: dict[str, dict[str, float]],  # depot -> hospital -> minutes (inf if no route)
    priority: dict[str, float] | None = None,
) -> dict[str, dict[str, dict[str, float]]]:
    """LP: send depot stock to hospitals to minimise weighted shortfall plus travel.

    Returns depot -> hospital -> resource -> units.
    """
    priority = priority or {}
    out: dict[str, dict[str, dict[str, float]]] = {d: {} for d in depots}
    resources = sorted({r for d in depots.values() for r in d})
    for r in resources:
        solver = pywraplp.Solver.CreateSolver("GLOP")
        y = {}
        for d, stock in depots.items():
            for h in needs:
                t = routes.get(d, {}).get(h, math.inf)
                if math.isfinite(t) and stock.get(r, 0) > EPS and needs[h].get(r, 0) > EPS:
                    y[d, h] = solver.NumVar(0, needs[h][r], f"y_{d}_{h}")
        if not y:
            continue
        short = {h: solver.NumVar(0, solver.infinity(), f"s_{h}") for h in needs}
        for d, stock in depots.items():
            solver.Add(solver.Sum([v for (dd, h), v in y.items() if dd == d]) <= stock.get(r, 0))
        for h in needs:
            solver.Add(solver.Sum([v for (d, hh), v in y.items() if hh == h]) + short[h] >= needs[h].get(r, 0))
        solver.Minimize(
            solver.Sum([100.0 * priority.get(h, 1.0) * short[h] for h in needs])
            + solver.Sum([0.01 * routes[d][h] * v for (d, h), v in y.items()])
        )
        if solver.Solve() not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
            continue
        for (d, h), v in y.items():
            val = v.solution_value()
            if val > EPS:
                out[d].setdefault(h, {})[r] = val
    return out

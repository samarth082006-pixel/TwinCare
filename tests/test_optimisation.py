"""Optimisation: hard constraints are checked independently; infeasibility is reported."""
import math

from app.optimisation import allocation as opt
from app.services.optimisation_service import initial_snapshot, problem_from_snapshot
from app.simulation.network import default_network

NET = default_network(2026)


def _problem(**kw):
    return problem_from_snapshot(NET, None, initial_snapshot(NET), **kw)


def test_all_strategies_satisfy_constraints():
    p = _problem()
    for s in ("baseline", "coordinated", "equity"):
        res = opt.solve(p, s)
        assert res["status"] in ("feasible", "optimal")
        assert all(c["satisfied"] for c in opt.validate(p, res)), s


def test_coordinated_not_worse_than_baseline_on_weighted_objective():
    p = _problem()
    # Tighten capacity so allocation matters.
    for j in p.capacity:
        p.capacity[j] *= 0.25
        p.critical_capacity[j] *= 0.25
    b = opt.summarise(p, opt.solve(p, "baseline"))
    c = opt.summarise(p, opt.solve(p, "coordinated"))
    assert c["unmet_demand"] <= b["unmet_demand"] + 1e-6


def test_equity_reduces_disparity_under_scarcity():
    p = _problem()
    for j in p.capacity:
        p.capacity[j] *= 0.2
        p.critical_capacity[j] *= 0.2
    c = opt.summarise(p, opt.solve(p, "coordinated"))
    e = opt.summarise(p, opt.solve(p, "equity"))
    assert e["access_disparity"] <= c["access_disparity"] + 1e-6


def test_infeasible_is_reported_not_relaxed():
    p = _problem(require_full_coverage=True)
    for j in p.capacity:
        p.capacity[j] = 0.0
        p.critical_capacity[j] = 0.0
    res = opt.solve(p, "coordinated")
    assert res["status"] == "infeasible"
    checks = opt.validate(p, res)
    assert not all(c["satisfied"] for c in checks)
    assert opt.solve(p, "baseline")["status"] == "infeasible"


def test_validator_catches_violations():
    p = _problem()
    res = opt.solve(p, "coordinated")
    i, j = p.zones[0], p.hospitals[0]
    res["x"][i][j]["general"] += p.capacity[j] + 50
    assert not all(c["satisfied"] for c in opt.validate(p, res))


def test_unreachable_pairs_get_no_allocation():
    p = _problem()
    z = p.zones[0]
    for j in p.hospitals:
        p.travel[z][j] = math.inf
    res = opt.solve(p, "coordinated")
    assert sum(res["x"][z][j][g] for j in p.hospitals for g in opt.GROUPS) == 0

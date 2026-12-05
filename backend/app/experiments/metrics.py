"""Evaluation metrics, computed only from simulation records (patients, snapshots).

These functions never read numbers produced by agents or by the engine's own
summaries: they recompute everything from the raw per-patient records and the
hourly state snapshots.
"""
from __future__ import annotations

import math
from statistics import mean, median
from typing import Any, Optional

import numpy as np
from scipy import stats as sps

from app.core.config import METRICS_VERSION

METRIC_DEFS: dict[str, dict[str, Any]] = {
    "unmet_demand": {
        "label": "Unmet demand", "unit": "demand units", "better": "lower",
        "definition": "Synthetic demand units not admitted within the maximum wait (8 simulated hours). Demand still waiting at the end of the horizon is censored and excluded.",
    },
    "unmet_fraction": {
        "label": "Unmet demand (share)", "unit": "fraction", "better": "lower",
        "definition": "Unmet demand divided by resolved demand (admitted + unmet).",
    },
    "avg_wait_hours": {
        "label": "Average waiting time", "unit": "hours", "better": "lower",
        "definition": "Mean simulated time from arrival to admission, over admitted demand. Includes ambulance wait and travel.",
    },
    "overload_hours": {
        "label": "Hospital overload duration", "unit": "facility-hours", "better": "lower",
        "definition": "Sum over facilities of hourly snapshots in which occupancy was at or above 90% of effective beds.",
    },
    "shortage_hours": {
        "label": "Resource shortage duration", "unit": "facility-hours", "better": "lower",
        "definition": "Sum over facilities of hourly snapshots in which any modelled resource was below 25% of its par level.",
    },
    "recovery_hours": {
        "label": "Recovery time", "unit": "hours", "better": "lower",
        "definition": "Hours from the end of the last disruption until the network first holds the recovery condition (no critical, offline or short facility; at most two facilities above safe occupancy; network occupancy below 85%; no unmet demand in the hour; waiting queue <= 10) for 3 consecutive hours. Null if not reached before the horizon (censored).",
    },
    "resource_utilisation": {
        "label": "Bed utilisation", "unit": "fraction", "better": "context",
        "definition": "Mean over facility-hours of occupied beds / effective beds. Facility-hours with no usable beds (offline) are excluded rather than counted as zero.",
    },
    "access_disparity": {
        "label": "Access disparity", "unit": "fraction points", "better": "lower",
        "definition": "Max minus min zone-level unmet share, over zones with at least 10 resolved demand units.",
    },
    "vulnerable_gap": {
        "label": "Vulnerable-zone gap", "unit": "fraction points", "better": "lower",
        "definition": "Unmet share in the most vulnerable third of zones minus unmet share in the other zones.",
    },
    "transport_minutes": {
        "label": "Transportation cost", "unit": "patient travel minutes", "better": "lower",
        "definition": "Total estimated travel time of demand units from zone to the admitting (or last tried) facility, including redirects. Time only; distance is not mixed in.",
    },
    "ambulance_minutes": {
        "label": "Ambulance time", "unit": "ambulance minutes", "better": "lower",
        "definition": "Total ambulance driving time (to patient, to facility, return to base).",
    },
    "redirects": {
        "label": "Redirects", "unit": "count", "better": "lower",
        "definition": "Number of times a demand unit was turned away by a facility on arrival.",
    },
}

PRIMARY_METRICS = [
    "unmet_demand", "avg_wait_hours", "overload_hours", "shortage_hours", "recovery_hours",
    "resource_utilisation", "access_disparity", "transport_minutes",
]


def _hourly(snaps: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    seen, out = set(), []
    for s in snaps:
        if s["t"] < duration and s["t"] not in seen:
            seen.add(s["t"])
            out.append(s)
    return out


def recovery_ok(s: dict[str, Any]) -> bool:
    hs = s["hospitals"].values()
    return (
        not any(h["shortage"] or h["status"] in ("critical", "offline") for h in hs)
        and sum(1 for h in hs if h["overloaded"]) <= 2
        and sum(h["occupied"] for h in hs) < 0.85 * max(1, sum(h["beds_eff"] for h in hs))
        and s["waiting"] <= 10
        and sum(z["unmet"] for z in s["zones"].values()) == 0
    )


def compute_metrics(sim: dict[str, Any], zones: Optional[list[dict[str, Any]]] = None) -> dict[str, Any]:
    duration = sim["duration"]
    pts = sim["patients"]
    admitted = [p for p in pts if p["status"] == "admitted"]
    unmet = [p for p in pts if p["status"] == "unmet"]
    censored = [p for p in pts if p["status"] == "censored"]
    resolved = len(admitted) + len(unmet)
    waits = [p["admitted_at"] - p["arrival"] for p in admitted]
    snaps = _hourly(sim["snapshots"], duration)

    overload = sum(1 for s in snaps for h in s["hospitals"].values() if h["overloaded"])
    shortage = sum(1 for s in snaps for h in s["hospitals"].values() if h["shortage"])
    utils = [h["occupied"] / h["beds_eff"] for s in snaps for h in s["hospitals"].values() if h["beds_eff"] > 0]

    # Recovery.
    windows = sim.get("disruption_windows") or []
    recovery: Optional[float]
    censored_recovery = False
    if not windows:
        recovery = 0.0
    else:
        end = max(w[1] for w in windows)
        recovery = None
        run, start_t = 0, None
        for s in snaps:
            if s["t"] < end:
                continue
            if recovery_ok(s):
                run += 1
                start_t = s["t"] if run == 1 else start_t
                if run >= 3:
                    recovery = float(start_t - end)
                    break
            else:
                run, start_t = 0, None
        censored_recovery = recovery is None

    # Zone access.
    by_zone: dict[str, dict[str, float]] = {}
    for p in pts:
        if p["status"] not in ("admitted", "unmet"):
            continue
        z = by_zone.setdefault(p["zone"], {"resolved": 0, "unmet": 0, "wait_sum": 0.0, "admitted": 0, "vulnerability": p["vulnerability"]})
        z["resolved"] += 1
        if p["status"] == "unmet":
            z["unmet"] += 1
        else:
            z["admitted"] += 1
            z["wait_sum"] += p["admitted_at"] - p["arrival"]
    zone_stats = {
        zid: {
            "resolved": int(v["resolved"]), "unmet": int(v["unmet"]),
            "unmet_fraction": round(v["unmet"] / v["resolved"], 4) if v["resolved"] else 0.0,
            "avg_wait_hours": round(v["wait_sum"] / v["admitted"], 3) if v["admitted"] else None,
            "vulnerability": v["vulnerability"],
        }
        for zid, v in sorted(by_zone.items())
    }
    eligible = [v for v in zone_stats.values() if v["resolved"] >= 10]
    disparity = (max(v["unmet_fraction"] for v in eligible) - min(v["unmet_fraction"] for v in eligible)) if eligible else 0.0
    ranked = sorted(zone_stats.items(), key=lambda kv: -kv[1]["vulnerability"])
    third = max(1, len(ranked) // 3)

    def frac(items):
        r = sum(v["resolved"] for _, v in items)
        return sum(v["unmet"] for _, v in items) / r if r else 0.0

    gap = frac(ranked[:third]) - frac(ranked[third:])

    by_hospital: dict[str, dict[str, Any]] = {}
    for hid in (snaps[0]["hospitals"] if snaps else {}):
        hs = [s["hospitals"][hid] for s in snaps]
        by_hospital[hid] = {
            "overload_hours": sum(1 for h in hs if h["overloaded"]),
            "shortage_hours": sum(1 for h in hs if h["shortage"]),
            "peak_occupancy": round(max(h["occ_ratio"] for h in hs), 4),
            "admissions": sum(1 for p in admitted if p["hospital"] == hid),
            "critical_hours": sum(1 for h in hs if h["status"] in ("critical", "offline")),
        }

    status_hours: dict[str, int] = {}
    for s in snaps:
        status_hours[s["network_status"]] = status_hours.get(s["network_status"], 0) + 1

    return {
        "metrics_version": METRICS_VERSION,
        "demand_total": len(pts),
        "demand_resolved": resolved,
        "demand_censored": len(censored),
        "admitted": len(admitted),
        "unmet_demand": len(unmet),
        "unmet_fraction": round(len(unmet) / resolved, 4) if resolved else 0.0,
        "unmet_by_reason": {r: sum(1 for p in unmet if p["reason"] == r) for r in sorted({p["reason"] for p in unmet})},
        "avg_wait_hours": round(mean(waits), 4) if waits else 0.0,
        "p90_wait_hours": round(float(np.percentile(waits, 90)), 4) if waits else 0.0,
        "overload_hours": overload,
        "shortage_hours": shortage,
        "recovery_hours": recovery,
        "recovery_censored": censored_recovery,
        "resource_utilisation": round(mean(utils), 4) if utils else 0.0,
        "access_disparity": round(disparity, 4),
        "vulnerable_gap": round(gap, 4),
        "transport_minutes": round(sum(p["travel_min"] for p in pts if p["status"] in ("admitted", "unmet")), 1),
        "ambulance_minutes": sim.get("ambulance_minutes", 0.0),
        "redirects": sum(p["redirects"] for p in pts),
        "cascade_records": len(sim.get("propagation", [])),
        "cascade_max_depth": max((r["depth"] for r in sim.get("propagation", [])), default=0),
        "peak_waiting": max((s["waiting"] for s in snaps), default=0),
        "network_status_hours": status_hours,
        "zones": zone_stats,
        "hospitals": by_hospital,
    }


# ----------------------------------------------------------------- statistics


def describe(values: list[Optional[float]]) -> dict[str, Any]:
    vals = [float(v) for v in values if v is not None and not (isinstance(v, float) and math.isnan(v))]
    n = len(vals)
    out: dict[str, Any] = {"n": n, "n_missing": len(values) - n}
    if n == 0:
        return out | {"mean": None, "median": None, "std": None, "min": None, "max": None, "ci95": None}
    sd = float(np.std(vals, ddof=1)) if n > 1 else 0.0
    ci = None
    if n > 1:
        h = sps.t.ppf(0.975, n - 1) * sd / math.sqrt(n)
        ci = [round(mean(vals) - h, 4), round(mean(vals) + h, 4)]
    return out | {
        "mean": round(mean(vals), 4), "median": round(median(vals), 4), "std": round(sd, 4),
        "min": round(min(vals), 4), "max": round(max(vals), 4), "ci95": ci,
    }


def paired_difference(a: list[Optional[float]], b: list[Optional[float]]) -> dict[str, Any]:
    """Difference b - a over trials where both are present (same seed = paired)."""
    pairs = [(x, y) for x, y in zip(a, b) if x is not None and y is not None]
    diffs = [y - x for x, y in pairs]
    out = describe(diffs)
    out["test"] = None
    out["p_value"] = None
    out["note"] = None
    if len(diffs) >= 6 and any(abs(d) > 1e-12 for d in diffs):
        try:
            res = sps.wilcoxon(diffs, zero_method="zsplit")
            out["test"] = "Wilcoxon signed-rank (two-sided)"
            out["p_value"] = round(float(res.pvalue), 5)
        except ValueError as exc:  # pragma: no cover
            out["note"] = f"test not run: {exc}"
    elif len(diffs) < 6:
        out["note"] = "Fewer than 6 paired trials: no significance test reported."
    else:
        out["note"] = "All paired differences are zero."
    return out

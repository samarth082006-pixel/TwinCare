"""Scenario templates and deterministic scenario validation."""
from __future__ import annotations

from typing import Any

from app.schemas.scenario import DisruptionEvent, DisruptionType, ScenarioIn, ValidationResult

# Which entity kind each disruption type may target.
TARGET_KIND = {
    DisruptionType.heatwave: "zone",
    DisruptionType.demand_surge: "zone",
    DisruptionType.workforce_shortage: "hospital",
    DisruptionType.supply_disruption: "depot",
    DisruptionType.transport_disruption: "connection_or_zone",
    DisruptionType.infrastructure_disruption: "hospital",
    DisruptionType.mass_casualty: "zone",
}

DISRUPTION_INFO = {
    DisruptionType.heatwave: {
        "label": "Heatwave",
        "effect": "Raises demand in target zones; more vulnerable zones are affected more (multiplier scaled by 0.5 + vulnerability).",
        "uses": ["demand_multiplier"],
    },
    DisruptionType.demand_surge: {
        "label": "Emergency demand surge",
        "effect": "Multiplies demand in target zones uniformly.",
        "uses": ["demand_multiplier"],
    },
    DisruptionType.workforce_shortage: {
        "label": "Workforce shortage",
        "effect": "Removes a fraction (severity) of on-duty staff at target hospitals.",
        "uses": ["severity"],
    },
    DisruptionType.supply_disruption: {
        "label": "Supply chain disruption",
        "effect": "Reduces target depots' distribution capacity by severity.",
        "uses": ["severity"],
    },
    DisruptionType.transport_disruption: {
        "label": "Transportation disruption",
        "effect": "Multiplies travel time on target links by (1 + 3 x severity); severity >= 0.9 closes the link.",
        "uses": ["severity"],
    },
    DisruptionType.infrastructure_disruption: {
        "label": "Hospital infrastructure disruption",
        "effect": "Removes a fraction (severity) of usable beds at target hospitals.",
        "uses": ["severity"],
    },
    DisruptionType.mass_casualty: {
        "label": "Major accident",
        "effect": "A set number of injured people (casualties) arrive from one zone over the event window, on top of normal demand. Severity is the share who need ICU care; the rest need ordinary hospital care.",
        "uses": ["casualties", "severity"],
    },
}


def _ev(type_, targets, start, duration, severity=0.5, mult=None, casualties=None) -> dict[str, Any]:
    return DisruptionEvent(
        type=type_, targets=targets, start_hour=start, duration_hours=duration,
        severity=severity, demand_multiplier=mult, casualties=casualties,
    ).model_dump(mode="json")


ALL_ZONES = [f"Z{i:02d}" for i in range(1, 16)]

TEMPLATES: list[dict[str, Any]] = [
    {
        "key": "normal", "name": "Normal Operations", "category": "control",
        "description": "No disruption. Control condition for comparison.",
        "disruption_events": [],
    },
    {
        "key": "heatwave", "name": "Heatwave", "category": "heatwave",
        "description": "A three-day heatwave raises emergency demand, most in vulnerable zones.",
        "disruption_events": [_ev(DisruptionType.heatwave, ALL_ZONES, 6, 40, mult=1.7)],
    },
    {
        "key": "demand_surge", "name": "Emergency Demand Surge", "category": "demand_surge",
        "description": "An abnormal surge of arrivals in the central and northern zones.",
        "disruption_events": [_ev(DisruptionType.demand_surge, ["Z07", "Z08", "Z09", "Z12", "Z13", "Z14"], 8, 24, mult=2.2)],
    },
    {
        "key": "workforce", "name": "Workforce Shortage", "category": "workforce_shortage",
        "description": "Staff absence at the two tertiary hospitals.",
        "disruption_events": [_ev(DisruptionType.workforce_shortage, ["H01", "H04"], 6, 40, severity=0.4)],
    },
    {
        "key": "supply", "name": "Supply Chain Disruption", "category": "supply_disruption",
        "description": "The north depot loses most of its distribution capacity.",
        "disruption_events": [_ev(DisruptionType.supply_disruption, ["D01"], 0, 44, severity=0.85)],
    },
    {
        "key": "transport", "name": "Transportation Disruption", "category": "transport_disruption",
        "description": "Flooding closes road links around Richmond Town City Hospital.",
        "disruption_events": [_ev(DisruptionType.transport_disruption, ["H04"], 6, 36, severity=0.95)],
    },
    {
        "key": "infrastructure", "name": "Hospital Infrastructure Disruption", "category": "infrastructure_disruption",
        "description": "A power failure removes half the usable beds at Sanjaynagar General Hospital.",
        "disruption_events": [_ev(DisruptionType.infrastructure_disruption, ["H01"], 10, 30, severity=0.5)],
    },
    {
        "key": "accident", "name": "Major Accident", "category": "mass_casualty",
        "description": "A multi-vehicle crash in Koramangala: 40 injured arrive over 2 hours, about 1 in 3 needing ICU care, and traffic around the site slows to a crawl for 4 hours.",
        "disruption_events": [
            _ev(DisruptionType.mass_casualty, ["Z08"], 18, 2, severity=0.35, casualties=40),
            _ev(DisruptionType.transport_disruption, ["Z08"], 18, 4, severity=0.7),
        ],
    },
    {
        "key": "compound", "name": "Compound Emergency", "category": "compound",
        "description": "Heatwave, staff shortage and a supply depot disruption at the same time.",
        "disruption_events": [
            _ev(DisruptionType.heatwave, ALL_ZONES, 4, 40, mult=1.6),
            _ev(DisruptionType.workforce_shortage, ["H01", "H02"], 12, 30, severity=0.35),
            _ev(DisruptionType.supply_disruption, ["D01"], 0, 44, severity=0.8),
        ],
    },
    {
        "key": "blackout", "name": "Operation Blackout", "category": "compound",
        "description": "Extreme heatwave, demand surge, staffing shortages, a depot outage and closed transport links.",
        "disruption_events": [
            _ev(DisruptionType.heatwave, ALL_ZONES, 2, 42, mult=1.9),
            _ev(DisruptionType.demand_surge, ["Z08", "Z13"], 12, 18, mult=1.6),
            _ev(DisruptionType.workforce_shortage, ["H01", "H04"], 10, 34, severity=0.35),
            _ev(DisruptionType.supply_disruption, ["D02"], 0, 44, severity=0.9),
            _ev(DisruptionType.transport_disruption, ["Z05", "Z10"], 8, 30, severity=0.95),
        ],
    },
]


def template(key: str) -> dict[str, Any]:
    for t in TEMPLATES:
        if t["key"] == key:
            return t
    raise KeyError(key)


def _entity_ids(network: dict[str, Any]) -> dict[str, set[str]]:
    return {
        "zone": {z["id"] for z in network["zones"]},
        "hospital": {h["id"] for h in network["hospitals"]},
        "depot": {d["id"] for d in network["depots"]},
        "connection": {c["id"] for c in network["connections"]},
    }


def validate_scenario(scenario: ScenarioIn, network: dict[str, Any]) -> ValidationResult:
    """Reject invalid or contradictory configurations with clear explanations."""
    errors: list[str] = []
    warnings: list[str] = []
    ids = _entity_ids(network)
    dur = scenario.simulation_duration

    for n, ev in enumerate(scenario.disruption_events, start=1):
        label = f"Disruption {n} ({DISRUPTION_INFO[ev.type]['label']})"
        kind = TARGET_KIND[ev.type]
        if not ev.targets:
            errors.append(f"{label}: select at least one target.")
        allowed = ids["connection"] | ids["zone"] | ids["hospital"] if kind == "connection_or_zone" else ids[kind]
        bad = [t for t in ev.targets if t not in allowed]
        if bad:
            want = "connections, zones or hospitals" if kind == "connection_or_zone" else f"{kind}s"
            errors.append(f"{label}: {', '.join(bad)} are not valid {want}.")
        if len(set(ev.targets)) != len(ev.targets):
            errors.append(f"{label}: a target is listed twice.")
        if ev.start_hour >= dur:
            errors.append(f"{label}: starts at hour {ev.start_hour:g}, after the {dur} h simulation ends.")
        elif ev.end_hour > dur:
            warnings.append(f"{label}: runs past the end of the simulation (hour {ev.end_hour:g} > {dur}); it will be cut off.")
        if ev.type == DisruptionType.mass_casualty:
            if ev.casualties is None:
                errors.append(f"{label}: set the number of injured people (5 to 200).")
            if len(ev.targets) > 1:
                errors.append(f"{label}: an accident happens in one place; choose a single zone.")
            if ev.duration_hours > 12:
                warnings.append(f"{label}: casualties arriving over {ev.duration_hours:g} h is long for a single accident; 1 to 4 h is typical.")
        elif ev.casualties is not None:
            errors.append(f"{label}: number of injured only applies to a major accident.")
        if ev.type in (DisruptionType.heatwave, DisruptionType.demand_surge):
            if ev.demand_multiplier is None:
                errors.append(f"{label}: set a demand multiplier between 1.0 and 4.0.")
            elif ev.demand_multiplier < 1.05:
                warnings.append(f"{label}: a multiplier of {ev.demand_multiplier:g} has almost no effect.")
        else:
            if ev.demand_multiplier is not None:
                errors.append(f"{label}: demand multiplier only applies to heatwave and demand surge.")
            if ev.severity <= 0.0:
                errors.append(f"{label}: severity must be above 0.")
        if ev.type == DisruptionType.infrastructure_disruption and ev.severity >= 1.0:
            warnings.append(f"{label}: severity 1.0 takes target hospitals fully offline.")

    # Contradiction check: same type on the same target with overlapping windows.
    evs = scenario.disruption_events
    for a in range(len(evs)):
        for b in range(a + 1, len(evs)):
            ea, eb = evs[a], evs[b]
            if ea.type != eb.type:
                continue
            shared = set(ea.targets) & set(eb.targets)
            overlap = ea.start_hour < eb.end_hour and eb.start_hour < ea.end_hour
            if shared and overlap:
                errors.append(
                    f"Disruptions {a + 1} and {b + 1} both apply {DISRUPTION_INFO[ea.type]['label'].lower()} to "
                    f"{', '.join(sorted(shared))} in overlapping windows. Merge them into one disruption."
                )

    all_h = ids["hospital"]
    infra_targets = {t for e in evs if e.type == DisruptionType.infrastructure_disruption and e.severity >= 0.9 for t in e.targets}
    if infra_targets and infra_targets >= all_h:
        errors.append("Every hospital would be taken offline at once; the network would have no capacity to simulate.")
    if not evs:
        warnings.append("No disruptions: this scenario is a control condition.")
    return ValidationResult(valid=not errors, errors=errors, warnings=warnings)

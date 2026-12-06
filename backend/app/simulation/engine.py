"""Discrete-event simulation of the healthcare network (SimPy).

Time unit: simulated hours. Determinism: every random draw comes from numpy
generators seeded from the run seed, and all synthetic demand (arrival times,
zones, urgency classes, transport needs, lengths of stay) is generated *before*
the run starts, independently of the allocation strategy. Two runs with the same
scenario and seed therefore face identical demand (common random numbers), which
makes paired strategy comparisons meaningful.

Cascades are not scripted. They emerge from the state transitions below:
    depot capacity drops -> deliveries fall short -> hospital stock < threshold
    -> hospital is degraded (intake halved) -> admissions rejected -> patients are
    redirected -> neighbours fill up and overload -> zones accumulate unmet demand.
Each link of such a chain is recorded as a failure-propagation record when the
transition actually happens.
"""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import numpy as np
import simpy

from app.core.config import SIMULATION_MODEL_VERSION
from app.optimisation import allocation as opt
from app.simulation.network import TravelModel

# ----------------------------------------------------------------- model constants
URGENCY_SHARE = (0.12, 0.35, 0.53)  # abstract demand classes 1 (most urgent) .. 3
URGENCY_LOS_H = (18.0, 28.0, 10.0)  # mean length of stay (exponential), hours
TRANSPORT_PROB = (1.0, 0.4, 0.05)  # share of each class needing an ambulance
CONSUMPTION = {1: {"consumables": 6.0, "critical_kits": 1.0}, 2: {"consumables": 3.0}, 3: {"consumables": 1.0}}
SAFE_OCCUPANCY = 0.90  # overload threshold (fraction of effective beds)
SHORTAGE_THRESHOLD = 0.25  # stock below this fraction of par = shortage
DEGRADED_INTAKE_FACTOR = 0.5  # intake capacity multiplier while in shortage
MAX_WAIT_H = 8.0  # demand not admitted within this window counts as unmet
RETRY_H = 0.5
HANDOVER_H = 0.25
DELIVERY_INTERVAL_H = 8.0
PLANNING_INTERVAL_H = 4.0
MAX_REDIRECTS = 3
INITIAL_LOS_MEAN_H = 16.0
MAX_EVENTS = 40_000

MODEL_ASSUMPTIONS = {
    "time_unit": "simulated hour",
    "urgency_share": URGENCY_SHARE,
    "mean_length_of_stay_hours": URGENCY_LOS_H,
    "ambulance_need_probability": TRANSPORT_PROB,
    "resource_consumption_per_admission": CONSUMPTION,
    "safe_occupancy_fraction": SAFE_OCCUPANCY,
    "shortage_threshold_fraction_of_par": SHORTAGE_THRESHOLD,
    "degraded_intake_factor": DEGRADED_INTAKE_FACTOR,
    "max_wait_hours_before_unmet": MAX_WAIT_H,
    "delivery_interval_hours": DELIVERY_INTERVAL_H,
    "planning_interval_hours": PLANNING_INTERVAL_H,
    "diurnal_demand_amplitude": 0.25,
    "notes": [
        "Urgency classes are abstract demand classes for infrastructure modelling, not clinical triage.",
        "Class 1 demand needs a secondary or tertiary facility, an ICU place and one critical kit.",
        "Resource quantities are model assumptions, not clinical prescriptions.",
    ],
}

STRATEGIES = ("baseline", "coordinated", "equity")


def diurnal(t: float) -> float:
    return 1.0 + 0.25 * math.sin(2 * math.pi * (t - 8.0) / 24.0)


# ----------------------------------------------------------------- state objects
@dataclass
class HospitalState:
    id: str
    name: str
    ftype: str
    total_beds: int
    staff_base: int
    ratio: float
    icu_cap: int
    intake_base: int
    depot: str
    par: dict[str, float]
    inventory: dict[str, float]
    occupied: int = 0
    icu_occ: int = 0
    reserved: int = 0
    infra_cut: float = 0.0
    staff_cut: float = 0.0
    surge_beds: int = 0
    staff_bonus: int = 0
    adm_hour: int = 0
    rej_hour: int = 0
    shortage: set = field(default_factory=set)
    overloaded: bool = False
    discharges: list = field(default_factory=list)  # (time, icu) of current patients
    under_delivered: bool = False

    @property
    def beds_eff(self) -> int:
        return max(0, int(round(self.total_beds * (1 - self.infra_cut))) + self.surge_beds)

    @property
    def staff(self) -> int:
        return max(0, int(round(self.staff_base * (1 - self.staff_cut))) + self.staff_bonus)

    @property
    def staff_limit(self) -> int:
        return int(self.staff * self.ratio)

    @property
    def intake_cap(self) -> int:
        cap = self.intake_base * (DEGRADED_INTAKE_FACTOR if self.shortage else 1.0)
        return int(math.floor(cap * (1 - self.infra_cut)))

    def occ_ratio(self) -> float:
        b = self.beds_eff
        return self.occupied / b if b > 0 else 1.0


@dataclass
class AmbulanceState:
    id: str
    base: str
    location: str
    status: str = "available"
    destination: Optional[str] = None
    busy_minutes: float = 0.0


@dataclass
class Patient:
    id: int
    zone: str
    urgency: int
    arrival: float
    transport: bool
    los: float
    vulnerability: float
    hospital: Optional[str] = None
    admitted_at: Optional[float] = None
    status: str = "pending"
    travel_min: float = 0.0
    redirects: int = 0
    reason: Optional[str] = None

    @property
    def group(self) -> str:
        return "critical" if self.urgency == 1 else "general"


# ----------------------------------------------------------------- demand generation
def zone_multiplier(zone: dict[str, Any], t: float, events: list[dict[str, Any]]) -> float:
    m = 1.0
    for ev in events:
        if ev["type"] not in ("heatwave", "demand_surge") or zone["id"] not in ev["targets"]:
            continue
        if ev["start_hour"] <= t < ev["start_hour"] + ev["duration_hours"]:
            mult = ev.get("demand_multiplier") or 1.0
            if ev["type"] == "heatwave":
                mult = 1.0 + (mult - 1.0) * (0.5 + zone["vulnerability_score"])
            m *= mult
    return m


def accident_rate(zid: str, t: float, events: list[dict[str, Any]]) -> float:
    """Extra arrivals per hour from a major accident in this zone, while casualties are arriving."""
    r = 0.0
    for ev in events:
        if ev["type"] == "mass_casualty" and ev.get("casualties") and zid in ev["targets"] and ev["start_hour"] <= t < ev["start_hour"] + ev["duration_hours"]:
            r += ev["casualties"] / ev["duration_hours"]
    return r


def generate_demand(network: dict[str, Any], events: list[dict[str, Any]], duration: float, seed: int) -> list[Patient]:
    """Thinned non-homogeneous Poisson arrivals per zone. Independent of strategy."""
    patients: list[Patient] = []
    for k, z in enumerate(sorted(network["zones"], key=lambda z: z["id"])):
        rng = np.random.default_rng([seed, 1, k])
        peak = max([zone_multiplier(z, t, events) for t in np.arange(0, duration, 0.25)] + [1.0])
        lam_max = z["demand_rate"] * 1.25 * peak
        t = 0.0
        while True:
            t += rng.exponential(1.0 / lam_max)
            if t >= duration:
                break
            accept = rng.random()
            lam = z["demand_rate"] * diurnal(t) * zone_multiplier(z, t, events)
            u = rng.choice(3, p=URGENCY_SHARE) + 1
            tr = rng.random() < TRANSPORT_PROB[u - 1]
            los = max(2.0, rng.exponential(URGENCY_LOS_H[u - 1]))
            if accept <= lam / lam_max:
                patients.append(Patient(0, z["id"], int(u), float(t), bool(tr), float(los), z["vulnerability_score"]))
    # Major accidents: a fixed number of injured from one zone, spread over the event window.
    # Drawn from their own seeded stream, so they are identical for every strategy and do not
    # disturb the ordinary arrivals above. Severity is the share needing ICU (class 1); the rest
    # are class 2. Ambulance need and length of stay follow the class, like any other patient.
    vuln = {z["id"]: z["vulnerability_score"] for z in network["zones"]}
    for k, ev in enumerate(events):
        if ev["type"] != "mass_casualty" or not ev.get("casualties"):
            continue
        rng = np.random.default_rng([seed, 2, k])
        start, end = ev["start_hour"], min(ev["start_hour"] + ev["duration_hours"], duration)
        if end <= start:
            continue
        zid = ev["targets"][0]
        for _ in range(int(ev["casualties"])):
            t = float(rng.uniform(start, end))
            u = 1 if rng.random() < ev["severity"] else 2
            tr = bool(rng.random() < TRANSPORT_PROB[u - 1])
            los = max(2.0, float(rng.exponential(URGENCY_LOS_H[u - 1])))
            patients.append(Patient(0, zid, u, t, tr, los, vuln.get(zid, 0.0)))
    patients.sort(key=lambda p: (p.arrival, p.zone))
    for n, p in enumerate(patients):
        p.id = n + 1
    return patients


# ----------------------------------------------------------------- the simulation
class Simulation:
    def __init__(
        self,
        network: dict[str, Any],
        scenario: dict[str, Any],
        strategy: str = "baseline",
        seed: int = 42,
        interventions: Optional[dict[str, Any]] = None,
        weights: Optional[dict[str, float]] = None,
        keep_events: bool = True,
        progress: Optional[Callable[[float, dict[str, Any]], None]] = None,
    ):
        if strategy not in STRATEGIES:
            raise ValueError(f"unknown strategy {strategy}")
        self.network = network
        self.scenario = scenario
        self.strategy = strategy
        self.seed = seed
        self.interventions = interventions or {}
        self.weights = opt.Weights.for_strategy(strategy, weights)
        self.keep_events = keep_events
        self.progress = progress
        self.duration = float(scenario.get("simulation_duration", 72))
        self.events_cfg = [dict(e) for e in scenario.get("disruption_events", [])]
        self.env = simpy.Environment()
        self.rng = np.random.default_rng([seed, 2])
        self.travel = TravelModel(network)
        self.zones = {z["id"]: z for z in network["zones"]}
        self.hospitals: dict[str, HospitalState] = {}
        for h in network["hospitals"]:
            self.hospitals[h["id"]] = HospitalState(
                id=h["id"], name=h["name"], ftype=h["facility_type"], total_beds=h["total_beds"],
                staff_base=h["available_staff"], ratio=h["patients_per_staff"], icu_cap=h["icu_capacity"],
                intake_base=h["emergency_capacity"], depot=h["depot_id"], par=dict(h["inventory_par"]),
                inventory=dict(h["inventory"]),
            )
        self.depots = {d["id"]: dict(d, cut=0.0) for d in network["depots"]}
        self.ambulances = {a["id"]: AmbulanceState(a["id"], a["base_zone"], a["current_zone"]) for a in network["ambulances"]}
        self.amb_released = self.env.event()
        self.event_log: list[dict[str, Any]] = []
        self.amb_legs: list[list[Any]] = []
        self.propagation: list[dict[str, Any]] = []
        self.snapshots: list[dict[str, Any]] = []
        self.patients: list[Patient] = []
        self.depth: dict[str, int] = {}
        self.redirect_counts: dict[tuple[str, str, str], int] = defaultdict(int)
        self.recent_redirects: dict[str, list[tuple[float, str]]] = defaultdict(list)
        self.zone_access_logged: dict[str, float] = {}
        self.plan: dict[str, dict[str, dict[str, float]]] = {}
        self.plan_used: dict[tuple[str, str, str], float] = defaultdict(float)
        self.plans: list[dict[str, Any]] = []
        self.waiting: set[int] = set()
        self.zone_hour = defaultdict(lambda: {"arrivals": 0, "served": 0, "unmet": 0})
        self.supply_log: list[dict[str, Any]] = []
        self.ambulance_minutes = 0.0
        self.status_hist: list[str] = []
        self._last_status = "normal"
        self._snap_hours: dict[str, dict[str, Any]] = {}
        self.active: dict[int, bool] = {}

    # --------------------------------------------------------------- logging helpers
    def log(self, type_: str, entity: Optional[str], detail: str, **data: Any) -> None:
        if not self.keep_events and not type_.startswith(("disruption", "shortage", "overload", "status", "intervention", "plan")):
            return
        if len(self.event_log) >= MAX_EVENTS:
            return
        rec = {"t": round(self.env.now, 3), "type": type_, "entity": entity, "detail": detail}
        if data:
            rec["data"] = data
        self.event_log.append(rec)

    def propagate(self, src: str, dst: str, mechanism: str, detail: str, depth: Optional[int] = None) -> None:
        d = depth if depth is not None else self.depth.get(src, 0) + 1
        if dst not in self.depth or self.depth[dst] > d:
            self.depth[dst] = d
        self.propagation.append({"t": round(self.env.now, 3), "from": src, "to": dst, "mechanism": mechanism, "detail": detail, "depth": d})

    # --------------------------------------------------------------- disruptions
    def _apply_state(self) -> None:
        """Recompute every disruption-driven parameter from the events active now."""
        t = self.env.now
        for h in self.hospitals.values():
            h.infra_cut, h.staff_cut = 0.0, 0.0
        for d in self.depots.values():
            d["cut"] = 0.0
        modifiers: dict[str, float] = {}
        for ev in self.events_cfg:
            if not (ev["start_hour"] <= t < ev["start_hour"] + ev["duration_hours"]):
                continue
            sev = ev["severity"]
            if ev["type"] == "workforce_shortage":
                for hid in ev["targets"]:
                    self.hospitals[hid].staff_cut = max(self.hospitals[hid].staff_cut, sev)
            elif ev["type"] == "infrastructure_disruption":
                for hid in ev["targets"]:
                    self.hospitals[hid].infra_cut = max(self.hospitals[hid].infra_cut, sev)
            elif ev["type"] == "supply_disruption":
                for did in ev["targets"]:
                    self.depots[did]["cut"] = max(self.depots[did]["cut"], sev)
            elif ev["type"] == "transport_disruption":
                mult = math.inf if sev >= 0.9 else 1.0 + 3.0 * sev
                for target in ev["targets"]:
                    for c in self.network["connections"]:
                        if c["id"] == target or target in (c["source"], c["target"]):
                            modifiers[c["id"]] = max(modifiers.get(c["id"], 1.0), mult)
        self.travel.set_modifiers(modifiers)

    def disruption_process(self, ev: dict[str, Any], n: int):
        yield self.env.timeout(ev["start_hour"])
        info = {
            "heatwave": "Heatwave raises demand", "demand_surge": "Demand surge",
            "workforce_shortage": "Staff absence", "supply_disruption": "Depot distribution reduced",
            "transport_disruption": "Route disruption", "infrastructure_disruption": "Hospital capacity reduction",
            "mass_casualty": "Major accident",
        }[ev["type"]]
        self._apply_state()
        sev_txt = (f"{ev['casualties']} injured, {ev['severity']:.0%} critical" if ev["type"] == "mass_casualty"
                   else f"x{ev['demand_multiplier']:g}" if ev.get("demand_multiplier") else f"severity {ev['severity']:.0%}")
        self.log("disruption_start", ",".join(ev["targets"]), f"{info} ({sev_txt}) on {', '.join(ev['targets'])}", index=n, kind=ev["type"])
        for target in ev["targets"]:
            self.propagate("scenario", target, "disruption", f"{info} ({sev_txt})", depth=0)
            if ev["type"] == "workforce_shortage":
                self.log("staff_absence", target, f"{self.hospitals[target].name}: on-duty staff falls to {self.hospitals[target].staff}")
            elif ev["type"] == "infrastructure_disruption":
                self.log("capacity_reduction", target, f"{self.hospitals[target].name}: usable beds fall to {self.hospitals[target].beds_eff}")
            elif ev["type"] == "supply_disruption":
                self.log("supply_disruption", target, f"{self.depots[target]['name']}: distribution capacity cut by {ev['severity']:.0%}")
            elif ev["type"] == "transport_disruption":
                self.log("route_disruption", target, f"Links at {target} {'closed' if ev['severity'] >= 0.9 else 'slowed'}")
        if self.strategy != "baseline":
            self.replan("disruption onset")
        end = min(ev["start_hour"] + ev["duration_hours"], self.duration)
        yield self.env.timeout(max(0.0, end - self.env.now))
        self._apply_state()
        self.log("disruption_end", ",".join(ev["targets"]), f"{info} ends on {', '.join(ev['targets'])}", index=n, kind=ev["type"])
        if self.strategy != "baseline":
            self.replan("disruption ended")

    # --------------------------------------------------------------- interventions
    def intervention_process(self):
        iv = self.interventions
        start = float(iv.get("start_hour", 0.0))
        yield self.env.timeout(start)
        for hid, beds in (iv.get("surge_beds") or {}).items():
            if hid in self.hospitals:
                self.hospitals[hid].surge_beds = int(beds)
                self.log("intervention", hid, f"Surge capacity: +{int(beds)} beds at {self.hospitals[hid].name}")
        for mv in iv.get("staff_redeployment") or []:
            src, dst, n = self.hospitals.get(mv["from"]), self.hospitals.get(mv["to"]), int(mv["count"])
            if src and dst and n > 0:
                src.staff_bonus -= n
                dst.staff_bonus += n
                self.log("intervention", dst.id, f"Staff redeployment: {n} staff from {src.name} to {dst.name}")
        for mv in iv.get("ambulance_prepositioning") or []:
            a = self.ambulances.get(mv["ambulance_id"])
            if a and mv["zone"] in self.zones:
                a.base = mv["zone"]
                if a.status == "available":
                    a.location = mv["zone"]
                self.log("intervention", a.id, f"Ambulance {a.id} pre-positioned to {self.zones[mv['zone']]['name']}")
        if iv.get("supply_rebalancing"):
            self.log("intervention", None, "Inter-hospital supply rebalancing enabled")
        if iv.get("cross_depot_coverage"):
            self.log("intervention", None, "Cross-depot supply coverage enabled")
        if self.strategy != "baseline":
            self.replan("interventions applied")

    # --------------------------------------------------------------- admission rules
    def can_admit(self, h: HospitalState, p: Patient, count_reserved: bool) -> tuple[bool, str]:
        if h.beds_eff <= 0:
            return False, "offline"
        if p.urgency == 1 and h.ftype not in opt.CRITICAL_ELIGIBLE:
            return False, "ineligible"
        occ = h.occupied + (h.reserved if count_reserved else 0)
        if occ >= h.beds_eff:
            return False, "beds_full"
        if occ >= h.staff_limit:
            return False, "staff_limit"
        if p.urgency == 1 and h.icu_occ >= h.icu_cap:
            return False, "icu_full"
        if h.adm_hour >= h.intake_cap:
            return False, "intake_limit"
        for r, q in CONSUMPTION[p.urgency].items():
            if h.inventory.get(r, 0.0) < q:
                return False, "supplies_out"
        return True, "ok"

    def admit(self, h: HospitalState, p: Patient) -> None:
        h.occupied += 1
        h.adm_hour += 1
        icu = p.urgency == 1
        if icu:
            h.icu_occ += 1
        for r, q in CONSUMPTION[p.urgency].items():
            h.inventory[r] -= q
        p.hospital, p.admitted_at, p.status = h.id, self.env.now, "admitted"
        self.zone_hour[(p.zone, int(self.env.now))]["served"] += 1
        h.discharges.append((self.env.now + p.los, icu))
        self.log("patient_admission", h.id, f"P{p.id} admitted to {h.name} after {(self.env.now - p.arrival) * 60:.0f} min", patient=p.id, zone=p.zone, urgency=p.urgency)
        self.env.process(self.discharge(h, p.los, icu, p.id))
        self.check_hospital(h)

    def discharge(self, h: HospitalState, los: float, icu: bool, pid: Optional[int]):
        yield self.env.timeout(los)
        h.occupied -= 1
        if icu:
            h.icu_occ -= 1
        h.discharges = [d for d in h.discharges if d[0] > self.env.now + 1e-9]
        if pid is not None:
            self.log("patient_discharge", h.id, f"P{pid} discharged from {h.name}", patient=pid)
        self.check_hospital(h)

    def check_hospital(self, h: HospitalState) -> None:
        """Track overload and shortage transitions; record cascade links when they happen."""
        over = h.occ_ratio() >= SAFE_OCCUPANCY
        if over and not h.overloaded:
            h.overloaded = True
            self.log("overload_start", h.id, f"{h.name} above safe occupancy ({h.occupied}/{h.beds_eff} beds)")
            sources = sorted({s for (t, s) in self.recent_redirects[h.id] if t >= self.env.now - 6})
            if sources:
                for s in sources:
                    self.propagate(s, h.id, "overload_from_redirects", f"{h.name} overloaded after receiving redirected demand from {self.hospitals[s].name}")
        elif not over and h.overloaded and h.occ_ratio() < SAFE_OCCUPANCY - 0.03:
            h.overloaded = False
            self.log("overload_end", h.id, f"{h.name} back below safe occupancy")
        for r, par in h.par.items():
            if par <= 0:
                continue
            low = h.inventory.get(r, 0.0) < SHORTAGE_THRESHOLD * par
            if low and r not in h.shortage:
                h.shortage.add(r)
                self.log("shortage_start", h.id, f"{h.name}: {r.replace('_', ' ')} below {SHORTAGE_THRESHOLD:.0%} of par; intake reduced")
                if h.under_delivered and self.depots[h.depot]["cut"] > 0:
                    self.propagate(h.depot, h.id, "supply_shortage", f"Reduced deliveries from {self.depots[h.depot]['name']} left {h.name} short of {r.replace('_', ' ')}")
                else:
                    self.propagate("demand", h.id, "supply_shortage", f"Consumption outpaced deliveries at {h.name}", depth=self.depth.get(h.id, 1))
            elif not low and r in h.shortage and h.inventory.get(r, 0.0) >= (SHORTAGE_THRESHOLD + 0.05) * par:
                h.shortage.discard(r)
                self.log("shortage_end", h.id, f"{h.name}: {r.replace('_', ' ')} restored")

    # --------------------------------------------------------------- ambulances
    def nearest_ambulance(self, zone: str) -> Optional[AmbulanceState]:
        avail = [a for a in self.ambulances.values() if a.status == "available"]
        if not avail:
            return None
        return min(avail, key=lambda a: (self.travel.minutes(a.location, zone), a.id))

    def acquire_ambulance(self, p: Patient):
        deadline = p.arrival + MAX_WAIT_H
        while True:
            a = self.nearest_ambulance(p.zone)
            if a is not None and math.isfinite(self.travel.minutes(a.location, p.zone)):
                a.status, a.destination = "dispatched", p.zone
                return a
            remaining = deadline - self.env.now
            if remaining <= 0:
                return None
            yield self.env.any_of([self.amb_released, self.env.timeout(min(remaining, 1.0))])

    def release_ambulance(self, a: AmbulanceState, at: str):
        a.status, a.destination = "returning", a.base
        back = self.travel.minutes(at, a.base)
        back = back if math.isfinite(back) else 30.0
        self.ambulance_minutes += back
        self.leg(a.id, back, at, a.base, "returning")
        yield self.env.timeout(back / 60.0)
        a.location, a.status, a.destination = a.base, "available", None
        ev, self.amb_released = self.amb_released, self.env.event()
        ev.succeed()

    # --------------------------------------------------------------- hospital choice
    def reachable(self, frm: str, p: Patient) -> list[str]:
        out = []
        for hid, h in self.hospitals.items():
            if p.urgency == 1 and h.ftype not in opt.CRITICAL_ELIGIBLE:
                continue
            t = self.travel.minutes(frm, hid)
            if math.isfinite(t) and t <= opt.MAX_TRAVEL_MIN * 1.6:
                out.append(hid)
        return sorted(out, key=lambda j: (self.travel.minutes(frm, j), j))

    def choose_coordinated(self, frm: str, p: Patient) -> Optional[str]:
        feasible = [j for j in self.reachable(frm, p) if self.can_admit(self.hospitals[j], p, True)[0]]
        if not feasible:
            return None
        plan_zone = self.plan.get(p.zone, {})
        best, best_room = None, 0.5
        for j in feasible:
            room = plan_zone.get(j, {}).get(p.group, 0.0) - self.plan_used[(p.zone, j, p.group)]
            if room > best_room:
                best, best_room = j, room
        choice = best or feasible[0]
        self.plan_used[(p.zone, choice, p.group)] += 1
        return choice

    def go(self, p: Patient, frm: str, to: str):
        mins = self.travel.minutes(frm, to)
        mins = mins if math.isfinite(mins) else 60.0
        p.travel_min += mins
        yield self.env.timeout(mins / 60.0)

    # --------------------------------------------------------------- patient flow
    def patient_process(self, p: Patient):
        self.zone_hour[(p.zone, int(p.arrival))]["arrivals"] += 1
        self.log("patient_arrival", p.zone, f"P{p.id} (class {p.urgency}) arrives from {self.zones[p.zone]['name']}", patient=p.id, urgency=p.urgency)
        amb: Optional[AmbulanceState] = None
        loc = p.zone
        deadline = p.arrival + MAX_WAIT_H
        if p.transport:
            amb = yield from self.acquire_ambulance(p)
            if amb is None:
                return self.fail(p, "no_ambulance")
            pickup = self.travel.minutes(amb.location, p.zone)
            self.ambulance_minutes += pickup
            self.log("ambulance_dispatch", amb.id, f"{amb.id} dispatched to P{p.id} in {self.zones[p.zone]['name']} ({pickup:.0f} min)", patient=p.id)
            self.leg(amb.id, pickup, amb.location, p.zone, "dispatched")
            yield self.env.timeout(pickup / 60.0)
            amb.location, amb.status = p.zone, "transporting"

        tried: list[str] = []
        self.waiting.add(p.id)
        retry = RETRY_H * (0.5 if (self.strategy == "equity" and p.vulnerability >= 0.5) else 1.0)
        while self.env.now < deadline:
            if self.strategy == "baseline":
                options = [j for j in self.reachable(loc, p) if j not in tried]
                if not options or len(tried) >= MAX_REDIRECTS:
                    target = tried[-1] if tried else None
                    if target is None:
                        break
                    ok, reason = self.can_admit(self.hospitals[target], p, False)
                    if ok:
                        break
                    yield self.env.timeout(retry)
                    continue
                target = options[0]
            else:
                target = self.choose_coordinated(loc, p)
                if target is None:
                    yield self.env.timeout(retry)
                    continue
                self.hospitals[target].reserved += 1
            frm = loc
            if amb:
                amb.destination = target
            t_leg = self.env.now
            yield from self.go(p, loc, target)
            if amb:
                self.amb_legs.append([amb.id, round(t_leg, 4), round(self.env.now, 4), frm, target, "transporting"])
                self.ambulance_minutes += self.travel.minutes(frm, target) if math.isfinite(self.travel.minutes(frm, target)) else 60.0
                amb.location = target
                self.log("ambulance_arrival", amb.id, f"{amb.id} arrives at {self.hospitals[target].name} with P{p.id}", patient=p.id)
            loc = target
            h = self.hospitals[target]
            if self.strategy != "baseline":
                h.reserved -= 1
            ok, reason = self.can_admit(h, p, False)
            if ok:
                break
            p.redirects += 1
            tried.append(target)
            h.rej_hour += 1
            nxt = [j for j in self.reachable(loc, p) if j not in tried]
            if nxt:
                self.redirect_counts[(target, nxt[0], reason)] += 1
                self.recent_redirects[nxt[0]].append((self.env.now, target))
                if self.redirect_counts[(target, nxt[0], reason)] == 1:
                    self.propagate(target, nxt[0], "demand_redirect", f"{h.name} could not admit ({reason.replace('_', ' ')}); demand redirected to {self.hospitals[nxt[0]].name}")
            self.log("patient_redirect", target, f"P{p.id} turned away by {h.name} ({reason.replace('_', ' ')})", patient=p.id, reason=reason)
        else:
            target = None

        self.waiting.discard(p.id)
        if target is not None and self.env.now < deadline + 1e-9 and self.can_admit(self.hospitals[target], p, False)[0] and loc == target:
            self.admit(self.hospitals[target], p)
            if amb:
                yield self.env.timeout(HANDOVER_H)
                self.env.process(self.release_ambulance(amb, target))
            return
        if amb:
            self.env.process(self.release_ambulance(amb, loc))
        self.fail(p, "no_capacity")

    def leg(self, amb_id: str, minutes: float, frm: str, to: str, phase: str) -> None:
        """Record a vehicle movement for replay only; it has no effect on the simulation."""
        self.amb_legs.append([amb_id, round(self.env.now, 4), round(self.env.now + minutes / 60.0, 4), frm, to, phase])

    def fail(self, p: Patient, reason: str) -> None:
        self.waiting.discard(p.id)
        p.status, p.reason = "unmet", reason
        self.zone_hour[(p.zone, int(min(self.env.now, self.duration - 1e-6)))]["unmet"] += 1
        self.log("patient_unmet", p.zone, f"P{p.id} from {self.zones[p.zone]['name']} not admitted within {MAX_WAIT_H:g} h ({reason.replace('_', ' ')})", patient=p.id, reason=reason)
        last = self.zone_access_logged.get(p.zone, -1e9)
        if self.env.now - last >= 12:
            self.zone_access_logged[p.zone] = self.env.now
            near = sorted(self.hospitals, key=lambda j: self.travel.minutes(p.zone, j))[:3]
            src = max(near, key=lambda j: self.depth.get(j, -1))
            if self.depth.get(src) is not None:
                self.propagate(src, p.zone, "access_loss", f"{self.zones[p.zone]['name']} accumulating unmet demand; nearby facility {self.hospitals[src].name} constrained")

    def arrivals_process(self):
        for p in self.patients:
            if p.arrival > self.env.now:
                yield self.env.timeout(p.arrival - self.env.now)
            self.env.process(self.patient_process(p))

    # --------------------------------------------------------------- supply chain
    def routes(self) -> dict[str, dict[str, float]]:
        out = {}
        cross = self.strategy != "baseline" or self.interventions.get("cross_depot_coverage")
        for d in self.depots:
            out[d] = {}
            for hid, h in self.hospitals.items():
                if not cross and h.depot != d:
                    continue
                out[d][hid] = self.travel.supply_minutes(d, hid)
        return out

    def supply_process(self):
        while True:
            yield self.env.timeout(DELIVERY_INTERVAL_H)
            self.deliver()

    def deliver(self) -> None:
        cap = {
            d: {r: dep["distribution_capacity"][r] * (1 - dep["cut"]) for r in dep["distribution_capacity"]}
            for d, dep in self.depots.items()
        }
        # Orders: top up to par plus expected consumption until the next delivery.
        needs = {}
        for hid, h in self.hospitals.items():
            needs[hid] = {r: max(0.0, h.par[r] - h.inventory.get(r, 0.0)) for r in h.par}
        routes = self.routes()
        if self.strategy == "baseline" and not self.interventions.get("cross_depot_coverage"):
            plan: dict[str, dict[str, dict[str, float]]] = {d: {} for d in self.depots}
            for d in self.depots:
                own = [hid for hid in routes[d] if math.isfinite(routes[d][hid])]
                for r in cap[d]:
                    total = sum(needs[h][r] for h in own)
                    scale = min(1.0, cap[d][r] / total) if total > 0 else 0.0
                    for hid in own:
                        if needs[hid][r] > 0:
                            plan[d].setdefault(hid, {})[r] = needs[hid][r] * scale
        else:
            prio = {hid: 1.0 + 2.0 * (1 - min(1.0, h.inventory.get("consumables", 0) / h.par["consumables"])) for hid, h in self.hospitals.items()}
            plan = opt.allocate_supply(cap, needs, routes, prio)
        delivered: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
        for d, per_h in plan.items():
            for hid, res in per_h.items():
                for r, q in res.items():
                    delivered[hid][r] += q
                    self.depots[d]["inventory"][r] = max(0.0, self.depots[d]["inventory"][r] - q)
        for hid, h in self.hospitals.items():
            got = delivered.get(hid, {})
            for r, q in got.items():
                h.inventory[r] = min(h.par[r] * 1.2, h.inventory.get(r, 0.0) + q)
            asked = needs[hid].get("consumables", 0.0)
            received = got.get("consumables", 0.0)
            h.under_delivered = asked > 1 and received < 0.8 * asked
            if h.under_delivered and self.depots[h.depot]["cut"] > 0:
                if not any(p["mechanism"] == "under_delivery" and p["to"] == hid for p in self.propagation):
                    self.propagate(h.depot, hid, "under_delivery", f"{self.depots[h.depot]['name']} delivered {received:.0f} of {asked:.0f} consumable units to {h.name}")
            self.check_hospital(h)
        total = sum(sum(v.values()) for v in delivered.values())
        self.supply_log.append({"t": self.env.now, "delivered": {h: dict(v) for h, v in delivered.items()}, "requested": needs})
        self.log("supply_delivery", None, f"Delivery cycle: {total:.0f} units distributed to {len(delivered)} hospitals")
        if self.interventions.get("supply_rebalancing"):
            self.rebalance()

    def rebalance(self) -> None:
        g = self.travel.graph(include_supply=False)
        for hid, h in self.hospitals.items():
            if hid not in g:
                continue
            for r, par in h.par.items():
                if h.inventory[r] < 0.7 * par:
                    continue
                for nb in sorted(n for n in g.neighbors(hid) if n in self.hospitals):
                    other = self.hospitals[nb]
                    if other.inventory[r] < 0.3 * other.par[r]:
                        q = min(0.2 * h.inventory[r], other.par[r] * 0.5 - other.inventory[r])
                        if q > 0:
                            h.inventory[r] -= q
                            other.inventory[r] += q
                            self.log("supply_transfer", nb, f"{q:.0f} {r.replace('_', ' ')} transferred from {h.name} to {other.name}")
                            self.check_hospital(other)

    # --------------------------------------------------------------- coordinated planning
    def current_rate(self, zid: str) -> float:
        z = self.zones[zid]
        return z["demand_rate"] * diurnal(self.env.now) * zone_multiplier(z, self.env.now, self.events_cfg) + accident_rate(zid, self.env.now, self.events_cfg)

    def build_problem(self, horizon: float = PLANNING_INTERVAL_H) -> opt.AllocationProblem:
        t = self.env.now
        demand = {}
        for zid in self.zones:
            d = self.current_rate(zid) * horizon
            demand[zid] = {"critical": d * URGENCY_SHARE[0], "general": d * (1 - URGENCY_SHARE[0])}
        cap, ccap = {}, {}
        for hid, h in self.hospitals.items():
            leaving = sum(1 for (td, _) in h.discharges if td <= t + horizon)
            leaving_icu = sum(1 for (td, icu) in h.discharges if icu and td <= t + horizon)
            beds = h.beds_eff - h.occupied - h.reserved + leaving
            staff = h.staff_limit - h.occupied - h.reserved + leaving
            intake = h.intake_cap * horizon
            supplies = h.inventory.get("consumables", 0.0) / 2.3
            cap[hid] = max(0.0, min(beds, staff, intake, supplies))
            ccap[hid] = max(0.0, min(h.icu_cap - h.icu_occ + leaving_icu, h.inventory.get("critical_kits", 0.0), cap[hid])) if h.ftype in opt.CRITICAL_ELIGIBLE else 0.0
        travel = {zid: {hid: self.travel.minutes(zid, hid) for hid in self.hospitals} for zid in self.zones}
        amb_hours = sum(1 for a in self.ambulances.values()) * horizon * 0.85
        return opt.AllocationProblem(
            zones=sorted(self.zones), hospitals=sorted(self.hospitals), demand=demand, capacity=cap,
            critical_capacity=ccap, facility_type={hid: h.ftype for hid, h in self.hospitals.items()},
            travel=travel, vulnerability={z: self.zones[z]["vulnerability_score"] for z in self.zones},
            ambulance_hours=amb_hours,
        )

    def replan(self, reason: str) -> None:
        prob = self.build_problem()
        res = opt.solve(prob, self.strategy, self.weights)
        if res["x"] is not None:
            self.plan = res["x"]
            self.plan_used = defaultdict(float)
            summ = opt.summarise(prob, res)
            self.plans.append({"t": round(self.env.now, 2), "reason": reason, "status": res["status"], "unmet_forecast": summ.get("unmet_demand"), "disparity_forecast": summ.get("access_disparity")})
            self.log("plan_update", None, f"Allocation plan recomputed ({reason}); forecast unmet {summ.get('unmet_demand', 0):.1f} units")
        else:
            self.log("plan_update", None, f"Allocation plan infeasible ({reason}); keeping previous plan")

    def planning_process(self):
        while True:
            self.replan("scheduled")
            yield self.env.timeout(PLANNING_INTERVAL_H)

    # --------------------------------------------------------------- snapshots
    def hospital_status(self, h: HospitalState) -> str:
        if h.beds_eff <= 0:
            return "offline"
        if h.occupied >= h.beds_eff or any(h.inventory.get(r, 0) < 1 for r in h.par if h.par[r] > 0) or h.occupied >= h.staff_limit:
            return "critical"
        if h.shortage or h.infra_cut > 0 or h.staff_cut > 0:
            return "degraded"
        if h.occ_ratio() >= SAFE_OCCUPANCY:
            return "strained"
        return "operational"

    def snapshot(self) -> dict[str, Any]:
        t = int(round(self.env.now))
        hs = {}
        for hid, h in self.hospitals.items():
            hs[hid] = {
                "occupied": h.occupied, "beds_eff": h.beds_eff, "occ_ratio": round(h.occ_ratio(), 4),
                "staff": h.staff, "staff_limit": h.staff_limit, "icu_occ": h.icu_occ, "icu_cap": h.icu_cap,
                "inventory": {r: round(v, 1) for r, v in h.inventory.items()},
                "inventory_ratio": {r: round(h.inventory[r] / h.par[r], 4) if h.par[r] else None for r in h.par},
                "shortage": sorted(h.shortage), "overloaded": h.occ_ratio() >= SAFE_OCCUPANCY,
                "status": self.hospital_status(h), "admissions": h.adm_hour, "rejections": h.rej_hour,
                "intake_cap": h.intake_cap,
            }
        zs = {}
        for zid in self.zones:
            zh = self.zone_hour[(zid, t - 1)] if t > 0 else {"arrivals": 0, "served": 0, "unmet": 0}
            zs[zid] = {"arrivals": zh["arrivals"], "served": zh["served"], "unmet": zh["unmet"],
                       "demand_rate": round(self.current_rate(zid), 3),
                       # effective multiplier on normal demand, so an accident shows on the map too
                       "multiplier": round(zone_multiplier(self.zones[zid], self.env.now, self.events_cfg)
                                           + accident_rate(zid, self.env.now, self.events_cfg) / max(1e-9, self.zones[zid]["demand_rate"] * diurnal(self.env.now)), 3)}
        closed = [cid for cid, m in self.travel.modifiers.items() if math.isinf(m)]
        slowed = [cid for cid, m in self.travel.modifiers.items() if not math.isinf(m) and m > 1]
        snap = {
            "t": t, "hospitals": hs, "zones": zs,
            "ambulances": {a.id: {"status": a.status, "location": a.location, "destination": a.destination} for a in self.ambulances.values()},
            "depots": {d: {"capacity_factor": round(1 - dep["cut"], 3), "status": "degraded" if dep["cut"] > 0 else "operational",
                           "inventory": {r: round(v, 0) for r, v in dep["inventory"].items()}} for d, dep in self.depots.items()},
            "closed_links": sorted(closed), "slowed_links": sorted(slowed), "waiting": len(self.waiting),
        }
        snap["raw_level"] = self.raw_level(snap)
        snap["network_status"] = self.network_status(snap["raw_level"])
        return snap

    def raw_level(self, snap: dict[str, Any]) -> str:
        hs = snap["hospitals"].values()
        n_crit = sum(1 for h in hs if h["status"] in ("critical", "offline"))
        window = [s for s in self.snapshots[-5:]] + [snap]
        arr = sum(z["arrivals"] for s in window for z in s["zones"].values())
        unmet = sum(z["unmet"] for s in window for z in s["zones"].values())
        if n_crit >= 2 or (arr > 0 and unmet / arr >= 0.10):
            return "critical"
        n_over = sum(1 for h in hs if h["overloaded"])
        if n_over >= 3 or any(h["shortage"] or h["status"] in ("critical", "offline") for h in hs) or snap["waiting"] > 10 or unmet > 0:
            return "under_pressure"
        return "ok"

    def network_status(self, level: str) -> str:
        if level != "ok":
            status = level
        else:
            recent = [s["raw_level"] for s in self.snapshots[-6:]]
            status = "recovering" if any(r != "ok" for r in recent) else "normal"
        if status != self._last_status:
            self.log("status_change", None, f"Network status: {self._last_status.replace('_', ' ')} -> {status.replace('_', ' ')}")
            self._last_status = status
        return status

    def snapshot_process(self):
        while True:
            snap = self.snapshot()
            self.snapshots.append(snap)
            for h in self.hospitals.values():
                h.adm_hour, h.rej_hour = 0, 0
            if self.progress:
                self.progress(min(1.0, self.env.now / self.duration), snap)
            yield self.env.timeout(1.0)

    # --------------------------------------------------------------- run
    def initial_occupants(self) -> None:
        rng = np.random.default_rng([self.seed, 3])
        for h0 in sorted(self.network["hospitals"], key=lambda h: h["id"]):
            h = self.hospitals[h0["id"]]
            h.occupied, h.icu_occ = h0["occupied_beds"], h0.get("icu_occupied", 0)
            for k in range(h.occupied):
                icu = k < h.icu_occ
                los = float(rng.exponential(INITIAL_LOS_MEAN_H * (0.7 if icu else 1.0))) + 0.5
                h.discharges.append((los, icu))
                self.env.process(self.discharge(h, los, icu, None))

    def run(self) -> dict[str, Any]:
        self.patients = generate_demand(self.network, self.events_cfg, self.duration, self.seed)
        self.initial_occupants()
        self._apply_state()
        initial = self.snapshot()
        self.env.process(self.arrivals_process())
        self.env.process(self.supply_process())
        for n, ev in enumerate(self.events_cfg):
            self.env.process(self.disruption_process(ev, n))
        if self.interventions:
            self.env.process(self.intervention_process())
        if self.strategy != "baseline":
            self.env.process(self.planning_process())
        self.env.process(self.snapshot_process())
        self.env.run(until=self.duration)
        # Demand still waiting at the horizon is censored, not counted as unmet.
        for p in self.patients:
            if p.status == "pending" and p.arrival < self.duration:
                p.status = "censored"
        final = self.snapshot()
        self.snapshots.append(final)
        if self.progress:
            self.progress(1.0, final)
        return {
            "model_version": SIMULATION_MODEL_VERSION,
            "strategy": self.strategy,
            "seed": self.seed,
            "duration": self.duration,
            "weights": self.weights.as_dict(),
            "interventions": self.interventions,
            "assumptions": MODEL_ASSUMPTIONS,
            "initial_snapshot": initial,
            "final_snapshot": final,
            "snapshots": self.snapshots,
            "event_log": self.event_log,
            "propagation": self.propagation,
            "plans": self.plans,
            "patients": [
                {"id": p.id, "zone": p.zone, "urgency": p.urgency, "arrival": round(p.arrival, 4), "transport": p.transport,
                 "hospital": p.hospital, "admitted_at": None if p.admitted_at is None else round(p.admitted_at, 4),
                 "status": p.status, "travel_min": round(p.travel_min, 2), "redirects": p.redirects, "reason": p.reason,
                 "vulnerability": p.vulnerability}
                for p in self.patients
            ],
            "ambulance_minutes": round(self.ambulance_minutes, 1),
            "ambulance_legs": self.amb_legs,
            "supply_cycles": len(self.supply_log),
            "disruption_windows": [(e["start_hour"], min(self.duration, e["start_hour"] + e["duration_hours"])) for e in self.events_cfg],
        }


def run_simulation(network, scenario, strategy="baseline", seed=42, **kw) -> dict[str, Any]:
    return Simulation(network, scenario, strategy=strategy, seed=seed, **kw).run()

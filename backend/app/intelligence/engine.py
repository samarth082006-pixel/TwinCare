"""Unified threat engine: runs providers, caches their output, tracks health and freshness,
merges duplicates and hands back one assessed list of threats.

One failing provider never affects another, and nothing here is needed for manual scenarios
or simulations to work.
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutTimeout
from datetime import timedelta
from typing import Any

from app.core.config import settings
from app.database.repository import get_repo
from app.intelligence import http, local, risk
from app.intelligence.geo import haversine_km
from app.intelligence.models import SEVERITY_SCORE, iso, now_utc, parse_time
from app.intelligence.providers import PROVIDERS, Provider, context
from app.services import twin
from app.simulation.network import TravelModel

log = logging.getLogger("twincare.intelligence")
_refresh_lock = threading.Lock()
_bg: threading.Thread | None = None
PROVIDER_TIMEOUT_S = 45
REFRESH_COOLDOWN_S = 60

# Subtypes that describe the same kind of event across providers.
FAMILY = {"earthquake": "earthquake", "flood": "flood", "wildfire": "wildfire", "cyclone": "storm", "severe_storm": "storm",
          "volcano": "volcano", "landslide": "landslide", "drought": "drought"}
MERGE_KM = {"storm": 150.0, "drought": 300.0}


def _repo():
    return get_repo()


def _health_doc() -> dict[str, Any]:
    return _repo().get("intelligence", "health") or {"id": "health", "providers": {}, "last_refresh": None}


def _cache(pid: str) -> dict[str, Any] | None:
    return _repo().get("intelligence", f"provider:{pid}")


def _age_min(ts: str | None) -> float | None:
    t = parse_time(ts)
    return round((now_utc() - t).total_seconds() / 60, 1) if t else None


def _run(p: Provider, ctx: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    res = p.fetch(ctx)
    res["latency_ms"] = round((time.perf_counter() - t0) * 1000)
    return res


def refresh(force: bool = False, only: list[str] | None = None) -> dict[str, Any]:
    """Fetch every provider whose cache is older than its time-to-live (or all, when forced)."""
    if not _refresh_lock.acquire(blocking=False):
        return sources()
    try:
        health = _health_doc()
        last = parse_time(health.get("last_refresh"))
        if force and last and (now_utc() - last).total_seconds() < REFRESH_COOLDOWN_S:
            force = False  # protect providers from repeated manual refreshes
        network = twin.base_network()
        ctx = context(network)
        due: list[Provider] = []
        for p in PROVIDERS:
            if only and p.id not in only:
                continue
            h = health["providers"].setdefault(p.id, {})
            if not p.configured():
                h.update({"status": "not_configured", "message": f"Set {p.key_env} to enable this source.", "last_attempt": None})
                continue
            if settings.intel_offline:
                h.update({"status": "offline", "message": "Offline mode: external calls are switched off."})
                continue
            if force or _is_due(p, h):
                due.append(p)
        if due:
            with ThreadPoolExecutor(max_workers=min(6, len(due))) as ex:
                futs = {p.id: (p, ex.submit(_run, p, ctx)) for p in due}
                for pid, (p, f) in futs.items():
                    h = health["providers"].setdefault(pid, {})
                    h["last_attempt"] = iso(now_utc())
                    try:
                        res = f.result(timeout=PROVIDER_TIMEOUT_S)
                        threats = [t.model_dump(mode="json") for t in res.get("threats", [])]
                        _repo().put("intelligence", {"id": f"provider:{pid}", "kind": "provider_cache", "provider": pid, "fetched_at": iso(now_utc()),
                                                     "threats": threats, "data": res.get("data") or {}, "fallback": res.get("fallback")})
                        h.update({"status": "degraded" if res.get("fallback") else "ok", "last_success": iso(now_utc()), "latency_ms": res["latency_ms"],
                                  "records": len(threats), "message": res.get("fallback") or None, "error": None})
                    except FutTimeout:
                        h.update({"status": "error", "error": f"No answer within {PROVIDER_TIMEOUT_S} s."})
                    except http.RateLimited as e:
                        h.update({"status": "rate_limited", "error": str(e), "retry_after_s": e.retry_after_s})
                    except http.ProviderError as e:
                        h.update({"status": "error", "error": str(e)})
                    except Exception as e:  # a malformed payload must not take the engine down
                        log.exception("provider %s failed", pid)
                        h.update({"status": "error", "error": f"Unexpected response ({type(e).__name__})."})
        health["last_refresh"] = iso(now_utc())
        _repo().put("intelligence", health)
        return sources()
    finally:
        _refresh_lock.release()


def _is_due(p: Provider, h: dict[str, Any]) -> bool:
    """Stale cache, and not attempted recently (failing providers are retried at most every 10 minutes)."""
    c = _cache(p.id)
    age = _age_min(c.get("fetched_at")) if c else None
    if age is not None and age < p.ttl_minutes:
        return False
    tried = _age_min(h.get("last_attempt"))
    return tried is None or tried >= min(p.ttl_minutes, 10)


def refresh_in_background() -> None:
    global _bg
    if settings.intel_offline or (_bg and _bg.is_alive()):
        return
    _bg = threading.Thread(target=lambda: _safe(refresh), daemon=True, name="intel-refresh")
    _bg.start()


def _safe(fn) -> None:
    try:
        fn()
    except Exception:
        log.exception("intelligence refresh failed")


def start_scheduler() -> None:
    """Refresh every TWINCARE_INTEL_REFRESH_MINUTES in a daemon thread (0 disables)."""
    if settings.intel_offline or settings.intel_refresh_minutes <= 0:
        return

    def loop():
        time.sleep(5)
        while True:
            _safe(refresh)
            time.sleep(settings.intel_refresh_minutes * 60)
    threading.Thread(target=loop, daemon=True, name="intel-scheduler").start()


def ensure_fresh() -> None:
    """First call runs a refresh (bounded by provider timeouts); later stale caches refresh in the background."""
    if settings.intel_offline:
        return
    if not _health_doc().get("last_refresh"):
        refresh()
        return
    health = _health_doc()["providers"]
    if any(p.configured() and _is_due(p, health.get(p.id, {})) for p in PROVIDERS):
        refresh_in_background()


def sources() -> dict[str, Any]:
    health = _health_doc()
    out = []
    for p in PROVIDERS:
        h = health["providers"].get(p.id, {})
        c = _cache(p.id)
        age = _age_min(c.get("fetched_at")) if c else None
        fresh = None if age is None else "fresh" if age < p.ttl_minutes else "stale" if age < 3 * p.ttl_minutes else "expired"
        out.append({"id": p.id, "name": p.name, "category": p.category, "homepage": p.homepage, "covers": p.covers,
                    "requires_key": p.key_env, "configured": p.configured(), "ttl_minutes": p.ttl_minutes,
                    "status": h.get("status", "pending"), "message": h.get("message"), "error": h.get("error"),
                    "last_attempt": h.get("last_attempt"), "last_success": h.get("last_success"), "latency_ms": h.get("latency_ms"),
                    "records": h.get("records"), "data_age_minutes": age, "freshness": fresh, "fallback": c.get("fallback") if c else None})
    out += [
        {"id": "osrm", "name": "Road routing (OSRM, OpenStreetMap)", "category": "transport", "homepage": settings.osrm_url,
         "covers": "Road distance, free-flow travel time and alternative routes, on request. Cached for 7 days.", "requires_key": None,
         "configured": True, "status": "on_demand", "ttl_minutes": None},
        {"id": "user", "name": "Simulated disruptions (user input)", "category": "infrastructure", "homepage": None,
         "covers": "Power, water, communications, hospital capacity, road closures and depot failures entered in TWINCARE. No public live feed exists for these in the area.",
         "requires_key": None, "configured": True, "status": "ok", "records": _repo().count("threats")},
        {"id": "network", "name": "TWINCARE synthetic network", "category": "resource", "homepage": None,
         "covers": "Stock levels, consumption, depot dependencies and single points of failure of the synthetic network.",
         "requires_key": None, "configured": True, "status": "ok"},
    ]
    return {"providers": out, "last_refresh": health.get("last_refresh"), "offline": settings.intel_offline,
            "refresh_minutes": settings.intel_refresh_minutes}


def provider_data(pid: str) -> dict[str, Any] | None:
    c = _cache(pid)
    return c and {"data": c.get("data"), "fetched_at": c.get("fetched_at"), "fallback": c.get("fallback")}


# --------------------------------------------------------------------------- threats
def _point(t: dict[str, Any]) -> tuple[float, float] | None:
    g = t["geometry"]
    if g["type"] == "Point":
        return g["coordinates"][1], g["coordinates"][0]
    if g["type"] == "Polygon":
        ring = g["coordinates"][0]
        return sum(c[1] for c in ring) / len(ring), sum(c[0] for c in ring) / len(ring)
    return None


def dedupe(threats: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge the same event reported by several providers (same family, close in space and time)."""
    out: list[dict[str, Any]] = []
    rank = {"polygon": 0, "bbox": 1, "point": 2, "zones": 3, "entities": 4}
    for t in sorted(threats, key=lambda x: (rank.get(x.get("footprint"), 5), -SEVERITY_SCORE.get(x.get("severity"), 0))):
        fam, p = FAMILY.get(t["subtype"]), _point(t)
        match = None
        if fam and p:
            for o in out:
                op = _point(o)
                if FAMILY.get(o["subtype"]) != fam or not op:
                    continue
                ts, os_ = parse_time(t.get("starts_at")), parse_time(o.get("starts_at"))
                close_t = not ts or not os_ or abs((ts - os_).total_seconds()) <= 48 * 3600
                if close_t and haversine_km(p[0], p[1], op[0], op[1]) <= MERGE_KM.get(fam, 50.0):
                    match = o
                    break
        if match:
            match["sources"] = match["sources"] + [s for s in t["sources"] if s not in match["sources"]]
            match.setdefault("merged_ids", []).append(t["id"])
            if SEVERITY_SCORE[t["severity"]] > SEVERITY_SCORE[match["severity"]]:
                match["severity"] = t["severity"]
            for k, v in (t.get("details") or {}).items():
                match.setdefault("details", {}).setdefault(k, v)
        else:
            out.append(dict(t))
    return out


def raw_threats(include_ended: bool = False) -> list[dict[str, Any]]:
    now = now_utc()
    items: list[dict[str, Any]] = []
    for p in PROVIDERS:
        c = _cache(p.id)
        if not c:
            continue
        age = _age_min(c.get("fetched_at")) or 0
        for t in c.get("threats") or []:
            t = dict(t)
            t["freshness"] = {"fetched_at": c.get("fetched_at"), "age_minutes": age,
                              "state": "fresh" if age < p.ttl_minutes else "stale" if age < 3 * p.ttl_minutes else "expired"}
            items.append(t)
    items += [t | {"freshness": {"state": "fresh", "fetched_at": t.get("detected_at"), "age_minutes": 0}} for t in local.simulated_threats()]
    items += [t | {"freshness": {"state": "fresh", "fetched_at": t.get("detected_at"), "age_minutes": 0}} for t in local.derived_resource_threats(twin.base_network())]
    if not include_ended:
        keep = []
        for t in items:
            end = parse_time(t.get("ends_at"))
            if t.get("status") == "ended" or (end and end < now - timedelta(hours=6)):
                continue
            keep.append(t)
        items = keep
    return dedupe(items)


def assessed_threats(scope: str = "region", include_ended: bool = False) -> list[dict[str, Any]]:
    ensure_fresh()
    network = twin.base_network()
    tm = TravelModel(network)
    stock = local.resource_status(network)
    now = now_utc()
    out = [risk.assess(t, network, now, tm, stock) for t in raw_threats(include_ended)]
    if scope == "region":
        out = [t for t in out if t["exposure"]["in_region"] or (t["exposure"]["distance_to_network_km"] or 1e9) <= 1000
               or t["nature"] in ("simulated", "derived")]
    out.sort(key=lambda t: (-t["risk"]["score"], t["exposure"]["distance_to_network_km"] or 0))
    return out


def get_assessed(threat_id: str) -> dict[str, Any] | None:
    return next((t for t in assessed_threats(scope="all", include_ended=True) if t["id"] == threat_id or threat_id in t.get("merged_ids", [])), None)

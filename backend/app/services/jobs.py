"""In-process background jobs with progress, used for simulations and experiments.

Results are persisted to the repository as they complete, so a restart loses only
in-flight progress, never finished records. For multi-instance hosting, replace
this with a queue (e.g. Redis/RQ) behind the same interface.
"""
from __future__ import annotations

import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="twincare-job")
_lock = threading.Lock()
_progress: dict[str, dict[str, Any]] = {}


def set_progress(job_id: str, **data: Any) -> None:
    with _lock:
        cur = _progress.setdefault(job_id, {})
        cur.update(data)
        cur["updated"] = time.time()


def get_progress(job_id: str) -> dict[str, Any] | None:
    with _lock:
        p = _progress.get(job_id)
        return dict(p) if p else None


def submit(job_id: str, fn: Callable[[], None], on_error: Callable[[str], None]) -> None:
    set_progress(job_id, status="queued", progress=0.0)

    def run():
        set_progress(job_id, status="running")
        try:
            fn()
            set_progress(job_id, status="completed", progress=1.0)
        except Exception as exc:  # noqa: BLE001 - errors are recorded on the job
            msg = f"{type(exc).__name__}: {exc}"
            set_progress(job_id, status="failed", error=msg)
            on_error(msg + "\n" + traceback.format_exc(limit=5))

    _executor.submit(run)

"""Outbound HTTP for intelligence providers: timeouts, one retry, rate-limit detection, a polite User-Agent."""
from __future__ import annotations

import time
from typing import Any

import httpx

from app.core.config import settings


class ProviderError(Exception):
    """A provider could not be reached or returned something unusable."""


class RateLimited(ProviderError):
    def __init__(self, message: str, retry_after_s: float | None = None):
        super().__init__(message)
        self.retry_after_s = retry_after_s


class Offline(ProviderError):
    pass


def _headers() -> dict[str, str]:
    return {"User-Agent": f"TWINCARE-prototype/1.0 (+{settings.intel_contact})", "Accept": "application/json"}


def request(method: str, url: str, *, params: dict[str, Any] | None = None, data: dict[str, Any] | None = None,
            timeout: float = 15.0, retries: int = 1, expect: str = "json") -> Any:
    """Make one request with a retry on network errors and 5xx. Never logs or returns credentials."""
    if settings.intel_offline:
        raise Offline("Offline mode: external intelligence calls are switched off.")
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            with httpx.Client(timeout=timeout, headers=_headers(), follow_redirects=True) as c:
                r = c.request(method, url, params=params, data=data)
            if r.status_code == 429:
                ra = r.headers.get("Retry-After")
                raise RateLimited("The provider's rate limit was reached.", float(ra) if ra and ra.isdigit() else None)
            if r.status_code >= 500:
                raise ProviderError(f"Provider returned HTTP {r.status_code}.")
            if r.status_code >= 400:
                # Do not retry client errors; include a short, key-free reason.
                reason = r.text[:160].replace("\n", " ")
                raise ProviderError(f"Provider returned HTTP {r.status_code}: {reason}")
            if expect == "json":
                try:
                    return r.json()
                except ValueError as e:
                    raise ProviderError("Provider returned a response that is not JSON.") from e
            return r.text
        except RateLimited:
            raise
        except (httpx.HTTPError, ProviderError) as e:
            last = e
            if isinstance(e, ProviderError) and "HTTP 4" in str(e):
                break
            if attempt < retries:
                time.sleep(0.8 * (attempt + 1))
    if isinstance(last, ProviderError):
        raise last
    raise ProviderError(f"Could not reach the provider ({type(last).__name__}).")


def get_json(url: str, params: dict[str, Any] | None = None, timeout: float = 15.0) -> Any:
    return request("GET", url, params=params, timeout=timeout)

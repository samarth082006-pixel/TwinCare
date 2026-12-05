"""Optional LLM narration for agent decisions.

Supplementary only: the narrative is generated from the structured decision
records, stored in a separate field, and never feeds back into observations,
actions, validation or metrics. If no API key is configured, or the call fails,
the system continues with deterministic explanations.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

from app.core.config import settings

log = logging.getLogger("twincare.llm")

SYSTEM = (
    "You summarise structured outputs from a healthcare-infrastructure simulation for planners. "
    "Use only numbers present in the JSON you are given; do not invent or estimate new figures. "
    "The data is synthetic and the system is a research prototype: do not give clinical advice. "
    "Write 3-5 plain sentences explaining what the Defence plan does and why, citing which agent observation motivated each item."
)


def llm_available() -> bool:
    return bool(settings.llm_enabled and settings.anthropic_api_key)


def narrate(decisions: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not llm_available():
        return None
    try:
        import anthropic

        client = anthropic.Anthropic(api_key=settings.anthropic_api_key, timeout=45.0, max_retries=1)
        payload = [
            {k: d[k] for k in ("agent_id", "proposed_action", "explanation", "execution_status")}
            for d in decisions
        ]
        resp = client.beta.messages.create(
            model=settings.llm_model,
            max_tokens=2000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "low"},
            system=SYSTEM,
            messages=[{"role": "user", "content": json.dumps(payload, default=str)[:60000]}],
        )
        if resp.stop_reason == "refusal":
            return {"status": "refused", "text": None, "model": resp.model}
        text = "".join(b.text for b in resp.content if b.type == "text").strip()
        return {"status": "ok", "text": text, "model": resp.model}
    except Exception as exc:  # noqa: BLE001 - LLM failure must never break the pipeline
        log.warning("LLM narration failed: %s", exc)
        return {"status": "error", "text": None, "error": type(exc).__name__}

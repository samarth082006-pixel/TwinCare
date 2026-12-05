"""Optional LLM narration for agent decisions.

Supplementary only: the narrative is generated from the structured decision
records, stored in a separate field, and never feeds back into observations,
actions, validation or metrics. The model has no tools. Only synthetic decision
records are sent (agent id, proposed action, explanation, execution status).
If no provider is configured, or the call fails, the system continues with the
deterministic explanations.

Providers (TWINCARE_LLM_PROVIDER):
- openai_compatible: any open-source model served behind an OpenAI-compatible
  /chat/completions endpoint (Ollama, vLLM, LM Studio, llama.cpp server, or a
  hosted open-model API). Set TWINCARE_LLM_BASE_URL, e.g. http://localhost:11434/v1,
  and TWINCARE_LLM_MODEL, e.g. llama3.1:8b. TWINCARE_LLM_API_KEY if the server needs one.
- anthropic: Claude through the Anthropic SDK (ANTHROPIC_API_KEY).
- none: deterministic explanations only.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

import httpx

from app.core.config import settings

log = logging.getLogger("twincare.llm")

SYSTEM = (
    "You summarise structured outputs from a healthcare-infrastructure simulation for planners. "
    "Use only numbers present in the JSON you are given; do not invent or estimate new figures. "
    "The data is synthetic and the system is a research prototype: do not give clinical advice. "
    "Write 3-5 plain sentences explaining what the Defence plan does and why, citing which agent observation motivated each item."
)


def llm_provider() -> str:
    p = settings.resolved_llm_provider
    if p == "anthropic" and not settings.anthropic_api_key:
        return "none"
    if p == "openai_compatible" and not settings.llm_base_url:
        return "none"
    return p


def llm_available() -> bool:
    return llm_provider() != "none"


def _payload(decisions: list[dict[str, Any]]) -> str:
    rows = [{k: d.get(k) for k in ("agent_id", "proposed_action", "explanation", "execution_status")} for d in decisions]
    return json.dumps(rows, default=str)[:60000]


def _openai_compatible(content: str) -> dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if settings.llm_api_key:
        headers["Authorization"] = f"Bearer {settings.llm_api_key}"
    r = httpx.post(
        f"{settings.llm_base_url}/chat/completions",
        headers=headers,
        json={"model": settings.llm_model, "temperature": 0.2, "max_tokens": 600,
              "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": content}]},
        timeout=60.0,
    )
    r.raise_for_status()
    body = r.json()
    text = (body.get("choices") or [{}])[0].get("message", {}).get("content") or ""
    return {"status": "ok" if text.strip() else "empty", "text": text.strip() or None, "model": body.get("model", settings.llm_model),
            "provider": "openai_compatible"}


def _anthropic(content: str) -> dict[str, Any]:
    import anthropic

    client = anthropic.Anthropic(api_key=settings.anthropic_api_key, timeout=45.0, max_retries=1)
    resp = client.beta.messages.create(
        model=settings.llm_model,
        max_tokens=2000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "low"},
        system=SYSTEM,
        messages=[{"role": "user", "content": content}],
    )
    if resp.stop_reason == "refusal":
        return {"status": "refused", "text": None, "model": resp.model, "provider": "anthropic"}
    text = "".join(b.text for b in resp.content if b.type == "text").strip()
    return {"status": "ok", "text": text, "model": resp.model, "provider": "anthropic"}


def narrate(decisions: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    provider = llm_provider()
    if provider == "none":
        return None
    try:
        content = _payload(decisions)
        return _openai_compatible(content) if provider == "openai_compatible" else _anthropic(content)
    except Exception as exc:  # noqa: BLE001 - LLM failure must never break the pipeline
        log.warning("LLM narration failed (%s): %s", provider, exc)
        return {"status": "error", "text": None, "error": type(exc).__name__, "provider": provider}

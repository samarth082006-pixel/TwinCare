"""Application settings, read from environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]

# Version identifiers recorded with every run for reproducibility.
SIMULATION_MODEL_VERSION = "sim-1.0.0"
OPTIMISATION_MODEL_VERSION = "opt-1.0.0"
AGENT_MODEL_VERSION = "agents-1.0.0"
METRICS_VERSION = "metrics-1.0.0"


def _split(value: str) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


@dataclass(frozen=True)
class Settings:
    database_path: str = field(
        default_factory=lambda: os.getenv("TWINCARE_DB_PATH", str(BACKEND_DIR / "data" / "twincare.db"))
    )
    cors_origins: list[str] = field(
        default_factory=lambda: _split(
            os.getenv("TWINCARE_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
        )
    )
    # Optional regex, e.g. for Vercel preview deployments: https://twincare-.*\.vercel\.app
    cors_origin_regex: str | None = field(default_factory=lambda: os.getenv("TWINCARE_CORS_ORIGIN_REGEX") or None)
    # PostgreSQL connection string. When set, it replaces the SQLite file (use it on hosts with ephemeral disks).
    database_url: str | None = field(default_factory=lambda: os.getenv("DATABASE_URL") or None)
    # LLM narration provider: "openai_compatible" (any open-source model behind an OpenAI-compatible
    # chat-completions endpoint: Ollama, vLLM, LM Studio, or a hosted open-model API), "anthropic", or "none".
    # "auto" picks openai_compatible when TWINCARE_LLM_BASE_URL is set, anthropic when ANTHROPIC_API_KEY is set, else none.
    llm_provider: str = field(default_factory=lambda: os.getenv("TWINCARE_LLM_PROVIDER", "auto").lower())
    llm_base_url: str | None = field(default_factory=lambda: (os.getenv("TWINCARE_LLM_BASE_URL") or "").rstrip("/") or None)
    llm_api_key: str | None = field(default_factory=lambda: os.getenv("TWINCARE_LLM_API_KEY") or None)
    anthropic_api_key: str | None = field(default_factory=lambda: os.getenv("ANTHROPIC_API_KEY") or None)
    llm_model_override: str | None = field(default_factory=lambda: os.getenv("TWINCARE_LLM_MODEL") or None)
    llm_enabled: bool = field(default_factory=lambda: os.getenv("TWINCARE_LLM_ENABLED", "true").lower() == "true")
    log_format: str = field(default_factory=lambda: os.getenv("TWINCARE_LOG_FORMAT", "text").lower())
    # Run one demo mission at startup when the database holds no finished runs, so the twin is never empty.
    demo_on_start: bool = field(default_factory=lambda: os.getenv("TWINCARE_DEMO_ON_START", "true").lower() == "true")

    @property
    def resolved_llm_provider(self) -> str:
        if not self.llm_enabled:
            return "none"
        if self.llm_provider in ("openai_compatible", "anthropic", "none"):
            return self.llm_provider
        if self.llm_base_url:
            return "openai_compatible"
        if self.anthropic_api_key:
            return "anthropic"
        return "none"

    @property
    def llm_model(self) -> str:
        if self.llm_model_override:
            return self.llm_model_override
        return "claude-opus-5-5" if self.resolved_llm_provider == "anthropic" else "llama3.1:8b"
    # Live intelligence (weather, hazards, routing). Offline mode skips every external call (used by tests).
    intel_offline: bool = field(default_factory=lambda: os.getenv("TWINCARE_INTEL_OFFLINE", "false").lower() == "true")
    intel_refresh_minutes: int = field(default_factory=lambda: int(os.getenv("TWINCARE_INTEL_REFRESH_MINUTES", "30")))
    intel_contact: str = field(default_factory=lambda: os.getenv("TWINCARE_INTEL_CONTACT", "https://github.com/samarth082006-pixel/TwinCare"))
    firms_map_key: str | None = field(default_factory=lambda: os.getenv("TWINCARE_FIRMS_MAP_KEY") or None)
    tomtom_api_key: str | None = field(default_factory=lambda: os.getenv("TWINCARE_TOMTOM_API_KEY") or None)
    osrm_url: str = field(default_factory=lambda: (os.getenv("TWINCARE_OSRM_URL") or "https://router.project-osrm.org").rstrip("/"))
    network_seed: int = field(default_factory=lambda: int(os.getenv("TWINCARE_NETWORK_SEED", "2026")))
    max_trials: int = 30


settings = Settings()

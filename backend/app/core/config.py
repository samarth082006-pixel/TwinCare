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
    anthropic_api_key: str | None = field(default_factory=lambda: os.getenv("ANTHROPIC_API_KEY") or None)
    llm_model: str = field(default_factory=lambda: os.getenv("TWINCARE_LLM_MODEL", "claude-opus-5-5"))
    llm_enabled: bool = field(default_factory=lambda: os.getenv("TWINCARE_LLM_ENABLED", "true").lower() == "true")
    network_seed: int = field(default_factory=lambda: int(os.getenv("TWINCARE_NETWORK_SEED", "2026")))
    max_trials: int = 30


settings = Settings()

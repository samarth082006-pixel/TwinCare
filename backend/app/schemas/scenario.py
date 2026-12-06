from __future__ import annotations

from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field, field_validator


class DisruptionType(str, Enum):
    heatwave = "heatwave"
    demand_surge = "demand_surge"
    workforce_shortage = "workforce_shortage"
    supply_disruption = "supply_disruption"
    transport_disruption = "transport_disruption"
    infrastructure_disruption = "infrastructure_disruption"
    mass_casualty = "mass_casualty"


class ScenarioStatus(str, Enum):
    draft = "draft"
    validated = "validated"
    ready = "ready"
    running = "running"
    completed = "completed"
    failed = "failed"


class DisruptionEvent(BaseModel):
    type: DisruptionType
    targets: list[str] = Field(default_factory=list, description="Entity ids (zones, hospitals, depots or connections)")
    severity: float = Field(0.5, ge=0.0, le=1.0, description="Fractional reduction for capacity-type disruptions")
    demand_multiplier: Optional[float] = Field(None, ge=1.0, le=4.0, description="Heatwave / demand surge only")
    casualties: Optional[int] = Field(None, ge=5, le=200, description="Major accident only: injured people arriving over the event window")
    start_hour: float = Field(0, ge=0)
    duration_hours: float = Field(24, gt=0)

    @property
    def end_hour(self) -> float:
        return self.start_hour + self.duration_hours


class ScenarioIn(BaseModel):
    name: str = Field(min_length=3, max_length=80)
    description: str = Field("", max_length=600)
    category: str = Field("custom", max_length=40)
    disruption_events: list[DisruptionEvent] = Field(default_factory=list, max_length=12)
    simulation_duration: int = Field(72, ge=12, le=168, description="Simulated hours")
    random_seed: int = Field(42, ge=0, le=2**31 - 1)

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 3:
            raise ValueError("name must be at least 3 characters")
        return v


class ValidationResult(BaseModel):
    valid: bool
    errors: list[str]
    warnings: list[str]


class Scenario(ScenarioIn):
    id: str
    status: ScenarioStatus = ScenarioStatus.draft
    origin: str = "user"
    validation: Optional[ValidationResult] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    last_simulation_id: Optional[str] = None
    red_team_rationale: Optional[dict[str, Any]] = None

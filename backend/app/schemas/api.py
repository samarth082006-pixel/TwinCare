"""Request and response schemas for the HTTP API."""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

Strategy = Literal["baseline", "coordinated", "equity"]


class ErrorBody(BaseModel):
    code: str
    message: str
    details: Optional[Any] = None


class ErrorResponse(BaseModel):
    error: ErrorBody


class Health(BaseModel):
    status: str
    version: str
    database: str
    solver: str
    simulation: str
    agents: dict[str, Any]
    time: str


class WeightsIn(BaseModel):
    alpha: Optional[float] = Field(None, ge=0, le=1000, description="Weight on (equity-weighted) unmet demand")
    beta: Optional[float] = Field(None, ge=0, le=10, description="Weight on travel minutes")
    gamma: Optional[float] = Field(None, ge=0, le=100, description="Weight on resource cost")
    delta: Optional[float] = Field(None, ge=0, le=1000, description="Weight on access disparity (equity strategy)")
    equity_lambda: Optional[float] = Field(None, ge=0, le=10, description="Vulnerability weighting (equity strategy)")

    def clean(self) -> dict[str, float]:
        return {k: v for k, v in self.model_dump().items() if v is not None}


class InterventionsIn(BaseModel):
    start_hour: float = 0.0
    surge_beds: dict[str, int] = Field(default_factory=dict)
    staff_redeployment: list[dict[str, Any]] = Field(default_factory=list)
    ambulance_prepositioning: list[dict[str, Any]] = Field(default_factory=list)
    supply_rebalancing: bool = False
    cross_depot_coverage: bool = False


class SimulationRunIn(BaseModel):
    scenario_id: str
    strategy: Strategy = "baseline"
    random_seed: Optional[int] = Field(None, ge=0, le=2**31 - 1, description="Defaults to the scenario's seed")
    weights: WeightsIn = Field(default_factory=WeightsIn)
    interventions: Optional[InterventionsIn] = None
    label: str = Field("", max_length=80)


class OptimisationRunIn(BaseModel):
    simulation_id: Optional[str] = Field(None, description="Use a recorded state; omit for the initial network state")
    hour: Optional[int] = Field(None, ge=0, description="Snapshot hour; omit for the most stressed hour")
    strategies: list[Strategy] = Field(default_factory=lambda: ["baseline", "coordinated", "equity"], min_length=1)
    weights: WeightsIn = Field(default_factory=WeightsIn)
    horizon_hours: float = Field(4.0, gt=0, le=24)
    require_full_coverage: bool = Field(False, description="Hard constraint: all demand must be allocated (may be infeasible)")


class ExperimentRunIn(BaseModel):
    name: str = Field(min_length=3, max_length=80)
    scenario_id: str
    strategies: list[Strategy] = Field(default_factory=lambda: ["baseline", "coordinated", "equity"], min_length=1)
    trial_count: int = Field(5, ge=1, le=30)
    random_seed: int = Field(1000, ge=0, le=2**31 - 1, description="Seed of trial 1; trial k uses seed + k - 1")
    simulation_duration: int = Field(72, ge=12, le=168)
    weights: WeightsIn = Field(default_factory=WeightsIn)
    include_ablation: bool = Field(False, description="Add agent-only and full-system conditions using the Defence plan")
    hypotheses: list[Literal["H1", "H2", "H3"]] = Field(default_factory=lambda: ["H1", "H2"])


class RedTeamIn(BaseModel):
    random_seed: int = Field(7, ge=0, le=2**31 - 1)


class ArenaRunIn(BaseModel):
    scenario_id: str
    random_seed: Optional[int] = Field(None, ge=0, le=2**31 - 1)


class FixChoiceIn(BaseModel):
    fix_ids: Optional[list[str]] = Field(None, max_length=40, description="Blue Team fixes to test; all fixes when omitted")


class ReportCreateIn(BaseModel):
    source_kind: Literal["experiment", "exercise", "arena"]
    source_id: str

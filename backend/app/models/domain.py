"""Validated domain models for the synthetic healthcare network (PRD section 11)."""
from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class FacilityType(str, Enum):
    primary = "primary"
    secondary = "secondary"
    tertiary = "tertiary"


class OperationalStatus(str, Enum):
    operational = "operational"
    strained = "strained"  # above safe occupancy
    degraded = "degraded"  # supply shortage or infrastructure disruption
    critical = "critical"  # at capacity or out of a required resource
    offline = "offline"


class AmbulanceStatus(str, Enum):
    available = "available"
    dispatched = "dispatched"
    transporting = "transporting"
    returning = "returning"


class NetworkStatus(str, Enum):
    normal = "normal"
    under_pressure = "under_pressure"
    critical = "critical"
    recovering = "recovering"


RESOURCE_TYPES = ("consumables", "critical_kits")


class Hospital(BaseModel):
    id: str
    name: str
    facility_type: FacilityType
    latitude: float
    longitude: float
    total_beds: int = Field(ge=0)
    occupied_beds: int = Field(ge=0)
    icu_capacity: int = Field(ge=0)
    icu_occupied: int = Field(ge=0, default=0)
    available_staff: int = Field(ge=0)
    staff_capacity: int = Field(ge=0)
    patients_per_staff: float = Field(gt=0)
    emergency_capacity: int = Field(ge=0, description="Max emergency admissions per simulated hour")
    inventory: dict[str, float]
    inventory_par: dict[str, float] = Field(description="Target stock level used for shortage thresholds")
    depot_id: str
    operational_status: OperationalStatus = OperationalStatus.operational

    @property
    def available_beds(self) -> int:
        return max(0, self.total_beds - self.occupied_beds)


class PopulationZone(BaseModel):
    id: str
    name: str
    latitude: float
    longitude: float
    synthetic_population: int = Field(ge=0)
    demand_rate: float = Field(ge=0, description="Synthetic baseline demand units per simulated hour")
    vulnerability_score: float = Field(ge=0, le=1, description="Synthetic model parameter, not a demographic fact")
    access_priority: float = Field(ge=0)


class Ambulance(BaseModel):
    id: str
    base_zone: str
    current_zone: str
    destination: Optional[str] = None
    availability_status: AmbulanceStatus = AmbulanceStatus.available
    capacity: int = 1
    travel_time_estimate: float = 0.0


class SupplyDepot(BaseModel):
    id: str
    name: str
    latitude: float
    longitude: float
    inventory: dict[str, float]
    storage_capacity: dict[str, float]
    distribution_capacity: dict[str, float] = Field(description="Units dispatchable per delivery cycle")
    operational_status: OperationalStatus = OperationalStatus.operational


class Connection(BaseModel):
    id: str
    source: str
    target: str
    kind: str  # road | supply | referral
    travel_minutes: float
    distance_km: float

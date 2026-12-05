"""The unified threat model. Every provider, simulated input and derived risk becomes one of these."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator

Category = Literal["environmental", "disaster", "transport", "infrastructure", "resource"]
Nature = Literal["observed", "forecast", "official_alert", "simulated", "derived"]
Severity = Literal["low", "moderate", "high", "severe"]
Confidence = Literal["low", "medium", "high"]

SEVERITY_SCORE = {"low": 0.25, "moderate": 0.5, "high": 0.75, "severe": 1.0}
CONFIDENCE_WEIGHT = {"low": 0.5, "medium": 0.75, "high": 1.0}

# What each subtype is called in plain language.
SUBTYPE_LABEL = {
    "heat": "Heat stress", "heavy_rain": "Heavy rainfall", "intense_rain": "Intense rain burst",
    "strong_wind": "Strong wind", "flood_indicator": "Flood exposure", "air_quality": "Poor air quality",
    "cyclone": "Cyclone", "earthquake": "Earthquake", "wildfire": "Wildfire", "flood": "Flood",
    "severe_storm": "Severe storm", "landslide": "Landslide", "volcano": "Volcano", "drought": "Drought",
    "tornado": "Tornado", "road_incident": "Road incident", "road_closure": "Road closure",
    "power_outage": "Power outage", "water_supply": "Water supply failure", "communications": "Communications outage",
    "facility_capacity": "Hospital capacity loss", "depot_failure": "Supply depot failure",
    "delivery_delay": "Delivery delays", "inventory_shortage": "Stock running low",
}


class Source(BaseModel):
    provider: str
    name: str
    url: Optional[str] = None
    record_id: Optional[str] = None
    updated_at: Optional[str] = None


class Threat(BaseModel):
    id: str = Field(max_length=120)
    category: Category
    subtype: str = Field(max_length=40)
    title: str = Field(max_length=200)
    summary: str = Field("", max_length=800)
    nature: Nature
    # GeoJSON Point / MultiPoint / Polygon, or {"type": "Zones", "zone_ids": [...]} for forecast grids,
    # or {"type": "Entities", "ids": [...]} for disruptions tied to network entities.
    geometry: dict[str, Any]
    footprint: Literal["polygon", "bbox", "point", "zones", "entities"] = "point"
    impact_radius_km: Optional[float] = Field(None, ge=0, le=3000, description="Estimated reach around a point (documented per subtype)")
    detected_at: str
    starts_at: Optional[str] = None
    ends_at: Optional[str] = None
    severity: Severity = "moderate"
    magnitude: Optional[dict[str, Any]] = None
    confidence: Confidence = "medium"
    data_quality: str = Field("", max_length=400)
    status: Literal["active", "forecast", "ended", "monitoring"] = "active"
    sources: list[Source] = Field(default_factory=list)
    details: dict[str, Any] = Field(default_factory=dict)
    disclaimer: Optional[str] = None

    @field_validator("geometry")
    @classmethod
    def _geom(cls, g: dict[str, Any]) -> dict[str, Any]:
        t = g.get("type")
        if t == "Point":
            lon, lat = g["coordinates"][:2]
            _check_coord(lat, lon)
        elif t in ("MultiPoint",):
            for lon, lat, *_ in g["coordinates"]:
                _check_coord(lat, lon)
        elif t == "Polygon":
            for lon, lat, *_ in g["coordinates"][0]:
                _check_coord(lat, lon)
        elif t not in ("Zones", "Entities"):
            raise ValueError(f"unsupported geometry {t}")
        return g


def _check_coord(lat: float, lon: float) -> None:
    if not (-90 <= float(lat) <= 90 and -180 <= float(lon) <= 180):
        raise ValueError(f"coordinate out of range: {lat}, {lon}")


class SimulatedThreatIn(BaseModel):
    """A disruption entered by the user. There is no public feed for these in the covered region."""
    subtype: Literal["power_outage", "water_supply", "communications", "facility_capacity", "road_closure", "depot_failure", "delivery_delay"]
    targets: list[str] = Field(min_length=1, max_length=20, description="Hospital, zone or depot ids")
    severity: float = Field(0.5, ge=0.05, le=1.0)
    starts_in_hours: float = Field(0, ge=0, le=72)
    duration_hours: float = Field(12, gt=0, le=72)
    note: str = Field("", max_length=300)


class ProposalIn(BaseModel):
    threat_ids: list[str] = Field(min_length=1, max_length=8)
    horizon_hours: int = Field(48, description="One of 6, 12, 24, 48, 72")

    @field_validator("horizon_hours")
    @classmethod
    def _h(cls, v: int) -> int:
        if v not in (6, 12, 24, 48, 72):
            raise ValueError("horizon_hours must be 6, 12, 24, 48 or 72")
        return v


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds") if dt else None


def parse_time(value: Any) -> datetime | None:
    """Accepts ISO strings (with or without zone; naive values are UTC) and epoch milliseconds."""
    if value in (None, ""):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000, tz=timezone.utc)
    s = str(value).strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

"""Pydantic schemas defining MediSync AI API contracts."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator


RoleName = Literal["network_admin", "hospital_admin", "pharmacist", "supply_chain_manager"]
SeverityLevel = Literal["critical", "high", "moderate", "low"]
ConfidenceLevel = Literal["High", "Medium", "Low"]


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=64)
    password: str = Field(..., min_length=4, max_length=128)


class DemoLoginRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=64)


class UserProfile(BaseModel):
    id: str
    username: str
    full_name: str
    email: str
    role: RoleName
    role_label: str
    facility_id: str | None = None
    facility_name: str | None = None
    is_demo_account: bool = True
    permissions: list[str]


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: str
    user: UserProfile


class DemoAccountInfo(BaseModel):
    username: str
    full_name: str
    role: RoleName
    role_label: str
    facility_id: str | None = None
    facility_name: str | None = None
    demo_password: str
    description: str


class StockAdjustmentRequest(BaseModel):
    facility_id: str = Field(..., min_length=2, max_length=64)
    medicine_id: str = Field(..., min_length=2, max_length=64)
    batch_id: str | None = None
    delta: int = Field(..., ge=-100000, le=100000)
    movement_type: Literal["receipt", "consumption", "adjustment", "expiry_writeoff"] = "adjustment"
    reason: str = Field(..., min_length=4, max_length=300)

    @field_validator("delta")
    @classmethod
    def delta_non_zero(cls, v: int) -> int:
        if v == 0:
            raise ValueError("delta must be non-zero")
        return v


class DataQualityResolveRequest(BaseModel):
    resolution_action: Literal["acknowledge_and_impute", "set_default_expiry", "assign_batch_tag", "quarantine_batch", "mark_reviewed"]
    new_value: str | None = Field(default=None, max_length=120)
    note: str = Field(..., min_length=4, max_length=300)


class ForecastRequest(BaseModel):
    horizon_days: int = Field(default=7, ge=1, le=30)
    facility_id: str | None = None
    medicine_id: str | None = None


class RedistributionProposalAction(BaseModel):
    reason: str = Field(..., min_length=4, max_length=300)


class GenerateRedistributionRequest(BaseModel):
    horizon_days: int = Field(default=7, ge=1, le=14)
    medicine_id: str | None = None
    facility_id: str | None = None


class AutoApprovalToggleRequest(BaseModel):
    enabled: bool
    reason: str = Field(..., min_length=5, max_length=300)
    max_units_cap: int | None = Field(default=None, ge=50, le=5000)


class PurchaseOrderCreateRequest(BaseModel):
    facility_id: str = Field(..., min_length=2, max_length=64)
    medicine_id: str = Field(..., min_length=2, max_length=64)
    quantity_ordered: int = Field(..., ge=10, le=100000)
    notes: str = Field(default="Simulated procurement recommendation order", max_length=300)


class SimulationRunRequest(BaseModel):
    name: str = Field(..., min_length=3, max_length=120)
    scenario_type: Literal[
        "demand_surge",
        "dengue_spike",
        "supplier_delay",
        "road_closure",
        "patient_surge",
        "transport_disruption",
        "batch_expiry",
        "stock_reduction",
        "regional_demand_increase",
    ]
    facility_id: str | None = None
    region: str | None = None
    medicine_id: str | None = None
    demand_multiplier: float = Field(default=1.5, ge=0.2, le=6.0)
    extra_lead_time_days: int = Field(default=0, ge=0, le=21)
    stock_reduction_pct: float = Field(default=0.0, ge=0.0, le=0.95)
    horizon_days: int = Field(default=7, ge=1, le=14)
    save_report: bool = True


class CopilotHistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(..., min_length=1, max_length=2000)


class CopilotQueryRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    question: str = Field(..., min_length=1, max_length=1000)
    horizon_days: int = Field(default=7, ge=1, le=14)
    history: list[CopilotHistoryMessage] = Field(default_factory=list, max_length=12)
    language: Literal["en", "hi", "te"] = "en"


class DashboardAIBriefRequest(BaseModel):
    horizon_days: int = Field(default=7, ge=1, le=14)
    language: Literal["en", "hi", "te"] = "en"
    force_refresh: bool = False


class AlertActionRequest(BaseModel):
    status: Literal["acknowledged", "resolved"]
    note: str | None = Field(default=None, max_length=300)


class SettingsUpdateRequest(BaseModel):
    auto_approval_max_units: int | None = Field(default=None, ge=50, le=5000)
    min_transfer_shelf_life_days: int | None = Field(default=None, ge=3, le=90)
    forecast_default_horizon: int | None = Field(default=None, ge=1, le=14)
    equity_priority_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    reason: str = Field(..., min_length=4, max_length=300)


class UserRoleUpdateRequest(BaseModel):
    role: RoleName
    is_active: bool = True
    facility_id: str | None = None
    reason: str = Field(..., min_length=4, max_length=300)


class GenericMessageResponse(BaseModel):
    status: str
    message: str
    data: dict[str, Any] = Field(default_factory=dict)

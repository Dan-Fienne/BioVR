"""Operational endpoint response schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from backend.interfaces.api.schemas.common import ApiModel


class ComponentHealthResponse(ApiModel):
    status: Literal["ready", "degraded", "not_ready", "stopped"]
    critical: bool
    message: str
    latency_ms: float
    details: dict[str, Any]


class HealthResponse(ApiModel):
    service: str
    status: Literal["alive", "ready", "degraded", "not_ready"]
    version: str
    build_id: str
    timestamp: datetime
    uptime_seconds: float
    checks: dict[str, ComponentHealthResponse]


class SystemInfoResponse(ApiModel):
    service: str
    version: str
    build_id: str
    build_commit: str
    build_timestamp: datetime | None
    api_version: str
    frontend_runtime: Literal["javascript-es-modules"]
    runtime_contract: Literal["production-only"]


class MetricsResponse(ApiModel):
    uptime_seconds: float
    requests_total: int
    requests_in_flight: int
    responses_by_status: dict[str, int]
    request_duration_ms_average: float
    request_duration_ms_max: float
    unhandled_errors_total: int
    rejected_requests_total: int
    lifecycle_failures_total: int

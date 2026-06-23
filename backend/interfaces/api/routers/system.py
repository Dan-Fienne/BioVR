"""Operational health, build-information and bounded metrics endpoints."""

from __future__ import annotations

from dataclasses import asdict
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from backend.core.health import HealthStatus
from backend.core.settings import RUNTIME_CONTRACT
from backend.interfaces.api.schemas.system import (
    ComponentHealthResponse,
    HealthResponse,
    MetricsResponse,
    SystemInfoResponse,
)

router = APIRouter(prefix="/system", tags=["system"])


def _health_payload(
    request: Request,
    *,
    status_value: Literal["alive", "ready", "degraded", "not_ready"],
    checks: dict[str, ComponentHealthResponse],
) -> HealthResponse:
    settings = request.app.state.settings
    snapshot = request.app.state.metrics.snapshot()
    return HealthResponse(
        service=settings.app_name,
        status=status_value,
        version=settings.app_version,
        build_id=settings.build_id,
        timestamp=datetime.now(UTC),
        uptime_seconds=snapshot.uptime_seconds,
        checks=checks,
    )


@router.get("/health/live", response_model=HealthResponse, operation_id="system_liveness")
async def liveness(request: Request) -> HealthResponse:
    return _health_payload(request, status_value="alive", checks={})


@router.get(
    "/health/ready",
    response_model=HealthResponse,
    responses={503: {"model": HealthResponse, "description": "Application is not ready"}},
    operation_id="system_readiness",
)
async def readiness(request: Request) -> HealthResponse | JSONResponse:
    report = await request.app.state.lifecycle.readiness(request.app)
    checks = {
        check.name: ComponentHealthResponse(
            status=check.status.value,
            critical=check.critical,
            message=check.message,
            latency_ms=check.latency_ms,
            details=check.details,
        )
        for check in report.checks
    }
    payload = _health_payload(
        request,
        status_value=report.status.value,
        checks=checks,
    )
    if report.status is HealthStatus.NOT_READY:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, content=payload.model_dump(mode="json")
        )
    return payload


@router.get("/info", response_model=SystemInfoResponse, operation_id="system_info")
async def system_info(request: Request) -> SystemInfoResponse:
    settings = request.app.state.settings
    return SystemInfoResponse(
        service=settings.app_name,
        version=settings.app_version,
        build_id=settings.build_id,
        build_commit=settings.build_commit,
        build_timestamp=settings.build_timestamp,
        api_version="v1",
        frontend_runtime="javascript-es-modules",
        runtime_contract=RUNTIME_CONTRACT,
    )


@router.get("/metrics", response_model=MetricsResponse, operation_id="system_metrics")
async def metrics(request: Request) -> MetricsResponse:
    settings = request.app.state.settings
    if not settings.enable_operational_metrics:
        from starlette.exceptions import HTTPException

        raise HTTPException(status_code=404)
    snapshot = request.app.state.metrics.snapshot()
    return MetricsResponse(**asdict(snapshot))

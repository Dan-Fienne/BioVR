"""Versioned API router composition."""

from typing import Any

from fastapi import APIRouter

from backend.interfaces.api.routers.authentication import router as authentication_router
from backend.interfaces.api.routers.structures import router as structures_router
from backend.interfaces.api.routers.system import router as system_router
from backend.interfaces.api.schemas.common import ErrorEnvelope

_COMMON_ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    400: {"model": ErrorEnvelope, "description": "Invalid request"},
    401: {"model": ErrorEnvelope, "description": "Authentication required"},
    409: {"model": ErrorEnvelope, "description": "Resource conflict"},
    404: {"model": ErrorEnvelope, "description": "Resource not found"},
    405: {"model": ErrorEnvelope, "description": "Method not allowed"},
    413: {"model": ErrorEnvelope, "description": "Request payload too large"},
    415: {"model": ErrorEnvelope, "description": "Unsupported media type"},
    422: {"model": ErrorEnvelope, "description": "Request validation failed"},
    500: {"model": ErrorEnvelope, "description": "Internal server error"},
}

api_router = APIRouter(responses=_COMMON_ERROR_RESPONSES)
api_router.include_router(authentication_router)
api_router.include_router(structures_router)
api_router.include_router(system_router)

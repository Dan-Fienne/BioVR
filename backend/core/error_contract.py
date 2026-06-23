"""Framework-neutral public error contract shared by all HTTP boundaries."""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
from typing import Any, TypedDict


class ErrorCode(StrEnum):
    INVALID_REQUEST = "INVALID_REQUEST"
    INVALID_JSON = "INVALID_JSON"
    INVALID_HOST = "INVALID_HOST"
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"
    UNSUPPORTED_MEDIA_TYPE = "UNSUPPORTED_MEDIA_TYPE"
    NOT_FOUND = "NOT_FOUND"
    METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED"
    SERVICE_NOT_READY = "SERVICE_NOT_READY"
    INTERNAL_ERROR = "INTERNAL_ERROR"
    UNAUTHENTICATED = "UNAUTHENTICATED"
    INVALID_CREDENTIALS = "INVALID_CREDENTIALS"
    CONFLICT = "CONFLICT"


class ErrorBodyPayload(TypedDict):
    code: str
    message: str
    details: dict[str, Any]
    request_id: str


class ErrorEnvelopePayload(TypedDict):
    error: ErrorBodyPayload


def create_error_payload(
    *,
    code: ErrorCode,
    message: str,
    request_id: str,
    details: Mapping[str, Any] | None = None,
) -> ErrorEnvelopePayload:
    """Create the stable public JSON payload without framework dependencies."""

    return {
        "error": {
            "code": code.value,
            "message": message,
            "details": dict(details or {}),
            "request_id": request_id,
        }
    }

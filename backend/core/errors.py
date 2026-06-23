"""Typed application errors and complete public HTTP exception mapping."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend.core.error_contract import ErrorCode, create_error_payload
from backend.core.middleware import get_request_id
from backend.core.observability import EventName, RuntimeMetrics, log_event

_LOGGER = logging.getLogger("provr.errors")


class AppError(Exception):
    """Framework-independent error raised by application boundaries."""

    def __init__(
        self,
        *,
        code: ErrorCode,
        message: str,
        status_code: int,
        details: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = dict(details or {})


def _request_id(request: Request) -> str:
    return str(getattr(request.state, "request_id", None) or get_request_id() or "unknown")


def _response(
    *,
    status_code: int,
    code: ErrorCode,
    message: str,
    request_id: str,
    details: Mapping[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=create_error_payload(
            code=code,
            message=message,
            details=details,
            request_id=request_id,
        ),
        headers=dict(headers or {}),
    )


def register_exception_handlers(app: FastAPI, metrics: RuntimeMetrics) -> None:
    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        return _response(
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            details=exc.details,
            request_id=_request_id(request),
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errors = exc.errors()
        invalid_json = any(error.get("type") == "json_invalid" for error in errors)
        sanitized = [
            {
                "location": [str(item) for item in error["loc"]],
                "message": str(error["msg"]),
                "type": str(error["type"]),
            }
            for error in errors
        ]
        return _response(
            status_code=400 if invalid_json else 422,
            code=ErrorCode.INVALID_JSON if invalid_json else ErrorCode.INVALID_REQUEST,
            message="Malformed JSON request body" if invalid_json else "Request validation failed",
            details={"violations": sanitized},
            request_id=_request_id(request),
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        headers: dict[str, str] = {}
        if exc.status_code == 404:
            code = ErrorCode.NOT_FOUND
            message = "Resource not found"
        elif exc.status_code == 405:
            code = ErrorCode.METHOD_NOT_ALLOWED
            message = "Method not allowed"
            if exc.headers and "Allow" in exc.headers:
                headers["Allow"] = exc.headers["Allow"]
        elif exc.status_code == 415:
            code = ErrorCode.UNSUPPORTED_MEDIA_TYPE
            message = "Unsupported media type"
        else:
            code = ErrorCode.INVALID_REQUEST
            message = str(exc.detail) if isinstance(exc.detail, str) else "Request failed"
        return _response(
            status_code=exc.status_code,
            code=code,
            message=message,
            request_id=_request_id(request),
            headers=headers,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        request_id = _request_id(request)
        metrics.record_unhandled_error()
        log_event(
            _LOGGER,
            EventName.APPLICATION_UNHANDLED_ERROR,
            "Unhandled application error",
            level=logging.ERROR,
            outcome="failed",
        )
        _LOGGER.exception(
            "Unhandled application exception",
            exc_info=exc,
            extra={"request_id": request_id},
        )
        return _response(
            status_code=500,
            code=ErrorCode.INTERNAL_ERROR,
            message="An unexpected error occurred",
            request_id=request_id,
        )

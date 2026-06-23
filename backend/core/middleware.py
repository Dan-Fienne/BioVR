"""Explicit ASGI middleware for security, tracing, limits and observability."""

from __future__ import annotations

import logging
import re
import time
from contextvars import ContextVar, Token
from typing import Final
from uuid import uuid4

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend.core.error_contract import ErrorCode, create_error_payload
from backend.core.observability import EventName, RuntimeMetrics, log_event

_REQUEST_ID: ContextVar[str | None] = ContextVar("provr_request_id", default=None)
_CORRELATION_ID: ContextVar[str | None] = ContextVar("provr_correlation_id", default=None)
_CONTEXT_ID_PATTERN: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_LOGGER = logging.getLogger("provr.http")
_SECURITY_LOGGER = logging.getLogger("provr.security")


def _upsert_header(
    headers: list[tuple[bytes, bytes]], name: bytes, value: bytes
) -> list[tuple[bytes, bytes]]:
    return [(key, current) for key, current in headers if key.lower() != name] + [(name, value)]


def get_request_id() -> str | None:
    return _REQUEST_ID.get()


def get_correlation_id() -> str | None:
    return _CORRELATION_ID.get()


def _request_id_from_scope(scope: Scope) -> str:
    return str(scope.get("state", {}).get("request_id") or get_request_id() or "unknown")


def _error_response(
    *, status_code: int, code: ErrorCode, message: str, scope: Scope
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=create_error_payload(
            code=code,
            message=message,
            request_id=_request_id_from_scope(scope),
        ),
    )


class AllowedHostsMiddleware:
    """Enforce the configured host allowlist with the public error contract."""

    def __init__(
        self, app: ASGIApp, allowed_hosts: tuple[str, ...], metrics: RuntimeMetrics
    ) -> None:
        self.app = app
        self.allowed_hosts = allowed_hosts
        self.metrics = metrics

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return

        host = self._extract_host(Headers(scope=scope).get("host", ""))
        if self._is_allowed(host):
            await self.app(scope, receive, send)
            return

        self.metrics.record_rejected_request()
        log_event(
            _SECURITY_LOGGER,
            EventName.SECURITY_INVALID_HOST,
            "Request host was rejected",
            level=logging.WARNING,
            outcome="rejected",
        )
        if scope["type"] == "websocket":
            await send(
                {
                    "type": "websocket.close",
                    "code": 1008,
                    "reason": "Request host is not allowed",
                }
            )
            return

        response = _error_response(
            status_code=400,
            code=ErrorCode.INVALID_HOST,
            message="Request host is not allowed",
            scope=scope,
        )
        await response(scope, receive, send)

    def _is_allowed(self, host: str) -> bool:
        for pattern in self.allowed_hosts:
            if host == pattern:
                return True
            if pattern.startswith("*.") and host.endswith(pattern[1:]):
                return True
        return False

    @staticmethod
    def _extract_host(host_header: str) -> str:
        normalized = host_header.strip().lower()
        if not normalized:
            return ""
        if normalized.startswith("["):
            closing = normalized.find("]")
            return normalized[1:closing] if closing > 0 else ""
        host, separator, port = normalized.rpartition(":")
        if separator and port.isdigit():
            return host
        return normalized


class RequestContextMiddleware:
    """Own validated request/correlation identifiers and response propagation."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        request_id_header: str,
        correlation_id_header: str,
    ) -> None:
        self.app = app
        self.request_id_header_bytes = request_id_header.lower().encode("latin-1")
        self.correlation_id_header_bytes = correlation_id_header.lower().encode("latin-1")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        request_candidate = headers.get(self.request_id_header_bytes, b"").decode("latin-1")
        request_id = (
            request_candidate if _CONTEXT_ID_PATTERN.fullmatch(request_candidate) else str(uuid4())
        )
        correlation_candidate = headers.get(self.correlation_id_header_bytes, b"").decode("latin-1")
        correlation_id = (
            correlation_candidate
            if _CONTEXT_ID_PATTERN.fullmatch(correlation_candidate)
            else request_id
        )
        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        state["correlation_id"] = correlation_id
        request_token: Token[str | None] = _REQUEST_ID.set(request_id)
        correlation_token: Token[str | None] = _CORRELATION_ID.set(correlation_id)

        async def send_with_context(message: Message) -> None:
            if message["type"] == "http.response.start":
                response_headers = list(message.get("headers", []))
                response_headers = _upsert_header(
                    response_headers,
                    self.request_id_header_bytes,
                    request_id.encode("latin-1"),
                )
                message["headers"] = _upsert_header(
                    response_headers,
                    self.correlation_id_header_bytes,
                    correlation_id.encode("latin-1"),
                )
            await send(message)

        try:
            await self.app(scope, receive, send_with_context)
        finally:
            _CORRELATION_ID.reset(correlation_token)
            _REQUEST_ID.reset(request_token)


class RequestBodyLimitMiddleware:
    """Enforce request-body size using Content-Length and streamed byte counts."""

    def __init__(self, app: ASGIApp, *, max_bytes: int, metrics: RuntimeMetrics) -> None:
        self.app = app
        self.max_bytes = max_bytes
        self.metrics = metrics

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        content_length = Headers(scope=scope).get("content-length")
        if content_length is not None:
            try:
                declared_length = int(content_length)
            except ValueError:
                declared_length = -1
            if declared_length < 0:
                await self._reject(scope, receive, send, content_length=None)
                return
            if declared_length > self.max_bytes:
                await self._reject(scope, receive, send, content_length=declared_length)
                return

        received = 0
        response_started = False

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise _PayloadTooLarge
            return message

        async def tracked_send(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracked_send)
        except _PayloadTooLarge:
            if response_started:
                raise
            await self._reject(scope, receive, send, content_length=received)

    async def _reject(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        *,
        content_length: int | None,
    ) -> None:
        self.metrics.record_rejected_request()
        log_event(
            _SECURITY_LOGGER,
            EventName.SECURITY_PAYLOAD_REJECTED,
            "Request payload exceeded the configured limit",
            level=logging.WARNING,
            outcome="rejected",
            limit_bytes=self.max_bytes,
            content_length=content_length,
        )
        response = _error_response(
            status_code=413,
            code=ErrorCode.PAYLOAD_TOO_LARGE,
            message="Request payload is too large",
            scope=scope,
        )
        await response(scope, receive, send)


class _PayloadTooLarge(Exception):
    pass


class AccessLogMiddleware:
    def __init__(self, app: ASGIApp, *, metrics: RuntimeMetrics) -> None:
        self.app = app
        self.metrics = metrics

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        status_code = 500
        self.metrics.request_started()

        async def send_with_status(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message["status"])
            await send(message)

        try:
            await self.app(scope, receive, send_with_status)
        finally:
            duration_ms = round((time.perf_counter() - started) * 1000, 3)
            self.metrics.request_completed(status_code=status_code, duration_ms=duration_ms)
            event = (
                EventName.HTTP_REQUEST_FAILED
                if status_code >= 500
                else EventName.HTTP_REQUEST_COMPLETED
            )
            log_event(
                _LOGGER,
                event,
                "HTTP request completed",
                level=logging.ERROR if status_code >= 500 else logging.INFO,
                method=scope.get("method", "-"),
                path=scope.get("path", "-"),
                status_code=status_code,
                duration_ms=duration_ms,
                outcome="failed" if status_code >= 500 else "completed",
            )


class SecurityHeadersMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        hsts_max_age_seconds: int,
        inline_script_hashes: tuple[str, ...] = (),
    ) -> None:
        self.app = app
        script_sources = " ".join(("'self'", *inline_script_hashes))
        self.headers = (
            (b"x-content-type-options", b"nosniff"),
            (b"x-frame-options", b"DENY"),
            (b"referrer-policy", b"no-referrer"),
            (
                b"strict-transport-security",
                f"max-age={hsts_max_age_seconds}; includeSubDomains".encode("ascii"),
            ),
            (b"cross-origin-opener-policy", b"same-origin"),
            (b"cross-origin-resource-policy", b"same-origin"),
            (
                b"permissions-policy",
                b"fullscreen=(self), xr-spatial-tracking=(self), camera=(), microphone=()",
            ),
            (
                b"content-security-policy",
                (
                    f"default-src 'self'; script-src {script_sources}; style-src 'self'; "
                    "img-src 'self' data:; connect-src 'self'; "
                    "worker-src 'self' blob:; object-src 'none'; "
                    "base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
                ).encode("ascii"),
            ),
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_security_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                response_headers = list(message.get("headers", []))
                for name, value in self.headers:
                    response_headers = _upsert_header(response_headers, name, value)
                message["headers"] = response_headers
            await send(message)

        await self.app(scope, receive, send_with_security_headers)

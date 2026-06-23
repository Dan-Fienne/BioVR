"""Production JSON logging with request correlation and bounded structured fields."""

from __future__ import annotations

import json
import logging
import logging.config
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Final

from backend.core.middleware import get_correlation_id, get_request_id
from backend.core.settings import Settings

_REDACTED: Final[str] = "[REDACTED]"
_SENSITIVE_KEYS: Final[frozenset[str]] = frozenset(
    {
        "authorization",
        "cookie",
        "password",
        "secret",
        "token",
        "access_token",
        "refresh_token",
        "api_key",
        "dsn",
    }
)
_STRUCTURED_FIELDS: Final[tuple[str, ...]] = (
    "event",
    "component",
    "outcome",
    "method",
    "path",
    "status_code",
    "duration_ms",
    "component_count",
    "failed_components",
    "limit_bytes",
    "content_length",
)


def _sanitize(value: Any, *, key: str | None = None, depth: int = 0) -> Any:
    if key and key.lower() in _SENSITIVE_KEYS:
        return _REDACTED
    if depth > 5:
        return "[MAX_DEPTH]"
    if isinstance(value, Mapping):
        return {
            str(item_key): _sanitize(item_value, key=str(item_key), depth=depth + 1)
            for item_key, item_value in value.items()
        }
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_sanitize(item, depth=depth + 1) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


class RequestContextFilter(logging.Filter):
    """Attach current request and correlation identifiers to every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not getattr(record, "request_id", None):
            record.__dict__["request_id"] = get_request_id() or "-"
        if not getattr(record, "correlation_id", None):
            record.__dict__["correlation_id"] = get_correlation_id() or getattr(
                record, "request_id", "-"
            )
        return True


class JsonFormatter(logging.Formatter):
    """Emit a stable machine-readable production log record."""

    def __init__(self, *, service: str, version: str, build_id: str) -> None:
        super().__init__()
        self.service = service
        self.version = version
        self.build_id = build_id

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "service": self.service,
            "version": self.version,
            "build_id": self.build_id,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", "-"),
            "correlation_id": getattr(record, "correlation_id", "-"),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        for field in _STRUCTURED_FIELDS:
            if hasattr(record, field):
                payload[field] = _sanitize(getattr(record, field), key=field)
        return json.dumps(
            _sanitize(payload), ensure_ascii=False, separators=(",", ":"), default=str
        )


def configure_logging(settings: Settings) -> None:
    """Install the only supported production logging configuration."""

    logging.config.dictConfig(
        {
            "version": 1,
            "disable_existing_loggers": False,
            "filters": {"request_context": {"()": RequestContextFilter}},
            "formatters": {
                "production_json": {
                    "()": JsonFormatter,
                    "service": settings.app_name,
                    "version": settings.app_version,
                    "build_id": settings.build_id,
                }
            },
            "handlers": {
                "stdout": {
                    "class": "logging.StreamHandler",
                    "formatter": "production_json",
                    "filters": ["request_context"],
                    "stream": "ext://sys.stdout",
                }
            },
            "root": {
                "level": settings.log_level.value,
                "handlers": ["stdout"],
            },
            "loggers": {
                "uvicorn.access": {"handlers": [], "propagate": False},
            },
        }
    )

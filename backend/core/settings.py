"""Immutable production-only runtime configuration for ProVR."""

from __future__ import annotations

import ipaddress
import os
import re
from datetime import UTC, datetime
from enum import StrEnum
from functools import lru_cache
from pathlib import Path
from typing import Any, Final, Self
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

RUNTIME_CONTRACT: Final[str] = "production-only"
_LEGACY_RUNTIME_VARIABLES: Final[frozenset[str]] = frozenset(
    {"PROVR_ENVIRONMENT", "PROVR_DEBUG", "PROVR_LOG_FORMAT"}
)
_HTTP_TOKEN_PATTERN: Final[re.Pattern[str]] = re.compile(r"^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$")
_SEMVER_PATTERN: Final[re.Pattern[str]] = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
_HOST_LABEL_PATTERN: Final[re.Pattern[str]] = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_BUILD_TOKEN_PATTERN: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z0-9._/+:-]{1,128}$")


class RuntimeConfigurationError(RuntimeError):
    """Raised when the production runtime contract cannot be constructed."""


class LogLevel(StrEnum):
    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class Settings(BaseSettings):
    """Single source of truth for the only supported ProVR runtime contract.

    Local execution and deployed execution follow identical production rules.
    Tests construct this immutable object explicitly and inject isolated
    dependencies; they never select a separate runtime environment.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_prefix="PROVR_",
        case_sensitive=False,
        env_ignore_empty=True,
        extra="forbid",
        frozen=True,
    )

    app_name: str = Field(default="ProVR", min_length=1, max_length=64)
    app_version: str = Field(default="0.15.8", min_length=5, max_length=64)
    build_id: str = Field(default="local", min_length=1, max_length=128)
    build_commit: str = Field(default="unknown", min_length=1, max_length=128)
    build_timestamp: datetime | None = None
    log_level: LogLevel = LogLevel.INFO
    api_prefix: str = "/api/v1"
    static_url: str = "/static"
    request_id_header: str = "X-Request-ID"
    correlation_id_header: str = "X-Correlation-ID"
    enable_api_docs: bool = False
    enable_operational_metrics: bool = True
    allowed_hosts: tuple[str, ...] = Field(min_length=1)
    max_request_body_bytes: int = Field(default=72 * 1024 * 1024, ge=1024, le=1024 * 1024 * 1024)
    database_url: str = Field(
        default="postgresql+asyncpg://provr:provr@127.0.0.1:5432/provr",
        min_length=1,
        max_length=2048,
    )
    database_pool_size: int = Field(default=5, ge=1, le=100)
    database_max_overflow: int = Field(default=10, ge=0, le=100)
    session_cookie_name: str = Field(default="provr_session", min_length=1, max_length=64)
    session_cookie_secure: bool = False
    session_lifetime_seconds: int = Field(default=30 * 24 * 60 * 60, ge=60, le=365 * 24 * 60 * 60)
    structure_file_max_bytes: int = Field(default=64 * 1024 * 1024, ge=1024, le=1024 * 1024 * 1024)
    structure_storage_path: Path | None = None
    component_startup_timeout_seconds: float = Field(default=15.0, ge=0.1, le=300.0)
    component_shutdown_timeout_seconds: float = Field(default=15.0, ge=0.1, le=300.0)
    health_check_timeout_seconds: float = Field(default=2.0, ge=0.05, le=30.0)
    hsts_max_age_seconds: int = Field(default=31_536_000, ge=300, le=63_072_000)
    project_root: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[2])

    @property
    def frontend_dir(self) -> Path:
        return self.project_root / "frontend"

    @property
    def templates_dir(self) -> Path:
        return self.frontend_dir / "templates"

    @property
    def static_dir(self) -> Path:
        return self.frontend_dir / "static"

    @property
    def structure_storage_dir(self) -> Path:
        path = self.structure_storage_path or (self.project_root / "data" / "structures")
        return path.expanduser().resolve()

    @property
    def api_docs_url(self) -> str | None:
        return "/api/docs" if self.enable_api_docs else None

    @property
    def openapi_url(self) -> str | None:
        return "/api/openapi.json" if self.enable_api_docs else None

    def public_summary(self) -> dict[str, Any]:
        """Return operational metadata that is safe to log or display."""

        return {
            "app_name": self.app_name,
            "app_version": self.app_version,
            "build_id": self.build_id,
            "build_commit": self.build_commit,
            "build_timestamp": self.build_timestamp.isoformat() if self.build_timestamp else None,
            "runtime_contract": RUNTIME_CONTRACT,
            "log_level": self.log_level.value,
            "api_prefix": self.api_prefix,
            "static_url": self.static_url,
            "api_docs_enabled": self.enable_api_docs,
            "operational_metrics_enabled": self.enable_operational_metrics,
            "allowed_host_count": len(self.allowed_hosts),
            "max_request_body_bytes": self.max_request_body_bytes,
            "structure_file_max_bytes": self.structure_file_max_bytes,
            "database_pool_size": self.database_pool_size,
            "session_cookie_secure": self.session_cookie_secure,
        }

    @field_validator("app_name")
    @classmethod
    def validate_app_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("app_name must not be blank")
        return normalized

    @field_validator("app_version")
    @classmethod
    def validate_app_version(cls, value: str) -> str:
        normalized = value.strip()
        if not _SEMVER_PATTERN.fullmatch(normalized):
            raise ValueError("app_version must be a valid semantic version")
        return normalized

    @field_validator("build_id", "build_commit")
    @classmethod
    def validate_build_token(cls, value: str) -> str:
        normalized = value.strip()
        if not _BUILD_TOKEN_PATTERN.fullmatch(normalized):
            raise ValueError("build identifiers must use safe visible token characters")
        return normalized

    @field_validator("build_timestamp")
    @classmethod
    def normalize_build_timestamp(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("build_timestamp must include a timezone")
        return value.astimezone(UTC)

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized.startswith("postgresql+asyncpg://"):
            raise ValueError("database_url must use the postgresql+asyncpg driver")
        return normalized

    @field_validator("session_cookie_name")
    @classmethod
    def validate_cookie_name(cls, value: str) -> str:
        normalized = value.strip()
        if not _HTTP_TOKEN_PATTERN.fullmatch(normalized):
            raise ValueError("session_cookie_name must be a valid cookie token")
        return normalized

    @field_validator("structure_storage_path", mode="before")
    @classmethod
    def normalize_structure_storage_path(cls, value: str | Path | None) -> Path | None:
        if value is None:
            return None
        return Path(value).expanduser().resolve()

    @field_validator("api_prefix", "static_url")
    @classmethod
    def validate_mount_path(cls, value: str) -> str:
        normalized = value.strip()
        parsed = urlsplit(normalized)
        if (
            not normalized.startswith("/")
            or normalized == "/"
            or normalized.endswith("/")
            or "//" in normalized
            or "\\" in normalized
            or parsed.scheme
            or parsed.netloc
            or parsed.query
            or parsed.fragment
            or parsed.path != normalized
        ):
            raise ValueError(
                "route prefixes must be absolute paths without a trailing slash, "
                "query, fragment, duplicate slash, or backslash"
            )
        return normalized

    @field_validator("request_id_header", "correlation_id_header")
    @classmethod
    def validate_context_header(cls, value: str) -> str:
        normalized = value.strip()
        if not _HTTP_TOKEN_PATTERN.fullmatch(normalized):
            raise ValueError("context header names must be valid HTTP field names")
        return normalized

    @field_validator("project_root", mode="before")
    @classmethod
    def normalize_project_root(cls, value: str | Path | None) -> Path:
        path = Path(value) if value is not None else Path(__file__).resolve().parents[2]
        return path.expanduser().resolve()

    @field_validator("allowed_hosts")
    @classmethod
    def validate_allowed_hosts(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        normalized_hosts: list[str] = []
        seen: set[str] = set()

        for raw_host in value:
            host = raw_host.strip().lower()
            if not host:
                raise ValueError("allowed_hosts must not contain blank entries")
            if host == "*":
                raise ValueError("wildcard allowed host '*' is forbidden")
            if host.endswith("."):
                raise ValueError("allowed hosts must not use a trailing dot")
            if "://" in host or "/" in host or "\\" in host or ":" in host:
                raise ValueError(
                    "allowed hosts must contain host names or IP addresses only, without schemes, "
                    "paths, or ports"
                )

            wildcard = host.startswith("*.")
            candidate = host[2:] if wildcard else host
            if wildcard and not candidate:
                raise ValueError("wildcard subdomain host must include a base domain")
            if not cls._is_valid_host(candidate):
                raise ValueError(f"invalid allowed host: {raw_host!r}")
            if wildcard and cls._is_ip_address(candidate):
                raise ValueError("wildcard subdomain syntax cannot be used with an IP address")
            if host in seen:
                raise ValueError(f"duplicate allowed host: {host}")

            seen.add(host)
            normalized_hosts.append(host)

        return tuple(normalized_hosts)

    @model_validator(mode="after")
    def validate_cross_field_contract(self) -> Self:
        if self._paths_overlap(self.api_prefix, self.static_url):
            raise ValueError("api_prefix and static_url must not overlap")
        if self.request_id_header.lower() == self.correlation_id_header.lower():
            raise ValueError("request_id_header and correlation_id_header must be different")
        if self.max_request_body_bytes <= self.structure_file_max_bytes:
            raise ValueError(
                "max_request_body_bytes must exceed structure_file_max_bytes for multipart overhead"
            )
        return self

    @staticmethod
    def _paths_overlap(left: str, right: str) -> bool:
        return left == right or left.startswith(f"{right}/") or right.startswith(f"{left}/")

    @staticmethod
    def _is_ip_address(value: str) -> bool:
        try:
            ipaddress.ip_address(value)
        except ValueError:
            return False
        return True

    @classmethod
    def _is_valid_host(cls, value: str) -> bool:
        if value == "localhost" or cls._is_ip_address(value):
            return True
        if len(value) > 253:
            return False
        labels = value.split(".")
        return all(_HOST_LABEL_PATTERN.fullmatch(label) for label in labels)


def _format_validation_error(error: ValidationError) -> str:
    lines = ["ProVR startup aborted: invalid production runtime configuration."]
    for issue in error.errors(include_url=False, include_input=False):
        location = ".".join(str(item) for item in issue["loc"])
        lines.append(f"- {location}: {issue['msg']}")
    lines.append("Copy .env.example to .env, provide every required value, then run:")
    lines.append("  provr verify-config")
    return "\n".join(lines)


@lru_cache(maxsize=1)
def load_settings() -> Settings:
    """Load and validate the immutable process configuration exactly once."""

    unsupported = sorted(_LEGACY_RUNTIME_VARIABLES.intersection(os.environ))
    if unsupported:
        joined = ", ".join(unsupported)
        raise RuntimeConfigurationError(
            "Unsupported legacy runtime variables are present: "
            f"{joined}. ProVR uses one production-only runtime contract."
        )
    try:
        return Settings()
    except ValidationError as exc:
        raise RuntimeConfigurationError(_format_validation_error(exc)) from exc

"""Stable operational events and in-process metrics for the ProVR platform."""

from __future__ import annotations

import logging
import threading
import time
from collections import Counter
from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class EventName(StrEnum):
    APPLICATION_STARTING = "application.starting"
    APPLICATION_READY = "application.ready"
    APPLICATION_START_FAILED = "application.start_failed"
    APPLICATION_SHUTDOWN_STARTED = "application.shutdown_started"
    APPLICATION_SHUTDOWN_COMPLETED = "application.shutdown_completed"
    APPLICATION_SHUTDOWN_FAILED = "application.shutdown_failed"
    COMPONENT_STARTING = "component.starting"
    COMPONENT_READY = "component.ready"
    COMPONENT_START_FAILED = "component.start_failed"
    COMPONENT_STOPPING = "component.stopping"
    COMPONENT_STOPPED = "component.stopped"
    COMPONENT_STOP_FAILED = "component.stop_failed"
    COMPONENT_HEALTH_FAILED = "component.health_failed"
    HTTP_REQUEST_COMPLETED = "http.request_completed"
    HTTP_REQUEST_FAILED = "http.request_failed"
    SECURITY_INVALID_HOST = "security.invalid_host"
    SECURITY_PAYLOAD_REJECTED = "security.payload_rejected"
    APPLICATION_UNHANDLED_ERROR = "application.unhandled_error"


@dataclass(frozen=True, slots=True)
class MetricsSnapshot:
    uptime_seconds: float
    requests_total: int
    requests_in_flight: int
    responses_by_status: dict[str, int]
    request_duration_ms_average: float
    request_duration_ms_max: float
    unhandled_errors_total: int
    rejected_requests_total: int
    lifecycle_failures_total: int


class RuntimeMetrics:
    """Thread-safe process metrics with bounded cardinality."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._started = time.monotonic()
        self._requests_total = 0
        self._requests_in_flight = 0
        self._responses_by_status: Counter[str] = Counter()
        self._request_duration_total_ms = 0.0
        self._request_duration_max_ms = 0.0
        self._unhandled_errors_total = 0
        self._rejected_requests_total = 0
        self._lifecycle_failures_total = 0

    def request_started(self) -> None:
        with self._lock:
            self._requests_total += 1
            self._requests_in_flight += 1

    def request_completed(self, *, status_code: int, duration_ms: float) -> None:
        status_class = f"{status_code // 100}xx"
        with self._lock:
            self._requests_in_flight = max(0, self._requests_in_flight - 1)
            self._responses_by_status[status_class] += 1
            self._request_duration_total_ms += duration_ms
            self._request_duration_max_ms = max(self._request_duration_max_ms, duration_ms)

    def record_unhandled_error(self) -> None:
        with self._lock:
            self._unhandled_errors_total += 1

    def record_rejected_request(self) -> None:
        with self._lock:
            self._rejected_requests_total += 1

    def record_lifecycle_failure(self) -> None:
        with self._lock:
            self._lifecycle_failures_total += 1

    def snapshot(self) -> MetricsSnapshot:
        with self._lock:
            completed = sum(self._responses_by_status.values())
            average = self._request_duration_total_ms / completed if completed else 0.0
            return MetricsSnapshot(
                uptime_seconds=round(max(0.0, time.monotonic() - self._started), 3),
                requests_total=self._requests_total,
                requests_in_flight=self._requests_in_flight,
                responses_by_status=dict(sorted(self._responses_by_status.items())),
                request_duration_ms_average=round(average, 3),
                request_duration_ms_max=round(self._request_duration_max_ms, 3),
                unhandled_errors_total=self._unhandled_errors_total,
                rejected_requests_total=self._rejected_requests_total,
                lifecycle_failures_total=self._lifecycle_failures_total,
            )


def log_event(
    logger: logging.Logger,
    event: EventName,
    message: str,
    *,
    level: int = logging.INFO,
    **fields: Any,
) -> None:
    """Emit a stable event name with structured fields."""

    logger.log(level, message, extra={"event": event.value, **fields})

"""Dependency-aware application lifecycle and component health ownership."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Callable, Iterable, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from enum import StrEnum
from pathlib import Path
from typing import Protocol, cast, runtime_checkable

from fastapi import FastAPI

from backend.core.health import ComponentHealth, HealthReport, HealthStatus
from backend.core.observability import EventName, RuntimeMetrics, log_event
from backend.core.settings import Settings
from backend.infrastructure.database.runtime import DatabaseComponent
from backend.infrastructure.storage.structure_files import StructureStorageComponent

_LOGGER = logging.getLogger("provr.lifecycle")


class LifecycleState(StrEnum):
    CREATED = "created"
    STARTING = "starting"
    READY = "ready"
    FAILED = "failed"
    STOPPING = "stopping"
    STOPPED = "stopped"


class ComponentState(StrEnum):
    REGISTERED = "registered"
    STARTING = "starting"
    READY = "ready"
    FAILED = "failed"
    STOPPING = "stopping"
    STOPPED = "stopped"


class LifecycleStartupError(RuntimeError):
    """Raised after startup rollback when a component cannot initialize."""


@runtime_checkable
class ManagedComponent(Protocol):
    name: str
    dependencies: tuple[str, ...]
    critical: bool

    async def start(self, app: FastAPI) -> None: ...

    async def stop(self, app: FastAPI) -> None: ...

    async def check_health(self, app: FastAPI) -> tuple[HealthStatus, str, dict[str, object]]: ...


class CoreRuntimeComponent:
    name = "application"
    dependencies: tuple[str, ...] = ()
    critical = True

    async def start(self, app: FastAPI) -> None:
        if not hasattr(app.state, "settings"):
            raise RuntimeError("Application settings were not attached")

    async def stop(self, app: FastAPI) -> None:
        return None

    async def check_health(self, app: FastAPI) -> tuple[HealthStatus, str, dict[str, object]]:
        return HealthStatus.READY, "Application runtime is available", {}


class FrontendAssetsComponent:
    name = "frontend_assets"
    dependencies = ("application",)
    critical = True

    def __init__(self, settings: Settings) -> None:
        self._required_paths: tuple[Path, ...] = (
            settings.templates_dir / "index.html",
            settings.templates_dir / "home.html",
            settings.static_dir / "authentication" / "bootstrap.js",
            settings.static_dir / "home" / "bootstrap.js",
            settings.static_dir / "styles" / "auth.css",
            settings.static_dir / "styles" / "home.css",
        )

    async def start(self, app: FastAPI) -> None:
        self._validate()

    async def stop(self, app: FastAPI) -> None:
        return None

    async def check_health(self, app: FastAPI) -> tuple[HealthStatus, str, dict[str, object]]:
        try:
            self._validate()
        except RuntimeError:
            return HealthStatus.NOT_READY, "Required frontend assets are unavailable", {}
        return (
            HealthStatus.READY,
            "Required frontend assets are available",
            {"asset_count": len(self._required_paths)},
        )

    def _validate(self) -> None:
        missing = [str(path) for path in self._required_paths if not path.is_file()]
        if missing:
            raise RuntimeError(f"Required frontend assets are missing: {', '.join(missing)}")


class ApplicationLifecycle:
    """Own component order, startup rollback, health and reverse shutdown."""

    def __init__(
        self,
        *,
        settings: Settings,
        components: Sequence[ManagedComponent],
        metrics: RuntimeMetrics,
    ) -> None:
        self.settings = settings
        self.metrics = metrics
        self._components = {component.name: component for component in components}
        if len(self._components) != len(components):
            raise ValueError("Lifecycle component names must be unique")
        self._order = self._resolve_order(components)
        self._component_states = {
            component.name: ComponentState.REGISTERED for component in components
        }
        self._started: list[ManagedComponent] = []
        self._lock = asyncio.Lock()
        self.state = LifecycleState.CREATED

    @property
    def component_states(self) -> dict[str, ComponentState]:
        return dict(self._component_states)

    async def start(self, app: FastAPI) -> None:
        async with self._lock:
            if self.state is LifecycleState.READY:
                return
            if self.state is not LifecycleState.CREATED:
                raise RuntimeError(f"Cannot start lifecycle from state {self.state.value}")
            self.state = LifecycleState.STARTING
            log_event(_LOGGER, EventName.APPLICATION_STARTING, "Application startup started")

            try:
                for component in self._order:
                    await self._start_component(app, component)
            except Exception as exc:
                self.state = LifecycleState.FAILED
                self.metrics.record_lifecycle_failure()
                await self._rollback(app)
                log_event(
                    _LOGGER,
                    EventName.APPLICATION_START_FAILED,
                    "Application startup failed",
                    level=logging.ERROR,
                    outcome="failed",
                    component=getattr(component, "name", "unknown"),
                )
                raise LifecycleStartupError(
                    f"Component {getattr(component, 'name', 'unknown')} failed during startup"
                ) from exc

            self.state = LifecycleState.READY
            log_event(
                _LOGGER,
                EventName.APPLICATION_READY,
                "Application is ready",
                outcome="ready",
                component_count=len(self._started),
            )

    async def stop(self, app: FastAPI) -> None:
        async with self._lock:
            if self.state is LifecycleState.STOPPED:
                return
            self.state = LifecycleState.STOPPING
            log_event(
                _LOGGER,
                EventName.APPLICATION_SHUTDOWN_STARTED,
                "Application shutdown started",
            )
            failures: list[str] = []
            for component in reversed(self._started):
                try:
                    await self._stop_component(app, component)
                except Exception:
                    failures.append(component.name)
                    self.metrics.record_lifecycle_failure()
            self._started.clear()
            self.state = LifecycleState.STOPPED
            event = (
                EventName.APPLICATION_SHUTDOWN_FAILED
                if failures
                else EventName.APPLICATION_SHUTDOWN_COMPLETED
            )
            log_event(
                _LOGGER,
                event,
                "Application shutdown completed"
                if not failures
                else "Application shutdown completed with failures",
                level=logging.ERROR if failures else logging.INFO,
                outcome="failed" if failures else "stopped",
                failed_components=failures,
            )

    async def readiness(self, app: FastAPI) -> HealthReport:
        if self.state is not LifecycleState.READY:
            return HealthReport(status=HealthStatus.NOT_READY, checks=tuple())

        checks = await asyncio.gather(*(self._check_component(app, item) for item in self._order))
        critical_failure = any(
            check.critical and check.status is not HealthStatus.READY for check in checks
        )
        any_degraded = any(check.status is HealthStatus.DEGRADED for check in checks)
        if critical_failure:
            status = HealthStatus.NOT_READY
        elif any_degraded:
            status = HealthStatus.DEGRADED
        else:
            status = HealthStatus.READY
        return HealthReport(status=status, checks=tuple(checks))

    async def _start_component(self, app: FastAPI, component: ManagedComponent) -> None:
        self._component_states[component.name] = ComponentState.STARTING
        log_event(
            _LOGGER,
            EventName.COMPONENT_STARTING,
            "Component startup started",
            component=component.name,
        )
        try:
            await asyncio.wait_for(
                component.start(app),
                timeout=self.settings.component_startup_timeout_seconds,
            )
        except Exception:
            self._component_states[component.name] = ComponentState.FAILED
            log_event(
                _LOGGER,
                EventName.COMPONENT_START_FAILED,
                "Component startup failed",
                level=logging.ERROR,
                component=component.name,
                outcome="failed",
            )
            raise
        self._started.append(component)
        self._component_states[component.name] = ComponentState.READY
        log_event(
            _LOGGER,
            EventName.COMPONENT_READY,
            "Component is ready",
            component=component.name,
            outcome="ready",
        )

    async def _stop_component(self, app: FastAPI, component: ManagedComponent) -> None:
        self._component_states[component.name] = ComponentState.STOPPING
        log_event(
            _LOGGER,
            EventName.COMPONENT_STOPPING,
            "Component shutdown started",
            component=component.name,
        )
        try:
            await asyncio.wait_for(
                component.stop(app),
                timeout=self.settings.component_shutdown_timeout_seconds,
            )
        except Exception:
            self._component_states[component.name] = ComponentState.FAILED
            log_event(
                _LOGGER,
                EventName.COMPONENT_STOP_FAILED,
                "Component shutdown failed",
                level=logging.ERROR,
                component=component.name,
                outcome="failed",
            )
            raise
        self._component_states[component.name] = ComponentState.STOPPED
        log_event(
            _LOGGER,
            EventName.COMPONENT_STOPPED,
            "Component stopped",
            component=component.name,
            outcome="stopped",
        )

    async def _rollback(self, app: FastAPI) -> None:
        for component in reversed(self._started):
            try:
                await self._stop_component(app, component)
            except Exception:
                self.metrics.record_lifecycle_failure()
        self._started.clear()

    async def _check_component(self, app: FastAPI, component: ManagedComponent) -> ComponentHealth:
        started = time.perf_counter()
        try:
            status, message, details = await asyncio.wait_for(
                component.check_health(app),
                timeout=self.settings.health_check_timeout_seconds,
            )
        except TimeoutError:
            status = HealthStatus.NOT_READY
            message = "Health check timed out"
            details = {}
        except Exception:
            status = HealthStatus.NOT_READY
            message = "Health check failed"
            details = {}
        latency_ms = round((time.perf_counter() - started) * 1000, 3)
        if status is not HealthStatus.READY:
            log_event(
                _LOGGER,
                EventName.COMPONENT_HEALTH_FAILED,
                message,
                level=logging.WARNING,
                component=component.name,
                outcome=status.value,
                duration_ms=latency_ms,
            )
        return ComponentHealth(
            name=component.name,
            status=status,
            critical=component.critical,
            message=message,
            latency_ms=latency_ms,
            details=dict(details),
        )

    @staticmethod
    def _resolve_order(components: Iterable[ManagedComponent]) -> tuple[ManagedComponent, ...]:
        component_list = tuple(components)
        by_name = {component.name: component for component in component_list}
        resolved: list[ManagedComponent] = []
        visiting: set[str] = set()
        visited: set[str] = set()

        def visit(name: str) -> None:
            if name in visited:
                return
            if name in visiting:
                raise ValueError(f"Lifecycle dependency cycle detected at {name}")
            component = by_name.get(name)
            if component is None:
                raise ValueError(f"Unknown lifecycle dependency: {name}")
            visiting.add(name)
            for dependency in component.dependencies:
                visit(dependency)
            visiting.remove(name)
            visited.add(name)
            resolved.append(component)

        for item in component_list:
            visit(item.name)
        return tuple(resolved)


def create_default_lifecycle(settings: Settings, metrics: RuntimeMetrics) -> ApplicationLifecycle:
    components: tuple[ManagedComponent, ...] = (
        cast(ManagedComponent, CoreRuntimeComponent()),
        cast(ManagedComponent, DatabaseComponent(settings)),
        cast(ManagedComponent, StructureStorageComponent(settings)),
        cast(ManagedComponent, FrontendAssetsComponent(settings)),
    )
    return ApplicationLifecycle(
        settings=settings,
        metrics=metrics,
        components=components,
    )


def create_lifespan(
    lifecycle: ApplicationLifecycle,
) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        await lifecycle.start(app)
        try:
            yield
        finally:
            await lifecycle.stop(app)

    return lifespan

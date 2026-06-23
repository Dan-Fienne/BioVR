"""Async SQLAlchemy runtime owned by the FastAPI application lifecycle."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from backend.core.health import HealthStatus
from backend.core.settings import Settings


@dataclass(frozen=True, slots=True)
class DatabaseRuntime:
    engine: AsyncEngine
    session_factory: async_sessionmaker[AsyncSession]


class DatabaseComponent:
    name = "database"
    dependencies = ("application",)
    critical = True

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._runtime: DatabaseRuntime | None = None

    async def start(self, app: FastAPI) -> None:
        engine = create_async_engine(
            self._settings.database_url,
            pool_pre_ping=True,
            pool_size=self._settings.database_pool_size,
            max_overflow=self._settings.database_max_overflow,
        )
        try:
            async with engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except Exception:
            await engine.dispose()
            raise
        runtime = DatabaseRuntime(
            engine=engine,
            session_factory=async_sessionmaker(engine, expire_on_commit=False),
        )
        self._runtime = runtime
        app.state.database = runtime

    async def stop(self, app: FastAPI) -> None:
        runtime = self._runtime
        self._runtime = None
        if runtime is not None:
            await runtime.engine.dispose()
        if hasattr(app.state, "database"):
            del app.state.database

    async def check_health(self, app: FastAPI) -> tuple[HealthStatus, str, dict[str, object]]:
        runtime = self._runtime
        if runtime is None:
            return HealthStatus.NOT_READY, "Database runtime is not initialized", {}
        try:
            async with runtime.engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except Exception:
            return HealthStatus.NOT_READY, "PostgreSQL is unavailable", {}
        return HealthStatus.READY, "PostgreSQL is available", {}

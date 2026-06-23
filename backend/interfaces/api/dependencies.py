"""Request-scoped database, service, and authentication dependencies."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import timedelta

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from backend.application.authentication.service import AuthenticationService
from backend.application.structures.service import StructureLibraryService
from backend.core.error_contract import ErrorCode
from backend.core.errors import AppError
from backend.domain.accounts.entities import Account
from backend.infrastructure.database.runtime import DatabaseRuntime
from backend.infrastructure.security.passwords import PasswordHasher
from backend.infrastructure.storage.structure_files import StructureFileStorage


async def get_database_session(request: Request) -> AsyncIterator[AsyncSession]:
    runtime: DatabaseRuntime = request.app.state.database
    async with runtime.session_factory() as session:
        yield session


def get_authentication_service(
    request: Request,
    session: AsyncSession = Depends(get_database_session),
) -> AuthenticationService:
    settings = request.app.state.settings
    return AuthenticationService(
        session=session,
        password_hasher=PasswordHasher(),
        session_lifetime=timedelta(seconds=settings.session_lifetime_seconds),
    )


def get_structure_service(
    request: Request,
    session: AsyncSession = Depends(get_database_session),
) -> StructureLibraryService:
    storage: StructureFileStorage = request.app.state.structure_storage
    return StructureLibraryService(session=session, storage=storage)


async def get_optional_account(
    request: Request,
    authentication: AuthenticationService = Depends(get_authentication_service),
) -> Account | None:
    settings = request.app.state.settings
    token = request.cookies.get(settings.session_cookie_name, "")
    return await authentication.resolve_account(token)


async def require_account(account: Account | None = Depends(get_optional_account)) -> Account:
    if account is None:
        raise AppError(
            code=ErrorCode.UNAUTHENTICATED,
            message="Sign in is required",
            status_code=401,
        )
    return account

"""Simple username/password account API with server-side sessions."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response

from backend.application.authentication.service import AuthenticationService
from backend.core.error_contract import ErrorCode
from backend.core.errors import AppError
from backend.domain.accounts.entities import Account, AuthenticatedSession
from backend.domain.accounts.errors import (
    EmptyCredentialError,
    InvalidCredentialsError,
    PasswordConfirmationError,
    UsernameAlreadyExistsError,
)
from backend.interfaces.api.dependencies import (
    get_authentication_service,
    get_optional_account,
)
from backend.interfaces.api.schemas.authentication import (
    AccountResponse,
    LoginRequest,
    RegisterRequest,
    SessionResponse,
)

router = APIRouter(prefix="/auth", tags=["authentication"])


def _account_response(account: Account) -> AccountResponse:
    return AccountResponse(id=account.id, username=account.username, created_at=account.created_at)


def _set_session_cookie(
    request: Request, response: Response, authenticated: AuthenticatedSession
) -> None:
    settings = request.app.state.settings
    response.set_cookie(
        key=settings.session_cookie_name,
        value=authenticated.token,
        max_age=settings.session_lifetime_seconds,
        expires=authenticated.expires_at,
        path="/",
        secure=settings.session_cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _map_authentication_error(error: Exception) -> AppError:
    if isinstance(error, UsernameAlreadyExistsError):
        return AppError(
            code=ErrorCode.CONFLICT,
            message="Username is already in use",
            status_code=409,
        )
    if isinstance(error, PasswordConfirmationError):
        return AppError(
            code=ErrorCode.INVALID_REQUEST,
            message="Passwords do not match",
            status_code=400,
        )
    if isinstance(error, EmptyCredentialError):
        return AppError(
            code=ErrorCode.INVALID_REQUEST,
            message=str(error),
            status_code=400,
        )
    if isinstance(error, InvalidCredentialsError):
        return AppError(
            code=ErrorCode.INVALID_CREDENTIALS,
            message="Username or password is incorrect",
            status_code=401,
        )
    raise error


@router.post("/register", response_model=SessionResponse, status_code=201)
async def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    authentication: AuthenticationService = Depends(get_authentication_service),
) -> SessionResponse:
    try:
        authenticated = await authentication.register(
            username=payload.username,
            password=payload.password,
            password_confirmation=payload.password_confirmation,
        )
    except (UsernameAlreadyExistsError, PasswordConfirmationError, EmptyCredentialError) as error:
        raise _map_authentication_error(error) from error
    _set_session_cookie(request, response, authenticated)
    return SessionResponse(authenticated=True, account=_account_response(authenticated.account))


@router.post("/login", response_model=SessionResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    authentication: AuthenticationService = Depends(get_authentication_service),
) -> SessionResponse:
    try:
        authenticated = await authentication.login(
            username=payload.username,
            password=payload.password,
        )
    except (InvalidCredentialsError, EmptyCredentialError) as error:
        raise _map_authentication_error(error) from error
    _set_session_cookie(request, response, authenticated)
    return SessionResponse(authenticated=True, account=_account_response(authenticated.account))


@router.get("/session", response_model=SessionResponse)
async def session(account: Account | None = Depends(get_optional_account)) -> SessionResponse:
    return SessionResponse(
        authenticated=account is not None,
        account=_account_response(account) if account is not None else None,
    )


@router.post("/logout", status_code=204)
async def logout(
    request: Request,
    response: Response,
    authentication: AuthenticationService = Depends(get_authentication_service),
) -> None:
    settings = request.app.state.settings
    token = request.cookies.get(settings.session_cookie_name, "")
    await authentication.logout(token)
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        secure=settings.session_cookie_secure,
        httponly=True,
        samesite="lax",
    )
